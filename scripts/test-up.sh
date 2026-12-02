#!/usr/bin/env bash
# ============================================================
# Vewport TEST environment — one-command bring-up.
#
# Wraps the long compose invocation
#   docker compose -f docker-compose.yml -f docker-compose.test.yml ...
# so the contributor only has to remember `./scripts/test-up.sh up`.
#
# Brings up:
#   api / web / player / marketing  (from the dev compose)
#   odoo + odoo_postgres            (from docker-compose.test.yml)
#   postgres / redis / storage        (data deps)
#
# Usage:
#   ./scripts/test-up.sh up           build + start everything
#   ./scripts/test-up.sh ps           service status
#   ./scripts/test-up.sh logs         all logs (Ctrl-C to detach)
#   ./scripts/test-up.sh logs odoo    one service
#   ./scripts/test-up.sh restart svc  bounce one service
#   ./scripts/test-up.sh seed         re-run the Vewport demo seed
#   ./scripts/test-up.sh down         stop, keep volumes
#   ./scripts/test-up.sh nuke         stop + drop ALL volumes (clean slate)
#   ./scripts/test-up.sh urls         print the URLs you can hit
#
# Requires Docker Engine 24+ with Compose v2 (`docker compose version`).
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

COMPOSE_FILES=(
  -f docker-compose.yml
  -f docker-compose.test.yml
)

if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  echo "ERROR: docker compose is not installed." >&2
  exit 1
fi

print_urls() {
  cat <<EOF
Vewport test stack URLs:

  Marketing site   http://localhost:4403
  Dashboard        http://localhost:4401
  Player           http://localhost:4402
  API              http://localhost:4400 (REST + WebSocket)
  Odoo             http://localhost:8069
                   user / password   admin / admin
                   master password   admin (override via ODOO_MASTER_PASSWORD)

Pre-seeded Vewport account (seed defaults — override with SEED_EMAIL /
SEED_PASSWORD before running 'seed'):
  email     demo@vewport.local
  password  DemoPass1234!

  These are the values a FRESH seed creates. The seeder SKIPS a user that
  already exists, so re-running 'seed' will NOT restore a password that was
  changed by hand — if login 401s on a long-lived dev database, reset the
  hash instead of assuming the stack is broken. Such databases may also
  still carry a demo row from before the rename; it is not this account.

What gets set up automatically on first boot of the odoo container:
  1. odoo_postgres comes up healthy.
  2. The 'odoo' database is created empty by the postgres image.
  3. Odoo runs --init=vewport_digital_signage which installs
     base + web + mail + the Vewport addon and creates the
     admin user (admin / admin).
  4. db_filter is locked to ^odoo$ so the login screen has no
     database picker.
  5. The master password is set from ODOO_MASTER_PASSWORD (default
     'admin'), so /web/database/manager is never wide open.

If you need to reset, reinstall, or poke at Odoo from the CLI:
  bash scripts/test-up.sh odoo-init     # re-run module install
  bash scripts/test-up.sh odoo-update   # reload addon code into the live DB
  bash scripts/test-up.sh odoo-reset    # drop + recreate the Odoo DB
  bash scripts/test-up.sh odoo-shell    # Python REPL with env/self/registry

To wire Odoo to the Vewport API (one-time, manual today):
  1. In Vewport dashboard → Settings → API keys, generate a key
     with screens:read + designs:read scopes.
  2. In Odoo → Settings → General Settings → Digital Signage, paste:
       API URL: http://api:4000      (server-to-server, inside docker net)
       App URL: http://localhost:4401
       API Key: <from step 1>
  3. Save, then Digital Signage → Screens → Sync.
EOF
}

cmd="${1:-up}"
shift || true

case "$cmd" in
  up)
    echo "==> Building images (cached after first run)..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" build "$@"
    echo "==> Starting services..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" up -d "$@"
    echo
    echo "Stack started. Wait ~60s for first-boot Odoo to initialize, then:"
    echo
    print_urls
    ;;
  down)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" down "$@"
    ;;
  nuke)
    echo "==> Stopping + dropping ALL volumes (this destroys all test data)..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" down -v "$@"
    ;;
  logs)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" logs -f --tail=200 "$@"
    ;;
  ps|status)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" ps
    ;;
  restart)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" restart "$@"
    ;;
  build)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" build "$@"
    ;;
  exec)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" exec "$@"
    ;;
  seed)
    echo "==> Running Vewport demo seed inside the api container..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" exec api pnpm seed:demo
    ;;
  urls)
    print_urls
    ;;
  # ----------------------------------------------------------
  # Odoo lifecycle helpers. All run against the live container
  # so the postgres connection params are inherited and the
  # operator never has to remember the long flag chain.
  # ----------------------------------------------------------
  odoo-init)
    echo "==> Initialising vewport_digital_signage on the live Odoo DB..."
    echo "    (idempotent — safe even if the module is already installed)"
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" exec odoo \
      odoo --stop-after-init \
        --db_host=odoo_postgres \
        --db_user="${ODOO_DB_USER:-odoo}" \
        --db_password="${ODOO_DB_PASSWORD:-odoo}" \
        --database="${ODOO_DB_NAME:-odoo}" \
        --addons-path=/usr/lib/python3/dist-packages/odoo/addons,/mnt/extra-addons \
        --init=vewport_digital_signage \
        --without-demo=all \
        --no-http
    echo "==> Done. Restart the odoo container so the web worker picks up the new code:"
    echo "    bash scripts/test-up.sh restart odoo"
    ;;
  odoo-update)
    echo "==> Reloading addon code into the running Odoo DB..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" exec odoo \
      odoo --stop-after-init \
        --db_host=odoo_postgres \
        --db_user="${ODOO_DB_USER:-odoo}" \
        --db_password="${ODOO_DB_PASSWORD:-odoo}" \
        --database="${ODOO_DB_NAME:-odoo}" \
        --addons-path=/usr/lib/python3/dist-packages/odoo/addons,/mnt/extra-addons \
        --update=vewport_digital_signage \
        --no-http
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" restart odoo
    ;;
  odoo-reset)
    # Drop + recreate the Odoo DB *only* — the Vewport postgres,
    # redis, storage, and odoo filestore stay intact. Useful when the
    # addon's data files change and a full module reinstall is the
    # only sane way to land them.
    db_name="${ODOO_DB_NAME:-odoo}"
    db_user="${ODOO_DB_USER:-odoo}"
    echo "==> Dropping Odoo database '$db_name'..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" stop odoo
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" exec -T odoo_postgres \
      psql -U "$db_user" -d postgres -c "DROP DATABASE IF EXISTS $db_name;"
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" exec -T odoo_postgres \
      psql -U "$db_user" -d postgres -c "CREATE DATABASE $db_name OWNER $db_user;"
    echo "==> Restarting odoo so it re-runs --init on the empty DB..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" start odoo
    echo "==> Tail the logs to watch the install:"
    echo "    bash scripts/test-up.sh logs odoo"
    ;;
  odoo-shell)
    # Drops you into Odoo's Python REPL with `env`, `self`, and the
    # registry already wired up. Exit with Ctrl-D.
    echo "==> Opening Odoo shell (^D to exit)..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" exec odoo \
      odoo shell \
        --db_host=odoo_postgres \
        --db_user="${ODOO_DB_USER:-odoo}" \
        --db_password="${ODOO_DB_PASSWORD:-odoo}" \
        --database="${ODOO_DB_NAME:-odoo}" \
        --no-http
    ;;
  recover)
    # Forcibly rebuild a service that has wedged itself — typically
    # because an earlier `pnpm install` was SIGKILL'd mid-flight,
    # leaving node_modules with a malformed package.json that pnpm
    # then chokes on with "Invalid Version: ''" on every subsequent
    # boot. Drops the container and its node_modules volumes, then
    # brings it back so pnpm reinstalls into an empty tree.
    #
    # Usage: bash scripts/test-up.sh recover player
    svc="${1:-}"
    if [ -z "$svc" ]; then
      echo "Usage: $0 recover <service>" >&2
      echo "  e.g.  $0 recover player" >&2
      exit 1
    fi
    echo "==> Removing container '$svc'..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" rm -fsv "$svc" || true
    # Match on the service name + any of the typical node_modules
    # volume suffixes the dev compose creates. Safe even if some
    # don't exist.
    project="$(basename "$REPO_ROOT")"
    for suffix in node_modules apps_node_modules ${svc}_node_modules; do
      vol="${project}_${svc}_${suffix}"
      if docker volume inspect "$vol" >/dev/null 2>&1; then
        echo "==> Dropping volume $vol..."
        docker volume rm "$vol" >/dev/null
      fi
    done
    echo "==> Recreating '$svc' (clean install will run inside the container)..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" up -d "$svc"
    echo "==> Tail the install:"
    echo "    bash scripts/test-up.sh logs $svc"
    ;;
  *)
    echo "Unknown command: $cmd" >&2
    echo "Usage: $0 [up|down|nuke|logs|ps|restart|build|exec|seed|urls|odoo-init|odoo-update|odoo-reset|odoo-shell|recover]" >&2
    exit 1
    ;;
esac
