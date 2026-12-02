# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport Nginx — reverse proxy for API + static SPAs
# Build context MUST be the repo root (`.`).
#   docker build -f docker/nginx.Dockerfile -t vewport-nginx .
# ============================================================
FROM nginx:1.27-alpine

# envsubst ships in `gettext`. Install explicitly — the stock
# image has a version, but we pin it via the package manager so
# the layer is reproducible across rebuilds.
RUN apk add --no-cache gettext

# SIGQUIT otherwise waits indefinitely for long-lived player WebSockets.
# Leave time for normal worker exit inside Docker's default10-second grace.
RUN printf '\nworker_shutdown_timeout 5s;\n' >> /etc/nginx/nginx.conf

# Configs. tls.conf.template stays a template; entrypoint.sh
# renders it to tls.conf at container start if DOMAIN + cert
# are both present.
COPY docker/nginx/conf.d/api.conf             /etc/nginx/conf.d/api.conf
COPY docker/nginx/conf.d/tls.conf.template    /etc/nginx/conf.d/tls.conf.template
COPY docker/nginx/conf.d/frontend-tls.conf.template /etc/nginx/conf.d/frontend-tls.conf.template
COPY docker/nginx/tls-options.conf /etc/nginx/snippets/tls-options.conf

# Remove the default server block so our api.conf listens on :80.
RUN rm -f /etc/nginx/conf.d/default.conf

# Entrypoint handles TLS template rendering + nginx -t + exec.
COPY docker/nginx/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# ACME challenge webroot (mounted as a named volume in prod).
RUN mkdir -p /var/www/certbot

EXPOSE 80 443

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
    CMD wget -q -O - http://127.0.0.1/healthz >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
