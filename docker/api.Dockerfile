# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport API — NestJS multi-stage build
# Build context MUST be the repo root (`.`), not `apps/api/`.
#   docker build -f docker/api.Dockerfile -t vewport-api .
# ============================================================

# ---------- 1. deps ----------
FROM node:24-bookworm-slim AS deps
WORKDIR /repo

# @sentry/cli's postinstall downloads a binary from Sentry's CDN; we
# don't use Sentry at build time (DSN empty) and the fetch is flaky on
# the build host — skip it so `pnpm install` can't fail on a network blip.
ENV SENTRYCLI_SKIP_DOWNLOAD=1 \
    PNPM_MAX_WORKERS=1 \
    NODE_OPTIONS="--max-old-space-size=512 --max-semi-space-size=4"
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
# node-gyp toolchain — native deps (e.g. @sentry/profiling-node) compile
# a C++ addon when their prebuilt binary download is unavailable.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# Lockfile + workspace manifests only → maximises cache hits.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY turbo.json tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/design-engine/package.json ./packages/design-engine/
COPY packages/animation-engine/package.json ./packages/animation-engine/
COPY packages/renderer/package.json ./packages/renderer/
COPY packages/ui/package.json ./packages/ui/
# Web/player manifests are copied only to satisfy the workspace graph,
# their deps resolve fine without their source trees.
COPY apps/web/package.json ./apps/web/
COPY apps/player/package.json ./apps/player/

RUN --mount=type=cache,id=pnpm-api,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --child-concurrency=1 --network-concurrency=4 \
      --filter "@vewport/api..." \
      --filter "@vewport/shared-types"

# ---------- 2. build ----------
FROM deps AS build
WORKDIR /repo
# TypeScript needs more old space than dependency installation. This stage-only
# budget is not inherited by the fresh runtime stage below.
ENV NODE_OPTIONS="--max-old-space-size=1024 --max-semi-space-size=4"

COPY tsconfig.base.json turbo.json ./
COPY packages/shared-types ./packages/shared-types
COPY apps/api ./apps/api

# Build shared-types first (CJS+ESM+types), then the API.
RUN pnpm --filter "@vewport/shared-types" run build \
 && pnpm --filter "@vewport/api" run build

# Prune dev dependencies for a lean runtime layer.
# pnpm v10 only deploys injected workspaces by default; `--legacy` restores
# the v9 behaviour (hard-copy workspace deps into the deploy dir).
RUN pnpm --filter "@vewport/api" deploy --legacy --prod /out/api \
 && cp -r /repo/apps/api/dist /out/api/dist \
 && cp -r /repo/apps/api/scripts /out/api/scripts

# ---------- 3. runtime ----------
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=4000
WORKDIR /app

# sharp (thumbnail pipeline) needs libvips + libc bits already present in bookworm-slim.
# ffmpeg is required for video thumbnail extraction by the media-process worker.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini curl ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# Writable upload target used by LocalThumbnailStorage.
RUN mkdir -p /app/uploads/thumbnails \
 && addgroup --system --gid 1001 app \
 && adduser  --system --uid 1001 --ingroup app app \
 && chown app:app /app/uploads /app/uploads/thumbnails
# Apply ownership while copying. Recursively changing it afterwards duplicates
# metadata work across the entire dependency tree on overlay filesystems.
COPY --from=build --chown=1001:1001 /out/api /app
USER app

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD curl -fsS http://localhost:4000/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
