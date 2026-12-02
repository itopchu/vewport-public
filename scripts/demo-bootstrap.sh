#!/usr/bin/env bash
# ============================================================
# scripts/demo-bootstrap.sh
#
# One-shot post-`make up` bootstrap that wires the cross-product
# demo flow end to end:
#
#   1. Logs in as the demo user that pnpm seed:demo creates
#      (demo@vewport.local / DemoPass1234!).
#   2. POSTs /v1/api-keys to mint a fresh API key under the
#      pre-seeded org "Demo Co".
#   3. Pokes that key + the docker-network api/portal URLs into
#      Odoo's ir.config_parameter via XML-RPC, so the Odoo addon
#      can talk to the Vewport API immediately.
#   4. Triggers the addon's action_sync_screens to verify the
#      whole loop and prove it before the operator opens a
#      browser.
#
# Idempotent — running it multiple times just creates extra API
# keys (named with a timestamp), it does not break anything.
#
# Required: full test stack must already be up (`make up`).
# ============================================================
set -euo pipefail

API_URL="${API_URL:-http://localhost:4400/v1}"
ODOO_URL_HOST="${ODOO_URL_HOST:-http://localhost:8069}"
ODOO_DB="${ODOO_DB_NAME:-odoo}"
ODOO_USER="${ODOO_USER:-admin}"
ODOO_PASS="${ODOO_PASS:-admin}"
DEMO_EMAIL="${DEMO_EMAIL:-demo@vewport.local}"
DEMO_PASS="${DEMO_PASS:-DemoPass1234!}"

# Hostname Odoo uses to call the api from inside the docker network.
# This is NOT the same as API_URL above, which is the host-side URL.
API_URL_INTERNAL="${API_URL_INTERNAL:-http://api:4000/v1}"
PORTAL_URL="${PORTAL_URL:-http://localhost:4401}"

bold() { printf "\n\033[1m%s\033[0m\n" "$1"; }

bold "1. Logging in as $DEMO_EMAIL..."
login_response="$(curl -fsS -X POST "$API_URL/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$DEMO_EMAIL\",\"password\":\"$DEMO_PASS\"}")"
access_token="$(echo "$login_response" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['accessToken'])")"
org_id="$(echo "$login_response" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['organizations'][0]['id'])")"
echo "   org_id=$org_id"
echo "   access_token=${access_token:0:30}..."

bold "2. Minting an API key for the Odoo addon..."
key_label="Odoo demo bootstrap $(date +%Y-%m-%d-%H%M%S)"
key_response="$(curl -fsS -X POST "$API_URL/api-keys" \
  -H "Authorization: Bearer $access_token" \
  -H "x-organization-id: $org_id" \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"$key_label\"}")"
api_key="$(echo "$key_response" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['key'])")"
echo "   key=${api_key:0:20}... (full key shown once, kept only inside Odoo from here)"

bold "3. Wiring API key + URLs into Odoo (ir.config_parameter)..."
docker compose -f docker-compose.yml -f docker-compose.test.yml exec -T odoo \
  python3 - <<PY
import xmlrpc.client
common = xmlrpc.client.ServerProxy('$ODOO_URL_HOST/xmlrpc/2/common')
uid = common.authenticate('$ODOO_DB', '$ODOO_USER', '$ODOO_PASS', {})
if not uid:
    raise SystemExit('Odoo authentication failed (check admin/admin or odoo-test.conf master password)')
models = xmlrpc.client.ServerProxy('$ODOO_URL_HOST/xmlrpc/2/object')
for k, v in [
    ('vewport.api_key', '$api_key'),
    ('vewport.api_url', '$API_URL_INTERNAL'),
    ('vewport.portal_url', '$PORTAL_URL'),
]:
    existing = models.execute_kw('$ODOO_DB', uid, '$ODOO_PASS', 'ir.config_parameter', 'search', [[['key', '=', k]]])
    if existing:
        models.execute_kw('$ODOO_DB', uid, '$ODOO_PASS', 'ir.config_parameter', 'write', [existing, {'value': v}])
        print(f'   updated {k}')
    else:
        models.execute_kw('$ODOO_DB', uid, '$ODOO_PASS', 'ir.config_parameter', 'create', [{'key': k, 'value': v}])
        print(f'   created {k}')
PY

bold "4. Triggering Sync from Vewport..."
docker compose -f docker-compose.yml -f docker-compose.test.yml exec -T odoo \
  python3 - <<PY
import xmlrpc.client
common = xmlrpc.client.ServerProxy('$ODOO_URL_HOST/xmlrpc/2/common')
uid = common.authenticate('$ODOO_DB', '$ODOO_USER', '$ODOO_PASS', {})
models = xmlrpc.client.ServerProxy('$ODOO_URL_HOST/xmlrpc/2/object')
models.execute_kw('$ODOO_DB', uid, '$ODOO_PASS', 'vewport.screen', 'action_sync_screens', [[]])
screens = models.execute_kw(
    '$ODOO_DB', uid, '$ODOO_PASS',
    'vewport.screen', 'search_read', [[]],
    {'fields': ['name', 'status', 'orientation']},
)
print(f'   {len(screens)} screens mirrored from Vewport into Odoo')
for s in screens:
    print(f'     - {s["name"]:30} status={s["status"]:10} orientation={s["orientation"]}')
PY

bold "Demo bootstrap complete."
cat <<EOF

Try the cross-product flow yourself:

  Marketing  http://localhost:4403
  Dashboard  http://localhost:4401   ($DEMO_EMAIL / $DEMO_PASS)
  Player     http://localhost:4402
  Odoo       $ODOO_URL_HOST          ($ODOO_USER / $ODOO_PASS)

In Odoo, go to:
  Digital Signage -> Screens   (10 mirrored screens)
  click any screen -> Open Designer  (deep-links into the dashboard)

EOF
