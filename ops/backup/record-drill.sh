#!/usr/bin/env bash
# Records a restore drill done on another machine: record-drill.sh YYYY-MM-DD "note"
# shellcheck source=ops/backup/lib.sh
. "$(dirname "$(readlink -f "$0")")/lib.sh"
require COMPOSE_FILE
DAY="${1:-}"
if ! [[ "$DAY" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || ! date -d "$DAY" >/dev/null 2>&1 ||
  [[ "$DAY" > "$(date -u +%F)" ]]; then
  echo 'Usage: record-drill.sh YYYY-MM-DD "note"' >&2
  exit 1
fi
record_run drill succeeded '' "$(jq -nc --arg note "${2:-}" '{note: $note}')" "${DAY}T00:00:00Z"
echo "Recorded the drill of $DAY"
