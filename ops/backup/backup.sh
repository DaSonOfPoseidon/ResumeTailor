#!/usr/bin/env bash
# Nightly backup: dumps the database and a manifest of the same snapshot, encrypts both with age, copies
# them off-site and prunes old ones. The dump is encrypted as it streams, so it is never on disk in the clear.
# shellcheck source=ops/backup/lib.sh
. "$(dirname "$(readlink -f "$0")")/lib.sh"
require COMPOSE_FILE AGE_RECIPIENT RCLONE_REMOTE LOCAL_DIR
# shellcheck source=ops/backup/offsite.sh
. "$LIB_DIR/offsite.sh"
die() { fail "$1"; }
begin_run backup

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP="rt-$STAMP.dump.age"
MANIFEST="rt-$STAMP.manifest.json.age"

cleanup() {
  rm -f "$LOCAL_DIR/$DUMP.partial" "$LOCAL_DIR/$MANIFEST.partial"
}

# One psql session holds the snapshot open while the dump runs
stage snapshot
coproc PSQL { pg_exec psql -X -qAt -v ON_ERROR_STOP=1 -U rt_backup -d resumetailor 9>&-; }
# move its descriptors to fixed numbers: bash forgets the array when the process ends, and psql only sees the
# end of its input once every copy is closed
exec 7<&"${PSQL[0]}" 8>&"${PSQL[1]}"
eval "exec ${PSQL[0]}<&- ${PSQL[1]}>&-"
SESSION_PID="$PSQL_PID"

# answer NAME: reads the next line the session prints into the variable NAME
answer() {
  read -r -t 120 "$1" <&7 || fail "The database session gave no answer"
}

echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();' >&8
answer SNAPSHOT

stage manifest
cat >&8 <<'SQL'
SELECT to_regclass('public.stored_file') IS NOT NULL AS has_files \gset
\if :has_files
SELECT coalesce(jsonb_object_agg(id::text, sha256), '{}') AS files FROM stored_file \gset
\else
\set files '{}'
\endif
SELECT jsonb_build_object(
  'createdAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'snapshotId', pg_export_snapshot(),
  'migration', jsonb_build_object(
    'drizzle', (SELECT hash FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1),
    'pgboss', (SELECT version FROM pgboss.version)),
  'storedFiles', :'files'::jsonb,
  'counts', (
    -- the same query as tableCounts in apps/api/src/db/validate.ts
    SELECT json_object_agg(table_schema||'.'||table_name,
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint)
    FROM information_schema.tables WHERE table_schema IN ('public','pgboss') AND table_type='BASE TABLE'));
SQL
answer MANIFEST_JSON
jq -e '.counts | length > 0' <<<"$MANIFEST_JSON" >/dev/null || fail "The manifest counts no tables"

stage dump
pg_exec pg_dump -Fc --snapshot="$SNAPSHOT" -U rt_backup resumetailor </dev/null |
  age -r "$AGE_RECIPIENT" -o "$LOCAL_DIR/$DUMP.partial"

stage encrypt
# without the newline that <<< adds, so the file has the checksum that is recorded
printf '%s' "$MANIFEST_JSON" | age -r "$AGE_RECIPIENT" -o "$LOCAL_DIR/$MANIFEST.partial"
echo 'COMMIT;' >&8
exec 8>&- 7<&-
wait "$SESSION_PID"
# the manifest first: a dump under its final name always has one
mv "$LOCAL_DIR/$MANIFEST.partial" "$LOCAL_DIR/$MANIFEST"
mv "$LOCAL_DIR/$DUMP.partial" "$LOCAL_DIR/$DUMP"

# Copies whatever the remote lacks, so a night it was unreachable is caught up on. On a failure the local
# files stay.
stage offsite
# checked every night, since backup.env may have changed since the installation. Only the tests have a local remote.
[ -n "${RT_TEST_LOCAL_REMOTE:-}" ] || check_offsite "$RCLONE_REMOTE"
rclone copy "$LOCAL_DIR" "$RCLONE_REMOTE" --include 'rt-*.age' 9>&-

stage prune
find "$LOCAL_DIR" -maxdepth 1 -type f -name 'rt-*.age' -printf '%f\n' | node "$LIB_DIR/prune.mjs" >"$WORK/local"
rclone lsf "$RCLONE_REMOTE" --files-only | node "$LIB_DIR/prune.mjs" >"$WORK/remote"
while read -r name; do
  rm -f "$LOCAL_DIR/$name"
done <"$WORK/local"
if [ -s "$WORK/remote" ]; then
  rclone delete "$RCLONE_REMOTE" --files-from "$WORK/remote"
fi

succeed "$(jq -c --arg file "$DUMP" \
  --argjson size "$(stat -c %s "$LOCAL_DIR/$DUMP")" \
  --arg sha "$(printf '%s' "$MANIFEST_JSON" | sha256sum | cut -d' ' -f1)" \
  '{file: $file, sizeBytes: $size, manifestSha256: $sha, counts: .counts}' <<<"$MANIFEST_JSON")"
