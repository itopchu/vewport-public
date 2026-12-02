# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport Screen Recorder (SA-16 / ST-11)
#
# Same NestJS api codebase as docker/api.Dockerfile, but the runtime
# layer additionally bundles Chromium + ffmpeg so the gated
# `ScreenRecordingProcessor` can headlessly render a screen's player URL
# and screencast it to a .webm. Kept as a SEPARATE image so the much
# larger Chromium apt layer (~400 MB) never bloats the lean api image.
#
# Build context MUST be the repo root (`.`), not `apps/api/`.
#   docker build -f docker/recorder.Dockerfile -t vewport-recorder .
#
# At runtime, RECORDER_WORKER_ENABLED=true makes THIS process the only
# one that attaches the BullMQ worker draining the `screen-recording`
# queue; the api process leaves the flag off (it has no Chromium).
# ============================================================

# ---------- 1. deps ----------
FROM node:24-bookworm-slim AS deps
WORKDIR /repo

ENV SENTRYCLI_SKIP_DOWNLOAD=1
# puppeteer-core ships NO browser download (we point it at the apt
# Chromium below), so skip any incidental Chromium fetch during install.
ENV PUPPETEER_SKIP_DOWNLOAD=1
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY turbo.json tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/design-engine/package.json ./packages/design-engine/
COPY packages/animation-engine/package.json ./packages/animation-engine/
COPY packages/renderer/package.json ./packages/renderer/
COPY packages/ui/package.json ./packages/ui/
COPY apps/web/package.json ./apps/web/
COPY apps/player/package.json ./apps/player/

RUN --mount=type=cache,id=pnpm-recorder,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile \
      --filter "@vewport/api..." \
      --filter "@vewport/shared-types"

# ---------- 2. build ----------
FROM deps AS build
WORKDIR /repo

COPY tsconfig.base.json turbo.json ./
COPY packages/shared-types ./packages/shared-types
COPY apps/api ./apps/api

RUN pnpm --filter "@vewport/shared-types" run build \
 && pnpm --filter "@vewport/api" run build

RUN pnpm --filter "@vewport/api" deploy --legacy --prod /out/api \
 && cp -r /repo/apps/api/dist /out/api/dist \
 && cp -r /repo/apps/api/scripts /out/api/scripts

# ---------- 3. runtime ----------
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    # Default RECORDER on for this image; the api image leaves it unset.
    RECORDER_WORKER_ENABLED=true \
    # puppeteer-core launches the apt-installed Chromium (matches the
    # RECORDER_CHROMIUM_PATH default in app.config.ts).
    RECORDER_CHROMIUM_PATH=/usr/bin/chromium
WORKDIR /app

# Chromium for the headless render, ffmpeg for the JPEG-frames → webm
# encode, plus the font + libs Chromium needs to rasterise real content.
# tini reaps the zombie Chromium child processes a long-running recorder
# would otherwise leak. curl is kept for the healthcheck.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      tini curl ffmpeg chromium \
      fonts-liberation fonts-noto-color-emoji fonts-noto-cjk \
      libnss3 libatk-bridge2.0-0 libatk1.0-0 libcups2 libdrm2 \
      libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
      libgbm1 libpango-1.0-0 libcairo2 libasound2 \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /out/api /app
# Writable upload + temp targets. Captures land under the system tmpdir,
# which is /tmp; ensure the app user owns a writable area.
RUN mkdir -p /app/uploads/thumbnails \
 && addgroup --system --gid 1001 app \
 && adduser  --system --uid 1001 --ingroup app app \
 && chown -R app:app /app
USER app

EXPOSE 4000

# The recorder runs the SAME Nest app (so it serves /health too). Reuse
# the api healthcheck so an unhealthy recorder is visible to compose.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=5 \
  CMD curl -fsS http://localhost:4000/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
