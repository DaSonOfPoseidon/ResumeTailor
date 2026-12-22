#!/usr/bin/env bash
# Weekly restore check: downloads the newest off-site backup, restores it into a scratch database and
# checks every row and count against the manifest. The decrypted dump goes straight into Postgres.
# shellcheck source=ops/backup/lib.sh
. "$(dirname "$(readlink -f "$0")")/lib.sh"
require COMPOSE_FILE RCLONE_REMOTE LOCAL_DIR RT_VERIFY_PASSWORD
begin_run verify

SCRATCH=rt_scratch

verify_sql() {
  pg_exec psql -X -q -v ON_ERROR_STOP=1 -U rt_verify -d postgres -c "$1" </dev/null
}

drop_scratch() {
  verify_sql "DROP DATABASE IF EXISTS $SCRATCH WITH (FORCE)"
}

cleanup() {
  drop_scratch
}

# Checks the database at DATABASE_URL against the manifest on stdin and prints a JSON report. The tests
# set VALIDATE_CMD, because they have no web image.
validate() {
  if [ -n "${VALIDATE_CMD:-}" ]; then
    bash -c "$VALIDATE_CMD"
  else
    # -e with only a name passes the value from the environment, so the password is in no process list
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps -T -e DATABASE_URL web \
      node apps/api/dist/db/validate.js --manifest-stdin
  fi
}

stage download
NEWEST=
rclone lsf "$RCLONE_REMOTE" --files-only >"$WORK/names"
while read -r stamp; do
  if grep -qxF "rt-$stamp.manifest.json.age" "$WORK/names"; then
    NEWEST="$stamp"
    break
  fi
done < <(sed -n 's/^rt-\([0-9TZ]*\)\.dump\.age$/\1/p' "$WORK/names" | sort -r)
[ -n "$NEWEST" ] || fail "There is no complete backup at the remote"
DUMP="rt-$NEWEST.dump.age"
MANIFEST="rt-$NEWEST.manifest.json.age"
rclone copy "$RCLONE_REMOTE" "$WORK/download" --include "rt-$NEWEST.*"

stage decrypt
age -d -i "$KEY_FILE" "$WORK/download/$MANIFEST" >"$WORK/manifest.json"
jq -e '.counts | length > 0' "$WORK/manifest.json" >/dev/null || fail "The manifest counts no tables"

stage restore
drop_scratch
verify_sql "CREATE DATABASE $SCRATCH"
age -d -i "$KEY_FILE" "$WORK/download/$DUMP" |
  pg_exec pg_restore -U rt_verify -d "$SCRATCH" --no-owner --no-privileges --exit-on-error

stage validate
PASSWORD="$(jq -rn '$ENV.RT_VERIFY_PASSWORD | @uri')"
export DATABASE_URL="postgres://rt_verify:$PASSWORD@${VERIFY_DB_HOST:-postgres:5432}/$SCRATCH"
if ! validate <"$WORK/manifest.json" >"$WORK/report"; then
  # without a report the check itself broke
  SUMMARY="$(jq -r '
    [ (.tableErrors | group_by(.table)[] | "\(length) unreadable rows in \(.[0].table)"),
      (.countMismatches[] | "\(.table): \(.actual) rows, expected \(.expected)"),
      (.hashMismatches | select(length > 0) | "\(length) stored files differ") ] | join("; ")' "$WORK/report")" ||
    SUMMARY=
  [ -n "$SUMMARY" ] || fail "The check gave no report"
  if jq -e '.tableErrors | length == 0' "$WORK/report" >/dev/null; then
    stage compare
  fi
  fail "$SUMMARY"
fi

stage cleanup
drop_scratch

succeed "$(jq -c --arg file "$DUMP" --argjson size "$(stat -c %s "$WORK/download/$DUMP")" \
  '{file: $file, sizeBytes: $size, counts: .counts}' "$WORK/manifest.json")"
