#!/usr/bin/env sh
# ============================================================
# Vewport — media-gateway container entrypoint
# ============================================================
# Renders media-gateway.conf.template -> media-gateway.conf by
# substituting the validated bucket/body limit from the environment, then
# validates and starts nginx.
#
# Only the explicit non-secret settings are passed to envsubst so that nginx's
# own $variable syntax is left verbatim in the rendered file.
#
# POSIX sh — compatible with the pinned Debian NGINX image.
# ============================================================

set -eu

TEMPLATE="/etc/nginx/templates/media-gateway.conf.template"
RENDERED="/etc/nginx/conf.d/media-gateway.conf"

if [ -z "${MEDIA_URL_SECRET:-}" ]; then
    echo "[media-gateway] ERROR: MEDIA_URL_SECRET is not set — refusing to start"
    echo "[media-gateway] Set MEDIA_URL_SECRET in the compose environment or .env file"
    exit 1
fi
[ "${#MEDIA_URL_SECRET}" -ge 32 ] || { echo '[media-gateway] ERROR: media secret must contain at least32 characters'; exit 1; }
[ -n "${STORAGE_ACCESS_KEY:-}" ] && [ -n "${STORAGE_SECRET_KEY:-}" ] || { echo '[media-gateway] ERROR: storage credentials required'; exit 1; }
STORAGE_REGION="${STORAGE_REGION:-us-east-1}"
STORAGE_DRIVER="${STORAGE_DRIVER:-minio}"
STORAGE_ENDPOINT="${STORAGE_ENDPOINT:-https://s3.$STORAGE_REGION.amazonaws.com}"
export STORAGE_REGION STORAGE_DRIVER STORAGE_ENDPOINT
if ! printf '%s' "$STORAGE_ENDPOINT" | LC_ALL=C grep -Eq '^https?://([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(:[0-9]{1,5})?/?$'; then
    echo '[media-gateway] ERROR: invalid private storage endpoint'; exit 1
fi
case "$STORAGE_REGION" in ''|*[!a-z0-9-]*) echo '[media-gateway] ERROR: invalid storage region'; exit 1 ;; esac
case "${STORAGE_FORCE_PATH_STYLE:-}" in ''|true|false) ;; *) echo '[media-gateway] ERROR: addressing flag must be true or false'; exit 1 ;; esac
case "${STORAGE_DRIVER:-minio}" in minio|s3) ;; *) echo '[media-gateway] ERROR: invalid storage driver'; exit 1 ;; esac
case "$STORAGE_ACCESS_KEY$STORAGE_SECRET_KEY${STORAGE_SESSION_TOKEN:-}" in *"$(printf '\r')"*|*'
'*) echo '[media-gateway] ERROR: invalid storage credentials'; exit 1 ;; esac
origin_authority="${STORAGE_ENDPOINT#*://}"
origin_authority="${origin_authority%/}"
origin_port="$(printf '%s' "$origin_authority" | sed -n 's/.*:\([0-9][0-9]*\)$/\1/p')"
if [ -n "$origin_port" ] && { [ "$origin_port" -lt 1 ] || [ "$origin_port" -gt 65535 ]; }; then
    echo '[media-gateway] ERROR: invalid storage port'; exit 1
fi
address_style="${STORAGE_FORCE_PATH_STYLE:-}"
if [ -z "$address_style" ]; then
    if [ "${STORAGE_DRIVER:-minio}" = minio ]; then address_style=true; else address_style=false; fi
fi
if [ "$address_style" = false ]; then
    case "$origin_authority" in \[*|localhost|localhost:*) echo '[media-gateway] ERROR: this origin requires path-style addressing'; exit 1 ;; esac
    if printf '%s' "$origin_authority" | grep -Eq '^[0-9.]+(:[0-9]+)?$'; then
        echo '[media-gateway] ERROR: this origin requires path-style addressing'; exit 1
    fi
fi

case "${STORAGE_BUCKET:-}" in
    ''|*[!a-z0-9.-]*) echo "[media-gateway] ERROR: invalid storage bucket"; exit 1 ;;
esac
if [ "${#STORAGE_BUCKET}" -lt 3 ] || [ "${#STORAGE_BUCKET}" -gt 63 ]; then echo '[media-gateway] ERROR: invalid bucket length'; exit 1; fi
if ! printf '%s' "$STORAGE_BUCKET" | LC_ALL=C grep -Eq '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'; then echo '[media-gateway] ERROR: invalid bucket format'; exit 1; fi
MEDIA_MAX_UPLOAD_BODY_BYTES="${MEDIA_MAX_UPLOAD_BODY_BYTES:-5368709120}"
case "$MEDIA_MAX_UPLOAD_BODY_BYTES" in
    ''|*[!0-9]*) echo "[media-gateway] ERROR: invalid upload body limit"; exit 1 ;;
esac
if [ "${#MEDIA_MAX_UPLOAD_BODY_BYTES}" -gt 10 ] || [ "$MEDIA_MAX_UPLOAD_BODY_BYTES" -lt 1 ] || [ "$MEDIA_MAX_UPLOAD_BODY_BYTES" -gt 5368709120 ]; then
    echo "[media-gateway] ERROR: upload body limit exceeds the supported boundary"
    exit 1
fi
export MEDIA_MAX_UPLOAD_BODY_BYTES
# Upstream helpers support debug logs; request capabilities must stay private.
DEBUG=false
export DEBUG

echo "[media-gateway] Rendering nginx config from template..."
envsubst '${STORAGE_BUCKET} ${MEDIA_MAX_UPLOAD_BODY_BYTES}' < "$TEMPLATE" > "$RENDERED"
echo "[media-gateway] Config rendered to ${RENDERED}"

# Validate before handing over to nginx.
nginx -t

echo "[media-gateway] Starting nginx..."
exec nginx -g 'daemon off;'
