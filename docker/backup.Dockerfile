# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport backup runner
# ============================================================
# node:24 + postgresql-client so pg_dump is on PATH.
# Bundled via the `backup` profile in docker-compose.prod.yml so
# it does NOT start with the rest of the stack — invoke with:
#   docker compose -f docker-compose.prod.yml --profile backup \
#     run --rm backup
# ============================================================

# ---------- deps ----------
FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS node-runtime
FROM node-runtime AS deps
WORKDIR /repo
ENV PNPM_MAX_WORKERS=1 \
    NODE_OPTIONS="--max-old-space-size=512 --max-semi-space-size=4"

RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY turbo.json tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY apps/player/package.json ./apps/player/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/design-engine/package.json ./packages/design-engine/
COPY packages/animation-engine/package.json ./packages/animation-engine/
COPY packages/renderer/package.json ./packages/renderer/
COPY packages/ui/package.json ./packages/ui/
COPY apps/api/scripts/backup.mjs apps/api/scripts/s3-path-style.mjs ./apps/api/scripts/

RUN --mount=type=cache,id=pnpm-backup,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod \
      --ignore-scripts --child-concurrency=1 --network-concurrency=4 \
      --filter "@vewport/api..." \
 && pnpm --filter "@vewport/api" exec esbuild scripts/backup.mjs \
      --bundle --platform=node --target=node24 --format=esm \
      '--banner:js=import { createRequire as backupCreateRequire } from "node:module"; const require = backupCreateRequire(import.meta.url);' \
      --legal-comments=linked --outfile=/out/backup.mjs

# ---------- runtime ----------
FROM postgres:16-bookworm@sha256:e8a07d2c7579b038938cdba6c539e580e5001caf9ea203d397b5cc83e76bd938 AS tools
WORKDIR /app

# pg_dump must be at least the server major version (the bundled DB is16).
# Both images use Bookworm, so the Node24 binary shares the runtime ABI.
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
RUN apt-get update \
 && apt-get install -y --no-install-recommends libstdc++6 libatomic1 ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && node --version | grep -E '^v24\.' \
 && pg_dump --version | grep -E ' 16\.'

FROM tools AS runtime
# Bundle the frozen installed dependencies once. A second workspace resolution
# increases build memory and can diverge from the reviewed lockfile.
COPY --from=deps /out/ /app/

ENTRYPOINT ["node"]
CMD ["/app/backup.mjs"]
