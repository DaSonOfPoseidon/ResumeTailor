#!/usr/bin/env bash
# Installs the backup scripts and turns their systemd timers on. Run as root, and again after the scripts
# change: the timers run a copy, so a branch checked out in the repo never becomes the backup that runs.
set -euo pipefail

CONFIG_DIR="${RT_BACKUP_CONFIG_DIR:-/root/.config/resumetailor}"
# the tests install elsewhere
INSTALL_DIR="${RT_INSTALL_DIR:-/usr/local/lib/resumetailor-backup}"
UNIT_DIR="${RT_UNIT_DIR:-/etc/systemd/system}"
SYSTEMCTL="${RT_SYSTEMCTL:-systemctl}"
HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
export RCLONE_CONFIG="$CONFIG_DIR/rclone.conf"

die() {
  echo "$1. Nothing was installed." >&2
  exit 1
}

[ "$(id -u)" -eq 0 ] || die "Run this as root"
for tool in docker age age-keygen rclone jq node flock; do
  command -v "$tool" >/dev/null || die "$tool is not installed"
done
for file in backup.env backup.key rclone.conf; do
  [ -f "$CONFIG_DIR/$file" ] || die "$CONFIG_DIR/$file is missing"
done

set -a
# shellcheck source=/dev/null
. "$CONFIG_DIR/backup.env"
set +a
for name in COMPOSE_FILE LOCAL_DIR RT_VERIFY_PASSWORD AGE_RECIPIENT RCLONE_REMOTE; do
  [ -n "${!name:-}" ] || die "$name is not set in backup.env"
done
# a backup made for another key could never be restored
[ "$(age-keygen -y "$CONFIG_DIR/backup.key")" = "$AGE_RECIPIENT" ] ||
  die "AGE_RECIPIENT is not the public line of backup.key"

# shellcheck source=ops/backup/offsite.sh
. "$HERE/offsite.sh"
check_offsite "$RCLONE_REMOTE"
rclone mkdir "$RCLONE_REMOTE" || die "The remote can't be reached"

chmod 700 "$CONFIG_DIR"
chmod 600 "$CONFIG_DIR"/{backup.env,backup.key,rclone.conf}
install -d -m 755 "$INSTALL_DIR"
install -m 755 "$HERE"/{backup,verify-restore,record-drill}.sh "$INSTALL_DIR"
install -m 644 "$HERE"/{lib.sh,offsite.sh,prune.mjs} "$INSTALL_DIR"
for unit in resumetailor-{backup,verify}.{service,timer}; do
  install -m 644 "$HERE/systemd/$unit" "$UNIT_DIR/$unit"
done
"$SYSTEMCTL" daemon-reload
"$SYSTEMCTL" enable --now resumetailor-backup.timer resumetailor-verify.timer
echo "Installed. Make the first backup and check it with:"
echo "  systemctl start resumetailor-backup.service && systemctl start resumetailor-verify.service"
echo "When both succeeded, set MONITORING_PATH=/api/health in the app's .env and run: docker compose up -d web"
echo "Keep in your password manager, not only here: the AGE-SECRET-KEY line of backup.key, rclone.conf and the"
echo "value of RCLONE_REMOTE. Without the key no backup can be read."
