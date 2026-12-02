#!/usr/bin/env sh
# ============================================================
# Vewport Nginx container entrypoint
# ============================================================
# alpine ships with /bin/sh (BusyBox ash) — this script is
# POSIX-shell compatible (no bashisms) so it runs on the
# stock nginx:1.27-alpine image without extra packages.
#
# Validate distinct role hostnames and the public HTTPS port, then render
# API and optional app/player/media virtual servers with canonical authorities.
# API-only mode falls back to HTTP when DOMAIN/fullchain is absent; a present
# fullchain with a missing key fails nginx -t. Configured frontend roles require
# complete API and role certificate pairs. Keep DOMAIN's certificate path intact.
# Finally validate the complete configuration and exec nginx for signal handling.
# ============================================================

set -eu

CONF_DIR="/etc/nginx/conf.d"
TEMPLATE="${CONF_DIR}/tls.conf.template"
RENDERED="${CONF_DIR}/tls.conf"
FRONTEND_TEMPLATE="${CONF_DIR}/frontend-tls.conf.template"
public_https_port="${NGINX_PUBLIC_HTTPS_PORT:-443}"
case "$public_https_port" in
    ''|*[!0-9]*|0*) echo '[vewport-nginx] Invalid public HTTPS port' >&2; exit 1 ;;
esac
if [ "${#public_https_port}" -gt 5 ] || [ "$public_https_port" -gt 65535 ]; then
    echo '[vewport-nginx] Public HTTPS port must be between 1 and 65535' >&2
    exit 1
fi

validate_domain() {
    [ "${#1}" -le 253 ] && printf '%s\n' "$1" | grep -Eq '^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$'
}

certificate_ready() {
    [ -f "/etc/letsencrypt/live/$1/fullchain.pem" ] && [ -f "/etc/letsencrypt/live/$1/privkey.pem" ]
}

seen_domains='|'
for domain in "${DOMAIN:-}" "${APP_DOMAIN:-}" "${PLAYER_DOMAIN:-}" "${MEDIA_DOMAIN:-}"; do
    [ -n "$domain" ] || continue
    if ! validate_domain "$domain"; then
        echo '[vewport-nginx] Invalid configured DNS hostname' >&2
        exit 1
    fi
    normalized=$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')
    case "$seen_domains" in
        *"|$normalized|"*) echo '[vewport-nginx] Configured role hostnames must be distinct' >&2; exit 1 ;;
    esac
    seen_domains="${seen_domains}${normalized}|"
done

if [ -n "${APP_DOMAIN:-}${PLAYER_DOMAIN:-}${MEDIA_DOMAIN:-}" ]; then
    if [ -z "${DOMAIN:-}" ] || ! certificate_ready "$DOMAIN"; then
        echo '[vewport-nginx] Frontend HTTPS requires DOMAIN and its complete API certificate' >&2
        exit 1
    fi
fi

render_frontend() {
    role=$1
    domain=$2
    upstream=$3
    output="${CONF_DIR}/vewport-${role}-tls.conf"
    if [ -z "$domain" ]; then
        rm -f "$output"
        return
    fi
    if [ "$domain" != "$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')" ]; then
        echo '[vewport-nginx] Frontend role hostnames must use lowercase DNS names' >&2
        exit 1
    fi
    if ! certificate_ready "$domain"; then
        echo "[vewport-nginx] Missing certificate/key for configured ${role} hostname" >&2
        exit 1
    fi
    escaped_host=$(printf '%s' "$domain" | sed 's/\./[.]/g')
    authority="$domain"
    host_pattern="^${escaped_host}(:443)?$"
    http_host_pattern="^${escaped_host}(:[0-9]{1,5})?$"
    if [ "$public_https_port" != '443' ]; then
        authority="${domain}:${public_https_port}"
        host_pattern="^${escaped_host}:${public_https_port}$"
    fi
    body_limit=1048576
    io_timeout=60s
    if [ "$role" = 'media' ]; then
        body_limit="${MEDIA_MAX_UPLOAD_BODY_BYTES:-5368709120}"
        case "$body_limit" in
            ''|*[!0-9]*) echo '[vewport-nginx] Invalid media upload body limit' >&2; exit 1 ;;
        esac
        if [ "${#body_limit}" -gt 10 ] || [ "$body_limit" -lt 1 ] || [ "$body_limit" -gt 5368709120 ]; then
            echo '[vewport-nginx] Media upload body limit exceeds supported bounds' >&2
            exit 1
        fi
        io_timeout=300s
    fi
    FRONTEND_DOMAIN="$domain" FRONTEND_UPSTREAM="$upstream" FRONTEND_AUTHORITY="$authority" \
        FRONTEND_HOST_PATTERN="$host_pattern" FRONTEND_HTTP_HOST_PATTERN="$http_host_pattern" FRONTEND_BODY_LIMIT="$body_limit" FRONTEND_IO_TIMEOUT="$io_timeout" \
        envsubst '${FRONTEND_DOMAIN} ${FRONTEND_UPSTREAM} ${FRONTEND_AUTHORITY} ${FRONTEND_HOST_PATTERN} ${FRONTEND_HTTP_HOST_PATTERN} ${FRONTEND_BODY_LIMIT} ${FRONTEND_IO_TIMEOUT}' \
        < "$FRONTEND_TEMPLATE" > "$output"
}

if [ -z "${DOMAIN:-}" ]; then
    echo "[sc-nginx] DOMAIN unset — serving HTTP only (no TLS)"
    rm -f "$RENDERED"
elif [ ! -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then
    echo "[sc-nginx] No cert at /etc/letsencrypt/live/${DOMAIN}/ — serving HTTP only"
    echo "[sc-nginx] Run ./docker/nginx/letsencrypt.sh --domain=${DOMAIN} --email=... to issue one"
    rm -f "$RENDERED"
else
    echo "[sc-nginx] Rendering TLS config for domain: ${DOMAIN}"
    api_server_host=$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')
    api_https_authority="$api_server_host"
    if [ "$public_https_port" != '443' ]; then
        api_https_authority="${api_server_host}:${public_https_port}"
    fi
    api_http_host_pattern="^$(printf '%s' "$api_server_host" | sed 's/\./[.]/g')(:[0-9]{1,5})?$"
    API_SERVER_HOST="$api_server_host" API_HTTPS_AUTHORITY="$api_https_authority" \
        API_HTTP_HOST_PATTERN="$api_http_host_pattern" \
        envsubst '${DOMAIN} ${API_SERVER_HOST} ${API_HTTPS_AUTHORITY} ${API_HTTP_HOST_PATTERN}' < "$TEMPLATE" > "$RENDERED"
fi

render_frontend app "${APP_DOMAIN:-}" 'web:3000'
render_frontend player "${PLAYER_DOMAIN:-}" 'player:80'
render_frontend media "${MEDIA_DOMAIN:-}" 'media-gateway:8080'

# Validate the final config before handing over to nginx.
nginx -t

exec nginx -g 'daemon off;'
