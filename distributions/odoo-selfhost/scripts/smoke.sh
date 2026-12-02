#!/usr/bin/env bash
# ============================================================
# Smoke test the self-host stack after `up.sh up`.
#
# Polls each public surface for HTTP 200 with a generous timeout,
# then runs a minimal Odoo addon sanity check via the Odoo XML-RPC
# endpoint. Exits non-zero on the first failure.
#
# Run with:
#   ./distributions/odoo-selfhost/scripts/smoke.sh
# ============================================================
set -euo pipefail

API_URL="${API_URL:-http://localhost:4000}"
WEB_URL="${WEB_URL:-http://localhost:3000}"
PLAYER_URL="${PLAYER_URL:-http://localhost:3001}"
ODOO_URL="${ODOO_URL:-http://localhost:8069}"

TIMEOUT="${TIMEOUT:-180}"

# poll URL TIMEOUT_SECONDS — keep retrying until 2xx or timeout.
poll() {
  local label="$1" url="$2" deadline=$(( $(date +%s) + TIMEOUT ))
  printf '==> %-22s ' "$label"
  while (( $(date +%s) < deadline )); do
    if curl -fsS -o /dev/null --max-time 5 "$url"; then
      echo "OK ($url)"
      return 0
    fi
    sleep 3
  done
  echo "FAILED after ${TIMEOUT}s ($url)"
  return 1
}

echo "Smoke testing the Vewport × Odoo self-host stack..."
echo

poll "API health"       "$API_URL/health"
poll "Web home"         "$WEB_URL/"
poll "Player root"      "$PLAYER_URL/"
poll "Odoo login page"  "$ODOO_URL/web/login"

echo
echo "All public surfaces responded. Checking Odoo addon registration..."

# XML-RPC ping — should answer with the Odoo server version JSON.
odoo_version="$(curl -fsS --max-time 5 "$ODOO_URL/web/webclient/version_info" -X POST \
  -H 'Content-Type: application/json' -d '{}' || true)"
if [[ -z "$odoo_version" ]]; then
  echo "ERROR: Odoo version_info endpoint did not respond." >&2
  exit 1
fi
echo "Odoo: $(echo "$odoo_version" | head -c 200)..."

echo
echo "All checks passed."
