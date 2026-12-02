# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport Kiosk runtime — Vite build → nginx static
# Build context MUST be the repo root (`.`).
#   docker build -f docker/kiosk.Dockerfile -t vewport-kiosk .
#
# NO build args. Unlike the player, the kiosk runtime never calls
# the api directly — it is loaded BY the player in the interactive
# overlay iframe and talks ONLY over the postMessage bridge
# (apps/kiosk/src/bridge.ts). The bridge `init` carries the template
# id + theme + server-resolved catalog, so the image is deployment-
# agnostic: one image works for any hostname.
# ============================================================

# ---------- 1. deps ----------
FROM node:24-bookworm-slim AS deps
WORKDIR /repo

RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

# The kiosk workspace graph is tiny: @vewport/kiosk -> @vewport/shared-types
# (types only, consumed from SOURCE via tsconfig paths + the vite alias — no
# dist build needed, which also sidesteps the shared-types filter-build gotcha).
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY turbo.json tsconfig.base.json ./
COPY apps/kiosk/package.json ./apps/kiosk/
COPY packages/shared-types/package.json ./packages/shared-types/

RUN --mount=type=cache,id=pnpm-kiosk,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile \
      --filter "@vewport/kiosk..."

# ---------- 2. build ----------
FROM deps AS build
WORKDIR /repo

COPY packages/shared-types ./packages/shared-types
COPY apps/kiosk ./apps/kiosk

# `tsc -p tsconfig.json && vite build` — tsc resolves @vewport/shared-types
# to ../../packages/shared-types/src via the kiosk tsconfig paths.
RUN pnpm --filter "@vewport/kiosk" run build

# ---------- 3. runtime ----------
FROM nginx:1.27-alpine AS runtime

COPY --from=build /repo/apps/kiosk/dist /usr/share/nginx/html
COPY docker/nginx/conf.d/kiosk.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

# Probe 127.0.0.1, not `localhost`: BusyBox wget resolves `localhost` to
# ::1 first and does not fall through to IPv4, but nginx listens on IPv4
# only — so a `localhost` probe spuriously fails and flaps the container.
# (Same gotcha as the player image.)
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -q -O - http://127.0.0.1/healthz >/dev/null || exit 1
