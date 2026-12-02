# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport Player — Vite build → nginx static
# Build context MUST be the repo root (`.`).
#   docker build -f docker/player.Dockerfile -t vewport-player .
# Build args (baked into JS bundle — Vite substitutes at compile time):
#   VITE_API_URL       default http://localhost:4000/v1
#   VITE_WS_URL        default http://localhost:4000
#   VITE_PORTAL_URL    dashboard origin for the pairing QR's claim deep link
#                      (e.g. https://app.vewport.com); empty ⇒ derived from
#                      VITE_API_URL by stripping the `api.` label
#   VITE_APP_VERSION   default 0.0.0
# ============================================================

# ---------- 1. deps ----------
FROM node:24-bookworm-slim AS deps
WORKDIR /repo

# @sentry/cli's postinstall downloads a binary from Sentry's CDN; we
# don't use Sentry at build time (DSN empty) and the fetch is flaky on
# the build host — skip it so `pnpm install` can't fail on a network blip.
ENV SENTRYCLI_SKIP_DOWNLOAD=1
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
# node-gyp toolchain — native deps compile a C++ addon when their
# prebuilt binary download is unavailable.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY turbo.json tsconfig.base.json ./
COPY apps/player/package.json ./apps/player/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/design-engine/package.json ./packages/design-engine/
COPY packages/animation-engine/package.json ./packages/animation-engine/
COPY packages/renderer/package.json ./packages/renderer/
COPY packages/ui/package.json ./packages/ui/

RUN --mount=type=cache,id=pnpm-player,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile \
      --filter "@vewport/player..."

# ---------- 2. build ----------
FROM deps AS build
WORKDIR /repo

ARG VITE_API_URL=http://localhost:4000/v1
ARG VITE_WS_URL=http://localhost:4000
ARG VITE_PORTAL_URL=
ARG VITE_APP_VERSION=0.0.0
ARG VITE_SENTRY_DSN=
ENV VITE_API_URL=${VITE_API_URL} \
    VITE_WS_URL=${VITE_WS_URL} \
    VITE_PORTAL_URL=${VITE_PORTAL_URL} \
    VITE_APP_VERSION=${VITE_APP_VERSION} \
    VITE_SENTRY_DSN=${VITE_SENTRY_DSN}

COPY tsconfig.base.json ./
COPY packages/shared-types ./packages/shared-types
COPY packages/animation-engine ./packages/animation-engine
COPY packages/renderer ./packages/renderer
COPY apps/player ./apps/player

RUN pnpm --filter "@vewport/shared-types" run build \
 && pnpm --filter "@vewport/animation-engine" run build \
 && pnpm --filter "@vewport/renderer" run build \
 && pnpm --filter "@vewport/player" run build

# ---------- 3. runtime ----------
FROM nginx:1.27-alpine AS runtime

COPY --from=build /repo/apps/player/dist /usr/share/nginx/html
COPY docker/nginx/conf.d/player.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

# Probe 127.0.0.1, not `localhost`: BusyBox wget resolves `localhost` to
# ::1 first and does not fall through to IPv4, but nginx listens on IPv4
# only — so a `localhost` probe spuriously fails and flaps the container.
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -q -O - http://127.0.0.1/healthz >/dev/null || exit 1
