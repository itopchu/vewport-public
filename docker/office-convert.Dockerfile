# syntax=docker/dockerfile:1.7
# ============================================================
# Vewport Office/Deck Converter (P1b)
#
# Same NestJS api codebase as docker/api.Dockerfile, but the runtime layer
# additionally bundles LibreOffice (headless) + poppler-utils so the gated
# `OfficeConvertProcessor` can turn an uploaded .pptx/.ppt/.odp/.pdf into
# per-page PNGs. Kept as a SEPARATE image so the large LibreOffice apt layer
# (~400 MB) never bloats the lean api image — mirrors docker/recorder.Dockerfile.
#
# Build context MUST be the repo root (`.`), not `apps/api/`.
#   docker build -f docker/office-convert.Dockerfile -t vewport-office-convert .
#
# At runtime OFFICE_CONVERT_WORKER_ENABLED=true makes THIS process the only one
# that attaches the BullMQ worker draining the `office-convert` queue; the api
# process leaves the flag off (it has no LibreOffice/poppler).
# ============================================================

# ---------- 1. deps ----------
FROM node:24-bookworm-slim AS deps
WORKDIR /repo

ENV SENTRYCLI_SKIP_DOWNLOAD=1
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

RUN --mount=type=cache,id=pnpm-office,target=/root/.local/share/pnpm/store \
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
    # Default the converter ON for this image; the api image leaves it unset.
    OFFICE_CONVERT_WORKER_ENABLED=true \
    # LibreOffice's binary is `soffice`; poppler's page rasterizer is `pdftoppm`.
    OFFICE_SOFFICE_PATH=/usr/bin/soffice \
    OFFICE_PDFTOPPM_PATH=/usr/bin/pdftoppm \
    # `adduser --system` leaves HOME=/nonexistent, which makes fontconfig fail
    # ("No writable cache directories") and forces LibreOffice to rescan every
    # bundled font on EVERY conversion. Give the runtime user a real home.
    # (The per-conversion LibreOffice profile is pinned separately by the
    # rasterizer via -env:UserInstallation, so it does not depend on this.)
    HOME=/home/app
WORKDIR /app

# LibreOffice Impress (pptx/odp → pdf) + poppler-utils (pdf → png), plus the
# fonts LibreOffice needs to render real decks faithfully. tini reaps the
# zombie soffice child processes a long-running converter would leak. curl is
# kept for the healthcheck.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      tini curl poppler-utils \
      libreoffice-impress libreoffice-core \
      fonts-liberation fonts-noto-color-emoji fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /out/api /app
RUN mkdir -p /app/uploads/thumbnails \
 && addgroup --system --gid 1001 app \
 && adduser  --system --uid 1001 --ingroup app app \
 && mkdir -p /home/app/.cache \
 && chown -R app:app /app /home/app
USER app

EXPOSE 4000

# Runs the SAME Nest app (so it serves /health too). Reuse the api healthcheck.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD curl -fsS http://localhost:4000/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
