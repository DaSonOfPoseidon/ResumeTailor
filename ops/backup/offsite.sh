# Shared by install.sh and backup.sh, which source it and define die.
# shellcheck shell=bash

# Refuses a remote that is a folder on this machine, also behind a crypt or alias remote: the health check
# must not turn green without a copy that survives the loss of the server
check_offsite() {
  local remote="$1" name type
  name="${remote%%:*}"
  if [[ "$remote" != *:* || "$name" == "" || "$name" == */* || "$name" == *,* ]]; then
    die "RCLONE_REMOTE must be a remote named in rclone.conf, not a local path"
  fi
  type="$(remote_setting "$name" type)"
  case "$type" in
    '') die "rclone.conf has no remote named $name" ;;
    local) die "The remote $name is a folder on this machine" ;;
    alias | crypt | chunker | compress | cache | hasher) check_offsite "$(remote_setting "$name" remote)" ;;
    union | combine | memory) die "A $type remote can't be checked to be off-site" ;;
  esac
}

remote_setting() {
  rclone config dump | jq -r --arg name "$1" --arg key "$2" '.[$name][$key] // ""'
}
