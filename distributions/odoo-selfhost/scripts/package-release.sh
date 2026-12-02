#!/usr/bin/env bash
# ============================================================
# Package a versioned, customer-facing tarball of the Vewport ×
# Odoo self-host bundle.
#
# What ships in the tarball:
#   - docker-compose.prod.yml                     (top-level)
#   - distributions/odoo-selfhost/                (this folder)
#   - docker/                                     (Dockerfiles + nginx config)
#   - apps/api, apps/web, apps/player             (sources)
#   - apps/odoo/vewport_digital_signage/          (the addon)
#   - packages/                                   (workspace deps)
#   - package.json, pnpm-workspace.yaml, pnpm-lock.yaml, tsconfig.base.json
#   - turbo.json
#   - LICENSE-SELFHOST.md
#   - VERSION
#
# What does NOT ship:
#   - .git/, node_modules/, .next/, dist/, .turbo/
#   - .env (operator must create their own)
#   - apps/marketing/                  — public site, not part of the bundle
#   - apps/wordpress-plugin/           — out of scope per project memory
#   - .playwright-mcp/, tests/, e2e/   — dev artefacts
#   - plans/, docs/                    — internal scoping documents
#
# Output:  dist/vewport-selfhost-<version>.tar.gz
# Manifest: dist/vewport-selfhost-<version>.txt  (file list + sha256)
#
# Usage:
#   ./distributions/odoo-selfhost/scripts/package-release.sh
#   ./distributions/odoo-selfhost/scripts/package-release.sh 1.2.0    # override version
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
cd "$REPO_ROOT"

VERSION="${1:-$(cat distributions/odoo-selfhost/VERSION)}"
NAME="vewport-selfhost-${VERSION}"
OUT_DIR="dist"
TARBALL="${OUT_DIR}/${NAME}.tar.gz"
MANIFEST="${OUT_DIR}/${NAME}.txt"

mkdir -p "$OUT_DIR"

echo "==> Packaging Vewport self-host v${VERSION}"
echo "    repo:    ${REPO_ROOT}"
echo "    output:  ${TARBALL}"
echo

# Build the include list. tar's --transform rewrites the path so the
# tarball extracts into a folder named vewport-selfhost-<v>/ —
# operators get a tidy, self-contained directory.
INCLUDES=(
  docker-compose.prod.yml
  distributions/odoo-selfhost
  docker
  apps/api
  apps/web
  apps/player
  apps/odoo
  packages
  package.json
  pnpm-workspace.yaml
  pnpm-lock.yaml
  tsconfig.base.json
  turbo.json
)

# LICENSE-SELFHOST.md is required; fail loud if missing rather than
# shipping a license-less tarball.
if [[ ! -f LICENSE-SELFHOST.md ]]; then
  echo "ERROR: LICENSE-SELFHOST.md is missing at the repo root." >&2
  echo "       Add it before packaging a customer-facing release." >&2
  exit 1
fi
INCLUDES+=(LICENSE-SELFHOST.md)

# Excludes — applied recursively. Order matters for tar; explicit
# patterns first, then the broad strokes.
EXCLUDES=(
  --exclude='.git'
  --exclude='node_modules'
  --exclude='.next'
  --exclude='.turbo'
  --exclude='dist'
  --exclude='build'
  --exclude='.env'
  --exclude='.env.local'
  --exclude='.env.production'
  --exclude='*.tsbuildinfo'
  --exclude='*.log'
  --exclude='coverage'
  --exclude='__pycache__'
  --exclude='*.pyc'
  --exclude='.playwright-mcp'
  --exclude='playwright-report'
  --exclude='test-results'
  --exclude='*.test.ts'
  --exclude='*.spec.ts'
  --exclude='**/__tests__'
  --exclude='**/tests'
  --exclude='**/e2e'
  --exclude='**/.vitest'
  --exclude='apps/marketing'
  --exclude='apps/wordpress-plugin'
  --exclude='plans'
  --exclude='docs'
  --exclude='scripts/load-test'
)

# Build manifest first (file list — easy customer audit).
{
  echo "# Vewport self-host distribution manifest"
  echo "# version: ${VERSION}"
  echo "# generated: $(date -u +%FT%TZ)"
  echo "# git: $(git rev-parse HEAD 2>/dev/null || echo 'unknown')"
  echo
  tar "${EXCLUDES[@]}" -cf - "${INCLUDES[@]}" 2>/dev/null | tar -tf - | sort
} > "$MANIFEST"

FILE_COUNT=$(grep -cv '^#\|^$' "$MANIFEST" || true)
echo "==> ${FILE_COUNT} files staged."

# Now the tarball.
tar "${EXCLUDES[@]}" \
    --transform "s,^,${NAME}/," \
    -czf "$TARBALL" \
    "${INCLUDES[@]}"

# sha256 next to the tarball for integrity checks at install time.
if command -v sha256sum >/dev/null 2>&1; then
  (cd "$OUT_DIR" && sha256sum "${NAME}.tar.gz" > "${NAME}.tar.gz.sha256")
elif command -v shasum >/dev/null 2>&1; then
  (cd "$OUT_DIR" && shasum -a 256 "${NAME}.tar.gz" > "${NAME}.tar.gz.sha256")
fi

SIZE=$(du -h "$TARBALL" | awk '{print $1}')
echo
echo "==> Done."
echo "    ${TARBALL}        (${SIZE})"
echo "    ${MANIFEST}        (file list)"
[[ -f "${TARBALL}.sha256" ]] && echo "    ${TARBALL}.sha256       (integrity)"
