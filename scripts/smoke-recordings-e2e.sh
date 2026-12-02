#!/usr/bin/env bash
#
# Phase 8.1 Track C — wrapper for the live-stack recordings Playwright spec.
#
# Verifies the api is reachable on localhost:4400 (the Phase 8 host port
# mapping), then runs apps/web/tests/recordings.spec.ts with the
# `SC_LIVE_STACK=1` flag so the four cases actually execute (without
# the flag they all skip).
#
# Usage:
#   bash scripts/smoke-recordings-e2e.sh                # run all 4 cases
#   bash scripts/smoke-recordings-e2e.sh --list         # list cases (no run)
#   bash scripts/smoke-recordings-e2e.sh --headed       # debug mode
#
# Exit codes mirror Playwright's:
#   0 on full pass, non-zero on any failure or unreachable api.

set -euo pipefail

# Resolve repo root from the script's location so this works whether
# the operator runs it from the workspace root or any subdir.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

API_HEALTH_URL="${API_HEALTH_URL:-http://localhost:4400/health}"

echo "[smoke:recordings-e2e] checking api health at ${API_HEALTH_URL}"
if ! curl -fsS "${API_HEALTH_URL}" > /dev/null; then
  echo "[smoke:recordings-e2e] api at ${API_HEALTH_URL} not reachable — start the stack first" >&2
  echo "[smoke:recordings-e2e]   docker compose up -d" >&2
  echo "[smoke:recordings-e2e]   pnpm --filter @vewport/api dev" >&2
  echo "[smoke:recordings-e2e]   pnpm --filter @vewport/web dev" >&2
  exit 1
fi

echo "[smoke:recordings-e2e] api reachable; launching playwright"
SC_LIVE_STACK=1 pnpm --filter @vewport/web exec playwright test recordings.spec.ts "$@"
