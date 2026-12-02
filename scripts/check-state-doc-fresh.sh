#!/usr/bin/env bash
#
# Release gate: fail if PROJECT_STATE.md has drifted from the codebase.
#
# Rationale: the state doc repeatedly went stale (under-claiming shipped
# features, wrong test counts, "layouts" not "video-walls"). This gate makes
# refreshing it a precondition for a production deploy.
#
# It passes when ANY of:
#   - PROJECT_STATE.md has uncommitted local changes (you just touched it), OR
#   - fewer than THRESHOLD commits have touched apps/ since the doc's last
#     commit.
# It always requires the doc to carry a `Verified-at-commit:` marker.
#
# Usage:  bash scripts/check-state-doc-fresh.sh [threshold]   (default 40)
# Env:    STATE_DOC_THRESHOLD overrides the threshold.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

DOC="PROJECT_STATE.md"
THRESHOLD="${1:-${STATE_DOC_THRESHOLD:-40}}"

fail() { echo "❌ docs gate: $1" >&2; exit 1; }

[ -f "$DOC" ] || fail "$DOC not found at repo root."

# The doc must declare which commit it was verified against.
if ! grep -q "Verified-at-commit:" "$DOC"; then
  fail "$DOC is missing a 'Verified-at-commit:' line. Add it and refresh the doc."
fi

# If the doc has uncommitted edits, it was just updated — treat as fresh.
if ! git diff --quiet -- "$DOC" 2>/dev/null; then
  echo "✅ docs gate: $DOC has uncommitted updates (treated as fresh)."
  exit 0
fi

# Otherwise measure drift: how many commits have touched apps/ since the doc
# was last committed?
DOC_COMMIT="$(git log -1 --format=%H -- "$DOC" 2>/dev/null || true)"
if [ -z "$DOC_COMMIT" ]; then
  fail "$DOC has never been committed — commit the refreshed doc before release."
fi

DRIFT="$(git rev-list --count "${DOC_COMMIT}..HEAD" -- apps/ 2>/dev/null || echo 0)"

if [ "$DRIFT" -gt "$THRESHOLD" ]; then
  fail "$DRIFT commits have touched apps/ since $DOC was last updated (threshold $THRESHOLD). Refresh $DOC (shipped features, test counts, Verified-at-commit) before deploying."
fi

echo "✅ docs gate: $DOC is fresh ($DRIFT apps/ commits since last update, threshold $THRESHOLD)."
exit 0
