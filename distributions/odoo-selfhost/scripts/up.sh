#!/usr/bin/env bash
# ============================================================
# Vewport × Odoo self-host — first-boot helper.
#
# Wraps `docker compose -f docker-compose.prod.yml -f
# distributions/odoo-selfhost/docker-compose.yml ...` so the operator
# only needs one short command. Idempotent: safe to re-run for
# upgrades, restarts, and re-builds.
#
# Usage:
#   ./distributions/odoo-selfhost/scripts/up.sh                 # build + start
#   ./distributions/odoo-selfhost/scripts/up.sh down            # stop + remove
#   ./distributions/odoo-selfhost/scripts/up.sh logs [service]  # tail logs
#   ./distributions/odoo-selfhost/scripts/up.sh ps              # service status
#   ./distributions/odoo-selfhost/scripts/up.sh backup          # one-shot db dump
# ============================================================
set -euo pipefail

# Walk up from this script to the repo root (two parents up:
# distributions/odoo-selfhost/scripts → distributions/odoo-selfhost
# → distributions → REPO ROOT).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
cd "$REPO_ROOT"

COMPOSE_FILES=(
  -f docker-compose.prod.yml
  -f distributions/odoo-selfhost/docker-compose.yml
)

# Pick `docker compose` (v2) or fall back to legacy `docker-compose`.
if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  echo "ERROR: docker compose is not installed." >&2
  exit 1
fi

# Friendly env-file check on first boot.
if [[ ! -f .env ]]; then
  echo "ERROR: .env not found in $(pwd)." >&2
  echo "       Copy distributions/odoo-selfhost/.env.example to .env" >&2
  echo "       and fill in the required values, then re-run this script." >&2
  exit 1
fi

cmd="${1:-up}"
shift || true

case "$cmd" in
  up)
    echo "==> Building images (this is slow on a fresh machine; cached after)..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" build
    echo "==> Starting services in the background..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" up -d
    echo
    echo "Stack is starting. Check status with:"
    echo "  $0 ps"
    echo "Tail logs with:"
    echo "  $0 logs            # all services"
    echo "  $0 logs api        # one service"
    echo
    echo "First-boot reminders:"
    echo "  - Odoo on http://localhost:8069 (or your DOMAIN if nginx is reverse-proxying)."
    echo "  - Vewport web on the URL set in .env (NEXT_PUBLIC_APP_URL)."
    echo "  - The Odoo vewport addon installs automatically on first DB init."
    echo "  - Set the API URL + key in Odoo at Settings → General Settings → Digital Signage,"
    echo "    OR pre-seed via VEWPORT_API_URL + VEWPORT_API_KEY in .env."
    ;;
  down)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" down "$@"
    ;;
  logs)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" logs -f --tail=200 "$@"
    ;;
  ps|status)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" ps
    ;;
  backup)
    echo "==> Running on-demand Postgres backup (vewport DB)..."
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" --profile backup run --rm backup "$@"
    ;;
  build)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" build "$@"
    ;;
  restart)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" restart "$@"
    ;;
  exec)
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" exec "$@"
    ;;
  *)
    echo "Unknown command: $cmd" >&2
    echo "Usage: $0 [up|down|logs|ps|backup|build|restart|exec]" >&2
    exit 1
    ;;
esac
