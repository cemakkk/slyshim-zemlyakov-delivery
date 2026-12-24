#!/bin/sh
set -eu
umask 077
: "${PGDATABASE:?Set PGDATABASE}"
: "${BACKUP_NAMESPACE:?Set BACKUP_NAMESPACE to an environment-specific name}"
case "$BACKUP_NAMESPACE" in *[!A-Za-z0-9_-]*|'') exit 2 ;; esac
retention=${BACKUP_RETENTION_DAYS:-30}
case "$retention" in *[!0-9]*|'') exit 2 ;; esac
[ "$retention" -ge 30 ] || exit 2
root=${BACKUP_ROOT:-/backups}/$BACKUP_NAMESPACE
status_dir=${BACKUP_STATUS_DIR:-/backup-status}
mkdir -p "$root" "$status_dir"
stage=
trap '[ -z "$stage" ] || rm -rf -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM

status(){
  marker=$(mktemp "$status_dir/.status-XXXXXXXX")
  chmod 644 "$marker"
  printf '{"status":"%s","time":"%s","phase":"%s"}\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$2" > "$marker"
  mv -f "$marker" "$status_dir/status.json"
}
backup(){
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  stage=$(mktemp -d "$root/.partial-$stamp-XXXXXXXX") || return 1
  if ! pg_dump --format=custom --no-owner --no-acl --file="$stage/database.dump" 2>/dev/null ||
     ! pg_restore --list "$stage/database.dump" >/dev/null 2>&1 ||
     [ ! -s "$stage/database.dump" ]; then
    status failed database
    return 1
  fi
  if [ -n "${BACKUP_FILES_DIR:-}" ]; then
    if ! tar --exclude='./.health-*' -czf "$stage/files.tar.gz" -C "$BACKUP_FILES_DIR" . ||
       ! tar -tzf "$stage/files.tar.gz" >/dev/null; then
      status failed files
      return 1
    fi
  fi
  [ -f "$stage/files.tar.gz" ] && mode=database_and_files || mode=database
  if ! (
    cd "$stage" &&
    printf 'created_at_utc=%s\nnamespace=%s\nmode=%s\n' "$stamp" "$BACKUP_NAMESPACE" "$mode" > manifest.txt &&
    sha256sum database.dump manifest.txt ${BACKUP_FILES_DIR:+files.tar.gz} > SHA256SUMS &&
    sha256sum -c SHA256SUMS >/dev/null
  ); then
    status failed verification
    return 1
  fi
  suffix=${stage##*-}
  if ! mv "$stage" "$root/backup-$stamp-$suffix"; then
    status failed publish
    return 1
  fi
  stage=
  if ! find "$root" -mindepth 1 -maxdepth 1 -type d -name 'backup-20*T*Z-*' -mtime "+$retention" -exec rm -rf -- {} +; then
    status failed retention
    return 1
  fi
  status ok complete
  printf '%s backup complete\n' "$stamp"
}
while :; do
  if ! backup; then
    printf '%s backup failed\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >&2
    [ -z "$stage" ] || rm -rf -- "$stage"
    stage=
    [ "${1:-}" = --once ] && exit 1
    sleep "${BACKUP_RETRY_SECONDS:-3600}"
  else
    [ "${1:-}" = --once ] && exit 0
    sleep 86400
  fi
done
