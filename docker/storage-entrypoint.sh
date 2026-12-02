#!/usr/bin/env sh
set -eu
fail() { echo "[storage] $1" >&2; exit 1; }
# An upgrade must restore/migrate into a separate SeaweedFS volume first. This
# explicit layout acknowledgement also prevents an unattended provider cutover.
[ "${STORAGE_BUNDLE_ACCEPT_LAYOUT:-}" = seaweedfs-v1 ] || fail 'Set STORAGE_BUNDLE_ACCEPT_LAYOUT=seaweedfs-v1 only for a new or verified restored SeaweedFS volume; existing MinIO data requires a separate migration.'
[ ! -e /data/.minio.sys ] || fail 'MinIO data detected; refusing to alter this volume.'
if [ -f /data/.vewport-storage-layout ]; then
    [ "$(cat /data/.vewport-storage-layout)" = seaweedfs-v1 ] || fail 'Unknown storage layout; refusing to alter this volume.'
fi
[ -n "${AWS_ACCESS_KEY_ID:-}" ] && [ -n "${AWS_SECRET_ACCESS_KEY:-}" ] || fail 'Explicit S3 credentials are required.'
case "${S3_BUCKET:-}" in ''|*[!a-z0-9.-]*) fail 'Invalid S3 bucket.' ;; esac
case "${BACKUP_S3_BUCKET:-}" in *[!a-z0-9.-]*) fail 'Invalid backup bucket.' ;; esac
STORAGE_VOLUME_SIZE_MB="${STORAGE_VOLUME_SIZE_MB:-1024}"
STORAGE_VOLUME_MAX="${STORAGE_VOLUME_MAX:-64}"
case "$STORAGE_VOLUME_SIZE_MB:$STORAGE_VOLUME_MAX" in *[!0-9:]*) fail 'Invalid storage capacity settings.' ;; esac
[ -n "$STORAGE_VOLUME_SIZE_MB" ] && [ "${#STORAGE_VOLUME_SIZE_MB}" -le 4 ] && [ "$STORAGE_VOLUME_SIZE_MB" -ge 64 ] && [ "$STORAGE_VOLUME_SIZE_MB" -le 1024 ] || fail 'Volume size must be64..1024MiB.'
[ -n "$STORAGE_VOLUME_MAX" ] && [ "${#STORAGE_VOLUME_MAX}" -le 5 ] && [ "$STORAGE_VOLUME_MAX" -ge 1 ] && [ "$STORAGE_VOLUME_MAX" -le 65535 ] || fail 'Volume count must be1..65535.'
# No secret is written to a command argument, generated config or diagnostic.
# Explicit env identities are required so mini never creates anonymous access.
if [ "$(id -u)" = 0 ]; then
    # Fix only a new volume's root; never recursively walk unknown data.
    chown seaweed:seaweed /data
    exec su-exec seaweed "$0"
fi
if [ -n "${BACKUP_S3_BUCKET:-}" ] && [ "$BACKUP_S3_BUCKET" != "$S3_BUCKET" ]; then
    S3_BUCKET="$S3_BUCKET,$BACKUP_S3_BUCKET"
    export S3_BUCKET
fi
umask 077
printf '%s\n' seaweedfs-v1 > /data/.vewport-storage-layout
# Only S3 is published by Compose. Local admin/filer/master ports are confined
# to the Docker network. Telemetry and optional public protocols are disabled.
export GODEBUG="${GODEBUG:+$GODEBUG,}fips140=on"
exec /usr/bin/weed mini -dir=/data -ip=storage -ip.bind=0.0.0.0 \
    -admin.ui=false -webdav=false -s3.port.iceberg=0 -s3.port.lance=0 \
    -master.telemetry=false -master.volumeSizeLimitMB="$STORAGE_VOLUME_SIZE_MB" \
    -volume.max="$STORAGE_VOLUME_MAX" -s3.domainName=storage \
    -master.vacuumIntervalSeconds=840 -master.garbageThreshold=0.3 \
    -master.maxParallelVacuumPerServer=1
