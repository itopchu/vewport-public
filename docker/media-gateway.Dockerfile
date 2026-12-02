# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport — media-gateway nginx image
# Build context MUST be the repo root (`.`).
#   docker build -f docker/media-gateway.Dockerfile -t vewport/media-gateway .
# ============================================================
FROM nginx:1.31.8@sha256:6e67f8eaac94fc456588d4ff6c470d984841f5b5dc4279863d5cbe6ec5a60def

# Match njs to the base image's exact NGINX release, as upstream NGINX S3
# Gateway does. An unpinned module install may silently replace nginx itself.
RUN echo "deb [signed-by=/etc/apt/keyrings/nginx-archive-keyring.gpg] https://nginx.org/packages/mainline/debian/ $(echo $PKG_RELEASE | cut -f2 -d~) nginx" >> /etc/apt/sources.list.d/nginx.list \
 && apt-get update \
 && apt-get install --no-install-recommends --no-install-suggests -y \
      libedit2 libbrotli1 curl ca-certificates nginx-module-njs=${NGINX_VERSION}+${NJS_VERSION}-${NJS_RELEASE} \
 && rm -rf /var/lib/apt/lists/* \
 && test "$(nginx -v 2>&1)" = "nginx version: nginx/${NGINX_VERSION}"

COPY docker/nginx/media-gateway-main.conf /etc/nginx/nginx.conf
COPY docker/nginx/private-s3-origin.js /etc/nginx/vewport/private-s3-origin.js
COPY docker/nginx/vendor/nginx-s3-gateway /etc/nginx/vewport/vendor/nginx-s3-gateway

# Config template — rendered at container start by the entrypoint.
# The rendered .conf is written to /etc/nginx/conf.d/ at runtime.
COPY docker/nginx/conf.d/media-gateway.conf.template \
     /etc/nginx/templates/media-gateway.conf.template

# Remove the default server block so only our config is active.
RUN rm -f /etc/nginx/conf.d/default.conf

# Entrypoint: envsubst the template then exec nginx.
COPY docker/nginx/media-gateway-entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 8080

# Probe over IPv4 explicitly: nginx `listen 8080;` binds 0.0.0.0 only, but
# BusyBox wget resolves `localhost` to ::1 first on Alpine (localhost is in
# /etc/hosts as both 127.0.0.1 and ::1), so `localhost` → "connection refused"
# and the container is wrongly marked unhealthy. 127.0.0.1 forces IPv4.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=5 \
    CMD curl --fail --silent http://127.0.0.1:8080/healthz >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
