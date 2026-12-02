# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport Marketing — Next.js 15 App Router, standalone output
# Build context MUST be the repo root (`.`).
#   docker build -f docker/marketing.Dockerfile -t vewport-marketing .
# Build args:
#   NEXT_PUBLIC_API_URL        (api origin incl. /v1 — the /contact form POSTs here)
#   NEXT_PUBLIC_APP_URL        (the dashboard URL the CTAs link to)
#   NEXT_PUBLIC_MARKETING_URL  (this site's own canonical/OG/sitemap base)
# The marketing app has no @vewport/* workspace dependencies, so
# this build is self-contained — no workspace packages are pre-built.
# ============================================================

# ---------- 1. deps ----------
FROM node:24-bookworm-slim AS deps
WORKDIR /repo

ENV SENTRYCLI_SKIP_DOWNLOAD=1
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

# Lockfile + every workspace manifest → the pnpm workspace graph must
# resolve even though only marketing is installed.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY turbo.json tsconfig.base.json ./
COPY apps/marketing/package.json ./apps/marketing/
COPY apps/web/package.json ./apps/web/
COPY apps/api/package.json ./apps/api/
COPY apps/player/package.json ./apps/player/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/design-engine/package.json ./packages/design-engine/
COPY packages/animation-engine/package.json ./packages/animation-engine/
COPY packages/renderer/package.json ./packages/renderer/
COPY packages/ui/package.json ./packages/ui/

RUN --mount=type=cache,id=pnpm-marketing,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile \
      --filter "@vewport/marketing..."

# ---------- 2. build ----------
FROM deps AS build
WORKDIR /repo

ARG NEXT_PUBLIC_API_URL=https://api.vewport.com/v1
ARG NEXT_PUBLIC_APP_URL=https://app.vewport.com
ARG NEXT_PUBLIC_MARKETING_URL=https://vewport.com
# Analytics + search-engine verification (all optional; empty = disabled).
# These are inlined into the client bundle at build, so the image must be
# rebuilt to change them (set the values via compose build.args).
ARG NEXT_PUBLIC_GA_ID=
ARG NEXT_PUBLIC_POSTHOG_KEY=
ARG NEXT_PUBLIC_POSTHOG_HOST=https://eu.i.posthog.com
ARG NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION=
ARG NEXT_PUBLIC_BING_SITE_VERIFICATION=
ARG NEXT_PUBLIC_YANDEX_VERIFICATION=
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL} \
    NEXT_PUBLIC_MARKETING_URL=${NEXT_PUBLIC_MARKETING_URL} \
    NEXT_PUBLIC_GA_ID=${NEXT_PUBLIC_GA_ID} \
    NEXT_PUBLIC_POSTHOG_KEY=${NEXT_PUBLIC_POSTHOG_KEY} \
    NEXT_PUBLIC_POSTHOG_HOST=${NEXT_PUBLIC_POSTHOG_HOST} \
    NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION=${NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION} \
    NEXT_PUBLIC_BING_SITE_VERIFICATION=${NEXT_PUBLIC_BING_SITE_VERIFICATION} \
    NEXT_PUBLIC_YANDEX_VERIFICATION=${NEXT_PUBLIC_YANDEX_VERIFICATION} \
    NEXT_TELEMETRY_DISABLED=1 \
    # CRITICAL (issue #55785): `next build` MUST run with
    # NODE_ENV=production. Under NODE_ENV=development the App-Router
    # build synthesizes the Pages-Router `_document`/`_error` shim and
    # crashes prerendering `/404` with "<Html> should not be imported
    # outside of pages/_document". With NODE_ENV=production the
    # error.tsx + global-error.tsx + not-found.tsx boundaries suppress
    # the shim and the standalone build completes cleanly. Set it
    # explicitly so an inherited dev env can never re-trigger the bug.
    NODE_ENV=production \
    # The filtered install does not fetch the @typescript-eslint/*
    # plugins hoisted to the workspace root; skip lint in the build
    # (type-checking still runs). Lint stays a CI/local gate.
    NEXT_LINT=off

COPY tsconfig.base.json ./
COPY apps/marketing ./apps/marketing

RUN pnpm --filter "@vewport/marketing" run build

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

# Next.js standalone output: server.js + minimal node_modules.
COPY --from=build --chown=app:app /repo/apps/marketing/.next/standalone ./
COPY --from=build --chown=app:app /repo/apps/marketing/.next/static ./apps/marketing/.next/static

USER app
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD curl -fsS -o /dev/null http://127.0.0.1:3000/ || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/marketing/server.js"]
