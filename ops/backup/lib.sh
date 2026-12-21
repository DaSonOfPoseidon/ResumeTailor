# Shared by backup.sh, verify-restore.sh and record-drill.sh, which source it.
# Settings come from backup.env in the config directory (see backup.env.example).
# shellcheck shell=bash
set -euo pipefail
umask 077

CONFIG_DIR="${RT_BACKUP_CONFIG_DIR:-/root/.config/resumetailor}"
# shellcheck disable=SC2034 # used by the scripts
LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC2034 # used by verify-restore.sh
KEY_FILE="$CONFIG_DIR/backup.key"
export RCLONE_CONFIG="$CONFIG_DIR/rclone.conf"

set -a
# shellcheck source=/dev/null
. "$CONFIG_DIR/backup.env"
set +a

require() {
  local name
  for name in "$@"; do
    if [ -z "${!name:-}" ]; then
      echo "$name is not set in $CONFIG_DIR/backup.env" >&2
      exit 1
    fi
  done
}

# Runs a command in the postgres container. The scripts connect through its local socket, which the
# postgres image trusts, so no role password is needed or shown in a process list.
pg_exec() {
  docker compose -f "$COMPOSE_FILE" exec -T postgres "$@"
}

# record_run KIND STATUS STAGE DETAILS_JSON [STARTED_AT]: one row in backup_run, as rt_backup. A drill was
# done on the day it says, not now.
record_run() {
  pg_exec psql -X -q -v ON_ERROR_STOP=1 -U rt_backup -d resumetailor \
    -v kind="$1" -v status="$2" -v stage="$3" -v details="$4" -v started="${5:-$STARTED}" <<'SQL'
INSERT INTO backup_run (kind, status, stage, started_at, finished_at, details)
VALUES (:'kind', :'status', nullif(:'stage', ''), :'started',
  CASE WHEN :'kind' = 'drill' THEN :'started'::timestamptz ELSE now() END, :'details'::jsonb);
SQL
}

# begin_run KIND: takes the lock, and from here on any exit but a success is recorded with the stage it
# happened in. Error output is kept so the row can hold the end of it.
begin_run() {
  KIND="$1"
  STAGE=start
  STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  SUCCEEDED=
  WORK="$(mktemp -d)"
  mkdir -p "$LOCAL_DIR"
  chmod 700 "$LOCAL_DIR"
  exec 9>"$LOCAL_DIR/.$KIND.lock"
  if ! flock -n 9; then
    rm -rf "$WORK"
    echo "Another $KIND is running" >&2
    exit 1
  fi
  exec 3>&2 2>"$WORK/errors"
  # a broken pipe is an error to record, not a reason to die silently
  trap '' PIPE
  trap 'exit 143' TERM INT HUP
  trap 'end_run $?' EXIT
}

stage() {
  STAGE="$1"
  echo "$KIND: $STAGE"
}

fail() {
  echo "$1" >&2
  exit 1
}

# Scripts put what they must undo in cleanup
cleanup() { :; }

end_run() {
  local code="$1"
  trap - EXIT
  set +e
  cleanup
  exec 2>&3
  cat "$WORK/errors" >&2
  if [ -z "$SUCCEEDED" ]; then
    [ "$code" -ne 0 ] || code=1
    echo "$KIND failed at: $STAGE" >&2
    record_run "$KIND" failed "$STAGE" \
      "$(tail -c 500 "$WORK/errors" | jq -Rsc '{error: .}')" </dev/null ||
      echo "The failure could not be recorded in backup_run" >&2
  fi
  rm -rf "$WORK"
  exit "$code"
}

# succeed DETAILS_JSON
succeed() {
  record_run "$KIND" succeeded '' "$1"
  SUCCEEDED=1
  echo "$KIND: succeeded"
}
