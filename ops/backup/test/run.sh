#!/usr/bin/env bash
# End-to-end test of the backup scripts against a throwaway Postgres: npm run test:backup.
# Needs root (install.sh does), Docker, age, rclone and jq. The "off-site" remote is a local folder, here only.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || {
  echo "Run this as root: it tests install.sh, which needs it" >&2
  exit 1
}
export RT_TEST_LOCAL_REMOTE=1

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
OPS="$REPO/ops/backup"
TMP="$(mktemp -d)"
export COMPOSE_PROJECT_NAME="rt-backuptest-$$"
COMPOSE="$TMP/compose.yml"
WRITER=
finish() {
  [ -z "$WRITER" ] || kill "$WRITER" 2>/dev/null || true
  docker compose -f "$COMPOSE" down -v --timeout 1 >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap finish EXIT

ok() { echo "ok   $1"; }
bad() {
  echo "FAIL $1" >&2
  exit 1
}

cat >"$COMPOSE" <<YAML
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_PASSWORD: test-superuser-0123456789abcdef
      RT_MIGRATE_PASSWORD: test-migrate-0123456789abcdef
      RT_APP_PASSWORD: test-app-0123456789abcdef0000
      RT_BACKUP_PASSWORD: test-backup-0123456789abcdef
      RT_VERIFY_PASSWORD: test-verify-0123456789abcdef
    volumes:
      - $REPO/ops/db/init-roles.sh:/docker-entrypoint-initdb.d/10-roles.sh:ro
    tmpfs: [/var/lib/postgresql/data]
    ports: ["127.0.0.1::5432"]
    labels:
      monitoring.ignore: "true"
      wud.watch: "false"
    healthcheck:
      # over TCP: the server that runs the init scripts only listens on the socket
      test: pg_isready -h 127.0.0.1 -U postgres
      interval: 1s
      retries: 60
YAML
docker compose -f "$COMPOSE" up -d --wait >/dev/null 2>&1 || bad "postgres did not start"
DB_HOST="$(docker compose -f "$COMPOSE" port postgres 5432)"

sql() {
  docker compose -f "$COMPOSE" exec -T postgres psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d resumetailor -c "$1" </dev/null
}
migrate() {
  MIGRATE_DATABASE_URL="postgres://rt_migrate:test-migrate-0123456789abcdef@$DB_HOST/resumetailor" \
    node "$REPO/apps/api/dist/db/migrate.js" >/dev/null
}
# the last run of a kind, as status/stage
last() {
  sql "SELECT status || '/' || coalesce(stage, '') FROM backup_run WHERE kind = '$1' ORDER BY finished_at DESC LIMIT 1"
}
expect_last() {
  local got
  got="$(last "$1")"
  [ "$got" = "$2" ] || { cat "$TMP/log" >&2; bad "$3: the last $1 is '$got', not '$2'"; }
  ok "$3"
}
run() { "$@" >"$TMP/log" 2>&1; }

export RT_BACKUP_CONFIG_DIR="$TMP/config"
# where the scripts put their temporary files
export TMPDIR="$TMP/tmp"
mkdir "$TMPDIR"
CONFIG="$RT_BACKUP_CONFIG_DIR/backup.env"
mkdir -p "$RT_BACKUP_CONFIG_DIR" "$TMP/offsite"
age-keygen -o "$RT_BACKUP_CONFIG_DIR/backup.key" 2>/dev/null
RECIPIENT="$(age-keygen -y "$RT_BACKUP_CONFIG_DIR/backup.key")"
printf '[offsite]\ntype = local\n[wrapped]\ntype = crypt\nremote = offsite:%s\npassword = x\n[real]\ntype = sftp\nhost = backup.example\n' \
  "$TMP" >"$RT_BACKUP_CONFIG_DIR/rclone.conf"
configure() {
  cat >"$CONFIG" <<ENV
COMPOSE_FILE=$COMPOSE
LOCAL_DIR=$TMP/local
RT_VERIFY_PASSWORD=test-verify-0123456789abcdef
AGE_RECIPIENT=$RECIPIENT
RCLONE_REMOTE=$1
ENV
}
configure "offsite:$TMP/offsite"
export VERIFY_DB_HOST="$DB_HOST"
export VALIDATE_CMD="node $REPO/apps/api/dist/db/validate.js --manifest-stdin"

migrate
sql "INSERT INTO ai_call_cache (key, task_name, model_config_revision_id, output)
     SELECT 'seed-' || n, 'test', gen_random_uuid(), jsonb_build_object('text', repeat('x', 200)) FROM generate_series(1, 20000) n"

# a finalized resume, with its file: what a restore must bring back with its guards
DOCUMENT='{"schemaVersion":1,"header":{"name":"Alex Example","emails":[],"phones":[],"addressLines":[],"urls":[]},"sections":[],"pageTarget":1}'
sql "WITH posting AS (INSERT INTO job_posting DEFAULT VALUES RETURNING id),
     revision AS (
       INSERT INTO job_posting_revision (job_posting_id, number, raw, text, flags)
       SELECT id, 1, 'x', 'x', '[]' FROM posting RETURNING id),
     made AS (
       INSERT INTO application (job_posting_revision_id) SELECT id FROM revision
       RETURNING id, job_posting_revision_id),
     draft AS (
       INSERT INTO document_draft (application_id, job_posting_revision_id, document)
       SELECT id, job_posting_revision_id, '$DOCUMENT' FROM made
       RETURNING id, application_id, job_posting_revision_id),
     template AS (
       INSERT INTO template_version (name, number, source, sha256, renderer_version)
       VALUES ('test', 1, 'x', 'y', 'z') RETURNING id),
     file AS (
       INSERT INTO stored_file (kind, mime, bytes, sha256, size, version_owned)
       VALUES ('version_pdf', 'application/pdf', 'a pdf', encode(sha256('a pdf'), 'hex'), 5, true)
       RETURNING id)
     INSERT INTO document_version (application_id, draft_id, number, draft_revision, basis_sha256,
       document, evidence, job_posting_revision_id, posting_text_sha256, template_version_id,
       renderer_version, validation, models, file_id)
     SELECT draft.application_id, draft.id, 1, 1, 'x', '$DOCUMENT',
       '{\"schemaVersion\":1,\"entries\":[],\"units\":[]}', draft.job_posting_revision_id, 'x',
       template.id, 'x', '{\"schemaVersion\":1,\"units\":[]}', '{\"schemaVersion\":1,\"calls\":[]}',
       file.id FROM draft, template, file" >/dev/null

# 1. a backup and its restore check, while something else writes to the database
docker compose -f "$COMPOSE" exec -T postgres psql -X -q -U postgres -d resumetailor >/dev/null 2>&1 <<'SQL' &
INSERT INTO ai_call_cache (key, task_name, model_config_revision_id, output)
VALUES (gen_random_uuid(), 'test', gen_random_uuid(), '{}') \watch 0.02
SQL
WRITER=$!
sleep 1
BEFORE="$(sql 'SELECT count(*) FROM ai_call_cache')"
run "$OPS/backup.sh" || true
AFTER="$(sql 'SELECT count(*) FROM ai_call_cache')"
sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE 'INSERT INTO ai_call_cache%' AND pid <> pg_backend_pid()" >/dev/null
wait "$WRITER" 2>/dev/null || true
WRITER=
expect_last backup succeeded/ "a backup succeeds while the database is written to"
[ "$AFTER" -gt "$BEFORE" ] || bad "the writer wrote nothing during the backup"

FIRST="$(find "$TMP/offsite" -name 'rt-*.manifest.json.age')"
[ "$(age -d -i "$RT_BACKUP_CONFIG_DIR/backup.key" "$FIRST" | sha256sum | cut -d' ' -f1)" = \
  "$(sql "SELECT details->>'manifestSha256' FROM backup_run WHERE kind = 'backup'")" ] ||
  bad "the recorded checksum is not that of the manifest file"
ok "the recorded checksum is that of the manifest file"

age -d -i "$RT_BACKUP_CONFIG_DIR/backup.key" "$FIRST" |
  jq -e --arg id "$(sql 'SELECT file_id FROM document_version')" \
    '.storedFiles[$id] != null and .counts["public.document_version"] == 1' >/dev/null ||
  bad "the manifest misses the version or its file"
ok "the manifest holds the finalized version and its file"

run "$OPS/verify-restore.sh" || true
expect_last verify succeeded/ "its off-site copy restores, with the manifest's counts"
[ -z "$(sql "SELECT 1 FROM pg_database WHERE datname = 'rt_scratch'")" ] || bad "the scratch database is still there"
ok "the scratch database is dropped"

# 2. nothing readable is left behind
[ -z "$(ls -A "$TMPDIR")" ] || bad "a temporary file is left"
[ -z "$(find "$TMP" /tmp -maxdepth 3 \( -name 'rt-*.dump' -o -name 'rt-*.manifest.json' -o -name '*.partial' \) 2>/dev/null)" ] ||
  bad "a plaintext or partial file is left"
for file in "$TMP"/local/rt-* "$TMP"/offsite/rt-*; do
  head -c 21 "$file" | grep -q 'age-encryption.org/v1' || bad "$file is not encrypted"
done
[ "$(stat -c %a "$TMP/local")" = 700 ] || bad "the backup folder is readable to others"
ok "only encrypted files are left, in a private folder"

# 3. an unreachable remote fails the backup, and keeps the local copy
touch "$TMP/not-a-folder"
configure "offsite:$TMP/not-a-folder/x"
sleep 1
COUNT="$(find "$TMP/local" -name 'rt-*.age' | wc -l)"
run "$OPS/backup.sh" && bad "a backup without its off-site copy exits with 0"
expect_last backup failed/offsite "an unwritable remote is recorded as a failure"
[ "$(find "$TMP/local" -name 'rt-*.age' | wc -l)" -eq $((COUNT + 2)) ] || bad "the local copy is gone"
ok "the local copy is kept"
# make it last night's, since only the newest of a day is kept
FAILED="$(find "$TMP/local" -name 'rt-*.dump.age' -printf '%f\n' | sort | tail -1 | cut -d. -f1)"
NIGHT_BEFORE="rt-$(date -u -d yesterday +%Y%m%dT031500Z)"
for suffix in dump.age manifest.json.age; do
  mv "$TMP/local/$FAILED.$suffix" "$TMP/local/$NIGHT_BEFORE.$suffix"
done

# a remote that became a local folder after the installation is refused too
sleep 1
configure "offsite:$TMP/offsite"
RT_TEST_LOCAL_REMOTE='' run "$OPS/backup.sh" && bad "a backup to a folder on this machine succeeds"
expect_last backup failed/offsite "a remote on this machine fails the backup"
sql "SELECT details->>'error' FROM backup_run WHERE kind = 'backup' ORDER BY finished_at DESC LIMIT 1" |
  grep -q 'is a folder on this machine' || bad "the failure does not name the reason"

# 4. the next backup catches up on what the remote missed; a damaged row fails the restore check
configure "offsite:$TMP/offsite"
sql "UPDATE backup_run SET details = '{\"sizeBytes\": \"many\"}' WHERE kind = 'verify'"
sleep 1
run "$OPS/backup.sh" || true
expect_last backup succeeded/ "a backup after the failure succeeds"
[ -f "$TMP/offsite/$NIGHT_BEFORE.dump.age" ] && [ -f "$TMP/offsite/$NIGHT_BEFORE.manifest.json.age" ] ||
  bad "the remote misses the failed night's backup"
ok "the remote has the failed night's backup too"
for folder in local offsite; do
  [ "$(find "$TMP/$folder" -name 'rt-*.age' | wc -l)" -eq 4 ] || bad "$folder keeps more than one backup of today"
done
ok "both places are pruned"
run "$OPS/verify-restore.sh" && bad "a restore check that finds a damaged row exits with 0"
expect_last verify failed/validate "a damaged row fails the restore check"
sql "SELECT details->>'error' FROM backup_run WHERE kind = 'verify' ORDER BY finished_at DESC LIMIT 1" |
  grep -q '1 unreadable rows in backup_run' || bad "the failure does not say what is wrong"
ok "the failure names the table"

# 5. a dump that was damaged on its way is caught
NEWEST="$(find "$TMP/offsite" -name 'rt-*.dump.age' | sort | tail -1)"
cp "$NEWEST" "$TMP/good"
truncate -s -1000 "$NEWEST"
run "$OPS/verify-restore.sh" && bad "a truncated dump passes the restore check"
expect_last verify failed/restore "a truncated dump fails the restore check"
cp "$TMP/good" "$NEWEST"

# 6. the runbook's way: restore into an empty database as rt_migrate, then migrate
sql "UPDATE backup_run SET details = '{}' WHERE details->>'sizeBytes' = 'many'"
docker compose -f "$COMPOSE" exec -T postgres psql -X -q -U postgres -d postgres \
  -c 'DROP DATABASE resumetailor WITH (FORCE)' -c 'CREATE DATABASE resumetailor OWNER rt_migrate' </dev/null
age -d -i "$RT_BACKUP_CONFIG_DIR/backup.key" "$NEWEST" |
  docker compose -f "$COMPOSE" exec -T postgres pg_restore -U rt_migrate -d resumetailor --no-owner --no-privileges --exit-on-error
migrate
APP="docker compose -f $COMPOSE exec -T postgres psql -X -qAt -v ON_ERROR_STOP=1 -U rt_app -d resumetailor"
[ "$($APP -c 'SELECT count(*) >= 20000 FROM ai_call_cache' </dev/null)" = t ] || bad "rt_app can't read the restored rows"
$APP -c "INSERT INTO backup_run (kind, status, details) VALUES ('drill', 'succeeded', '{}')" </dev/null 2>/dev/null &&
  bad "rt_app may write backup_run after a restore"
ok "the runbook's restore gives a working database with its grants"
# by their guards: a foreign key would refuse some of these too
for statement in 'DELETE FROM document_version' 'UPDATE stored_file SET mime = mime WHERE version_owned' \
  'DELETE FROM stored_file WHERE version_owned' 'TRUNCATE document_version' 'TRUNCATE stored_file CASCADE'; do
  error="$(sql "$statement" 2>&1)" && bad "after a restore, '$statement' is accepted"
  grep -q 'is append-only' <<<"$error" || bad "after a restore, '$statement' fails for another reason: $error"
done
[ "$(sql 'SELECT count(*) FROM document_version v JOIN stored_file f ON f.id = v.file_id')" = 1 ] ||
  bad "the version or its file is gone after the restore"
ok "the restored version and its file are still append-only"

run "$OPS/record-drill.sh" 2026-01-02 "it's a \"drill\"" || true
[ "$(sql "SELECT finished_at::date || ' ' || (details->>'note') FROM backup_run WHERE kind = 'drill'")" = "2026-01-02 it's a \"drill\"" ] ||
  bad "the drill is not recorded"
run "$OPS/record-drill.sh" 2999-01-01 x && bad "a drill in the future is accepted"
run "$OPS/record-drill.sh" soon x && bad "a drill without a date is accepted"
ok "a drill is recorded on its day"

# 7. the timers can't be turned on without a real off-site remote
export RT_INSTALL_DIR="$TMP/install" RT_UNIT_DIR="$TMP/units" RT_SYSTEMCTL="$TMP/systemctl"
mkdir -p "$RT_UNIT_DIR"
printf '#!/bin/sh\necho "$*" >>%s\n' "$TMP/systemctl.log" >"$RT_SYSTEMCTL"
chmod +x "$RT_SYSTEMCTL"
for remote in "" "$TMP/offsite" "offsite:$TMP/offsite" "wrapped:x" ":local:$TMP/offsite" "missing:x"; do
  configure "$remote"
  run "$OPS/install.sh" && bad "install.sh accepts the remote '$remote'"
  if [ -e "$TMP/systemctl.log" ] || [ -e "$RT_INSTALL_DIR" ]; then
    bad "install.sh changed something for the remote '$remote'"
  fi
done
ok "install.sh refuses a missing or local remote, and enables nothing"

# a real one, with a stand-in for rclone's only call over the network
mkdir "$TMP/bin"
printf '#!/bin/sh\n[ "$1" = mkdir ] && exit 0\nexec %s "$@"\n' "$(command -v rclone)" >"$TMP/bin/rclone"
chmod +x "$TMP/bin/rclone"
configure "real:resumetailor"
PATH="$TMP/bin:$PATH" run "$OPS/install.sh" || { cat "$TMP/log" >&2; bad "install.sh refuses a real remote"; }
grep -q 'MONITORING_PATH=/api/health ' "$TMP/log" || bad "install.sh does not say to watch the backups"
grep -q 'password manager' "$TMP/log" || bad "install.sh does not say to keep the key elsewhere"
grep -q 'enable --now resumetailor-backup.timer resumetailor-verify.timer' "$TMP/systemctl.log" || bad "the timers are not enabled"
for script in backup.sh verify-restore.sh record-drill.sh lib.sh offsite.sh prune.mjs; do
  [ -f "$RT_INSTALL_DIR/$script" ] || bad "$script is not installed"
done
for unit in "$RT_UNIT_DIR"/*.timer; do
  systemd-analyze calendar "$(sed -n 's/^OnCalendar=//p' "$unit")" >/dev/null || bad "$unit has a bad schedule"
done
ok "install.sh installs the scripts and enables both timers"
echo "All backup tests passed"
