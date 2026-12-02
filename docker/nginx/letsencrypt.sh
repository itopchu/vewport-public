#!/usr/bin/env bash
# Vewport certificate maintenance, using the production Compose project's volumes.
# Issuance is explicit and uses standalone HTTP-01 on port80 (stop nginx first).
# Renewal is explicit and uses nginx's shared webroot while nginx remains running.
# This helper never stops/restarts services or installs a schedule.
set -euo pipefail

DOMAIN="${DOMAIN:-}"
EMAIL="${EMAIL:-}"
STAGING="${STAGING:-false}"
RENEW=false
DRY_RUN=false
PROJECT_NAME=""

usage() {
    cat <<EOF
Usage: $0 --domain=<FQDN> --email=<admin@example.com> [--staging] [--project-name=<name>]
       $0 --renew [--dry-run] [--project-name=<name>]

  --domain=<FQDN>       Domain for explicit initial issuance; DOMAIN is a fallback.
  --email=<ADDR>        Issuer contact for issuance; EMAIL is a fallback.
  --staging            Issue an untrusted test certificate (or STAGING=true).
  --renew              Renew this project's existing certificates via nginx webroot.
                       Existing renewal records supply domains and account details.
  --dry-run            Test renewal against the issuer's staging service; --renew only.
  --project-name=<name> Match an installation started with docker compose -p <name>.
                       Otherwise Compose resolves its normal project identity,
                       including COMPOSE_PROJECT_NAME and the project .env.

Both modes use the production recipe and docker-compose.certbot.yml beside it.
The project root is resolved from this script, independently of the caller's cwd.
These commands contact the configured issuer; run only with operator authorization.
EOF
}

for arg in "$@"; do
    case "$arg" in
        --domain=*) DOMAIN="${arg#*=}" ;;
        --email=*) EMAIL="${arg#*=}" ;;
        --staging) STAGING=true ;;
        --renew) RENEW=true ;;
        --dry-run) DRY_RUN=true ;;
        --project-name=*) PROJECT_NAME="${arg#*=}"
            [[ -n "$PROJECT_NAME" ]] || { echo 'error: --project-name must not be empty' >&2; exit 1; } ;;
        -h|--help) usage; exit 0 ;;
        *) echo "error: unknown argument: $arg" >&2; usage >&2; exit 1 ;;
    esac
done

case "$STAGING" in true|false) ;; *) echo 'error: STAGING must be true or false' >&2; exit 1 ;; esac
if [[ "$RENEW" == true ]]; then
    [[ "$STAGING" == false ]] || { echo 'error: use --renew --dry-run to test renewal; --staging is issuance-only' >&2; exit 1; }
else
    [[ "$DRY_RUN" == false ]] || { echo 'error: --dry-run requires --renew' >&2; exit 1; }
    [[ -n "$DOMAIN" && -n "$EMAIL" ]] || { echo 'error: issuance requires --domain and --email (or DOMAIN and EMAIL)' >&2; usage >&2; exit 1; }
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd -P)"
for recipe in docker-compose.prod.yml docker-compose.certbot.yml; do
    [[ -f "$PROJECT_ROOT/$recipe" ]] || { echo "error: missing project recipe $PROJECT_ROOT/$recipe" >&2; exit 2; }
done
command -v docker >/dev/null 2>&1 || { echo 'error: docker not on PATH' >&2; exit 2; }
docker compose version >/dev/null 2>&1 || { echo 'error: Docker Compose v2 is required' >&2; exit 2; }

compose=(docker compose --project-directory "$PROJECT_ROOT"
    -f "$PROJECT_ROOT/docker-compose.prod.yml" -f "$PROJECT_ROOT/docker-compose.certbot.yml")
if [[ -n "$PROJECT_NAME" ]]; then compose+=(--project-name "$PROJECT_NAME"); fi

if [[ "$RENEW" == true ]]; then
    # Compose run omits published ports unless --service-ports is requested.
    # nginx keeps port80 and serves /.well-known/acme-challenge/ from this volume.
    # Explicit webroot overrides the initial standalone renewal authenticator.
    renewal=(renew --webroot --webroot-path /var/www/certbot --non-interactive --quiet)
    if [[ "$DRY_RUN" == true ]]; then renewal+=(--dry-run); fi
    "${compose[@]}" run --rm --no-deps certbot "${renewal[@]}"
    echo '[vewport-certbot] Renewal command completed; nginx was not stopped or reloaded.'
    exit 0
fi

# A friendly precheck when ss is installed; Docker's port binding is definitive.
if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE ':80$'; then
    echo 'error: port80 is in use; stop the intended nginx/HTTP service explicitly before issuance' >&2
    exit 3
fi
issuance=(certonly --standalone --preferred-challenges http --non-interactive
    --agree-tos --email "$EMAIL" --cert-name "$DOMAIN" -d "$DOMAIN")
if [[ "$STAGING" == true ]]; then
    issuance+=(--staging)
    echo '[vewport-certbot] STAGING issuance: the certificate will not be browser-trusted.'
fi
"${compose[@]}" run --rm --no-deps --service-ports certbot "${issuance[@]}"
echo '[vewport-certbot] Issuance command completed in the production project certificate volume.'
echo '[vewport-certbot] Set the matching DOMAIN in the project configuration and start nginx explicitly.'
