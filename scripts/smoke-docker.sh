#!/usr/bin/env bash
# Session 6.5 / Track C — operator-runnable Docker image smoke.
#
# Verifies that the api Docker image:
#   1. builds cleanly via docker-compose.prod.yml, AND
#   2. has ffmpeg available at runtime (Session 6.3 / Decision #94 — the
#      HLS transcode ladder calls out to the ffmpeg binary).
#
# Closes the partial "Docker images build successfully" gate by giving a
# single command that exits non-zero on either failure.
#
# Usage:
#   pnpm smoke:docker
#   # or directly:
#   bash scripts/smoke-docker.sh
#
# Skips silently with exit 0 when the Docker daemon isn't running
# (CI-safe; matches the smoke:sentry no-op-on-missing-DSN convention).
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null 2>&1; then
  echo "[smoke:docker] docker CLI not on PATH — skipping"
  exit 0
fi

if ! docker info >/dev/null 2>&1; then
  echo "[smoke:docker] Docker daemon not running — skipping"
  exit 0
fi

if [ ! -f docker-compose.prod.yml ]; then
  echo "[smoke:docker] FAIL: docker-compose.prod.yml not found at $(pwd)/docker-compose.prod.yml"
  exit 1
fi

echo "[smoke:docker] building api image via docker-compose.prod.yml..."
if ! docker compose -f docker-compose.prod.yml build api; then
  echo "[smoke:docker] FAIL: api image build failed"
  exit 1
fi

echo "[smoke:docker] verifying ffmpeg in api image..."
# --no-deps avoids spinning up postgres/redis/minio just to inspect a binary.
# --rm cleans up the throwaway container after the check.
if ! docker compose -f docker-compose.prod.yml run --rm --no-deps --entrypoint sh api -c 'ffmpeg -version | head -n 1'; then
  echo "[smoke:docker] FAIL: ffmpeg not available in api image (Decision #94 — HLS ladder requires it)"
  exit 1
fi

echo "[smoke:docker] OK"
