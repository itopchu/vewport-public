# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport Web — Next.js 14 App Router, standalone output
# Build context MUST be the repo root (`.`).
#   docker build -f docker/web.Dockerfile -t vewport-web .
# Build args:
#   NEXT_PUBLIC_API_URL     (baked into client bundle; default http://localhost:4000/v1)
#   NEXT_PUBLIC_APP_URL     (optional)
#   NEXT_PUBLIC_PLAYER_URL  (player URL shown in the pairing card; default localhost:3001)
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
# node-gyp toolchain — native deps compile a C++ addon when their
# prebuilt binary download is unavailable.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY turbo.json tsconfig.base.json ./
COPY apps/web/package.json ./apps/web/
COPY apps/api/package.json ./apps/api/
COPY apps/player/package.json ./apps/player/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/design-engine/package.json ./packages/design-engine/
COPY packages/animation-engine/package.json ./packages/animation-engine/
COPY packages/renderer/package.json ./packages/renderer/
COPY packages/ui/package.json ./packages/ui/

RUN --mount=type=cache,id=pnpm-web,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --child-concurrency=1 --network-concurrency=4 \
      --filter "@vewport/web..."

# ---------- 2. build ----------
FROM deps AS build
WORKDIR /repo
ENV NODE_OPTIONS="--max-old-space-size=1024 --max-semi-space-size=4" \
    NEXT_BUILD_WORKERS=1

ARG NEXT_PUBLIC_API_URL=http://localhost:4000/v1
ARG NEXT_PUBLIC_APP_URL=http://localhost:3000
ARG NEXT_PUBLIC_PLAYER_URL=http://localhost:3001
# The public marketing site (vewport.com). The auth pages bake a "back to the
# main site" link from this at build time, so it must be the real origin in
# prod — otherwise the link falls back to the localhost dev default.
ARG NEXT_PUBLIC_MARKETING_URL=http://localhost:4403
ARG NEXT_PUBLIC_SENTRY_DSN=
# SAML SSO surfaces (settings card + login SSO panel) — DARK by default.
# Empty = false; pass "true" to bake the SAML UI into the bundle.
ARG NEXT_PUBLIC_SAML_ENABLED=
ARG NEXT_PUBLIC_CONTROLLED_UPLOADS_ENABLED=false
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL} \
    NEXT_PUBLIC_PLAYER_URL=${NEXT_PUBLIC_PLAYER_URL} \
    NEXT_PUBLIC_MARKETING_URL=${NEXT_PUBLIC_MARKETING_URL} \
    NEXT_PUBLIC_SENTRY_DSN=${NEXT_PUBLIC_SENTRY_DSN} \
    NEXT_PUBLIC_SAML_ENABLED=${NEXT_PUBLIC_SAML_ENABLED} \
    NEXT_PUBLIC_CONTROLLED_UPLOADS_ENABLED=${NEXT_PUBLIC_CONTROLLED_UPLOADS_ENABLED} \
    NEXT_TELEMETRY_DISABLED=1 \
    # The filtered install does not fetch the @typescript-eslint/*
    # plugins hoisted to the workspace root; skip lint in the build
    # (type-checking still runs). Lint stays a CI/local gate.
    NEXT_LINT=off

# Source trees for workspace packages that get transpiled by Next.
COPY tsconfig.base.json ./
COPY packages/shared-types ./packages/shared-types
COPY packages/design-engine ./packages/design-engine
COPY packages/animation-engine ./packages/animation-engine
COPY packages/renderer ./packages/renderer
COPY packages/ui ./packages/ui
COPY apps/web ./apps/web

# Build every workspace package web depends on (shared-types, design-engine,
# animation-engine, renderer, …) before the Next build — web resolves them
# via their dist output. `^...` selects web's deps, built in topo order.
RUN pnpm --filter "@vewport/web^..." run build \
 && pnpm --filter "@vewport/web" run build

# ---------- 3. runtime ----------
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends tini curl \
 && rm -rf /var/lib/apt/lists/* \
 && addgroup --system --gid 1001 app \
 && adduser  --system --uid 1001 --ingroup app app

# Next.js standalone output: server.js + minimal node_modules in .next/standalone
# Static assets must be copied alongside.
COPY --from=build --chown=app:app /repo/apps/web/.next/standalone ./
COPY --from=build --chown=app:app /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=app:app /repo/apps/web/public ./apps/web/public

# In-app /help/[slug] guide markdown. `next.config.js` already traces these into
# .next/standalone via outputFileTracingIncludes; this COPY is a defensive
# fallback so the guides exist at the exact path guides.ts resolves
# (/app/apps/web/src/content/user-guide) even if the tracer ever misses them.
# Without the markdown the help pages 404 in production.
COPY --from=build --chown=app:app /repo/apps/web/src/content/user-guide ./apps/web/src/content/user-guide

USER app
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD curl -fsS http://localhost:3000/ || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/web/server.js"]
