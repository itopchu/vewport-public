# Force bash so we can use [[ ]] / set -e style recipes if needed.
# /bin/bash exists on every mainstream Linux distro and on macOS;
# Windows contributors should use Git Bash, WSL, or run the scripts
# directly. (Alpine images that ship without bash are not a target
# for this Makefile — they don't have `make` either.)
SHELL := /bin/bash
.DEFAULT_GOAL := help

PNPM ?= pnpm
DOCKER ?= docker
COMPOSE := $(DOCKER) compose

CONFIRM ?= 0

# `s=` lets `make logs s=odoo` route to one service. Empty default
# = tail everything. The test-stack targets pass "$(s)" through.
s ?=

# Compose file lists for the three environments we ship.
TEST_FILES     := -f docker-compose.yml -f docker-compose.test.yml
PROD_FILES     := -f docker-compose.prod.yml
SELFHOST_FILES := -f docker-compose.prod.yml -f distributions/odoo-selfhost/docker-compose.yml

.PHONY: help
help:
	@echo "Usage: make <target>"
	@echo ""
	@echo "Core:"
	@echo "  install       Install dependencies (pnpm install)"
	@echo "  update        Alias of install"
	@echo "  build         Build all packages/apps (pnpm build)"
	@echo "  dev           Start dev mode (pnpm dev)"
	@echo "  start         Alias of dev"
	@echo "  run           Alias of dev"
	@echo "  lint          Lint (pnpm lint)"
	@echo "  typecheck     TypeScript check (pnpm typecheck)"
	@echo "  test          Unit tests (pnpm test)"
	@echo "  test-int      Integration tests (pnpm test:integration)"
	@echo "  format        Format (pnpm format)"
	@echo "  format-check  Check formatting (pnpm format:check)"
	@echo ""
	@echo "Living docs (FEATURE_MAP + in-app help bundle):"
	@echo "  docs-sync     Copy docs/USER-GUIDE/*.md into the web /help bundle"
	@echo "  docs-check    GATE: bundle in sync + changed features carry doc updates"
	@echo ""
	@echo "Design system (tokens + conventions):"
	@echo "  tokens        Generate globals.css token region from design/tokens/*.tokens.json"
	@echo "  tokens-check  GATE: globals.css token region matches the token source"
	@echo "  design-check  GATE: token drift + filename conventions + no-raw-hex"
	@echo "  contrast-check WCAG-AA contrast report for solid semantic pairs (advisory)"
	@echo "  dup-report    Copy-paste duplication report (jscpd, report-only)"
	@echo ""
	@echo "TEST stack (full: api+web+player+marketing+odoo) — for end-to-end testing:"
	@echo "  up            Build + start everything"
	@echo "  down          Stop, keep volumes"
	@echo "  nuke          Stop + drop ALL volumes (clean slate)"
	@echo "  logs [s=svc]  Tail logs (all services, or one with s=odoo)"
	@echo "  ps            Service status"
	@echo "  restart s=X   Bounce one service"
	@echo "  build-test    Rebuild test-stack images"
	@echo "  seed          Re-run the Vewport demo seed"
	@echo "  urls          Print every URL + the demo credentials"
	@echo ""
	@echo "Odoo dev helpers (test stack must be up):"
	@echo "  odoo-init     Re-run module install (idempotent; safe to spam)"
	@echo "  odoo-update   Re-load addon code into the running DB (after Python edits)"
	@echo "  odoo-reset    Drop + recreate the Odoo DB (clean slate, no data loss elsewhere)"
	@echo "  odoo-shell    Open an Odoo Python REPL against the running DB"
	@echo ""
	@echo "Service recovery:"
	@echo "  recover s=X   Wipe + reinstall a wedged service (e.g. recover s=player)"
	@echo ""
	@echo "End-to-end demo:"
	@echo "  demo          One-shot: seed data + wire Odoo + sync screens"
	@echo "                Run after 'make up'. See URLs/credentials in output."
	@echo ""
	@echo "Production stack (mirrors what self-host customers run):"
	@echo "  prod-up       Start production compose (needs .env)"
	@echo "  prod-down     Stop production compose"
	@echo "  prod-build    Build production images"
	@echo ""
	@echo "Odoo self-host bundle (one-time-purchase distribution):"
	@echo "  selfhost-up       Start prod stack + Odoo overlay"
	@echo "  selfhost-down     Stop prod stack + Odoo overlay"
	@echo "  selfhost-build    Build the bundle images"
	@echo "  selfhost-package  Build a customer-facing tarball under dist/"
	@echo ""
	@echo "Backend-only dev compose (no Odoo, used during normal development):"
	@echo "  infra-up      Start services (docker compose up -d)"
	@echo "  infra-down    Stop services (docker compose down)"
	@echo "  infra-ps      Show service status (docker compose ps)"
	@echo "  infra-logs    Tail logs (docker compose logs -f)"
	@echo ""
	@echo "Database (via pnpm scripts):"
	@echo "  db-migrate    Run DB migrations (pnpm db:migrate)"
	@echo "  db-generate   Generate migration (pnpm db:migrate:generate)"
	@echo "  db-revert     Revert last migration (pnpm db:migrate:revert)"
	@echo "  db-seed       Seed database (pnpm db:seed)"
	@echo ""
	@echo "Cleanup:"
	@echo "  clean         Remove build outputs/caches"
	@echo "  reset         Destructive local reset (requires CONFIRM=1)"
	@echo "               Example: make reset CONFIRM=1"
	@echo ""
	@echo "Platform notes:"
	@echo "  Linux/macOS:  works out of the box (Make + bash + Docker)."
	@echo "  Windows:      use WSL2, Git Bash, or run scripts/*.sh directly."

.PHONY: check-pnpm
check-pnpm:
	@command -v $(PNPM) >/dev/null 2>&1 || { echo "pnpm not found in PATH"; exit 1; }

.PHONY: check-docker
check-docker:
	@command -v $(DOCKER) >/dev/null 2>&1 || { echo "docker not found in PATH"; exit 1; }
	@$(COMPOSE) version >/dev/null 2>&1 || { echo "docker compose is not available"; exit 1; }

.PHONY: install
install: check-pnpm
	$(PNPM) install

.PHONY: update
update: install

.PHONY: build
build: check-pnpm
	$(PNPM) build

.PHONY: dev
dev: check-pnpm
	$(PNPM) dev

.PHONY: start
start: dev

.PHONY: run
run: dev

.PHONY: lint
lint: check-pnpm
	$(PNPM) lint

.PHONY: typecheck
typecheck: check-pnpm
	$(PNPM) typecheck

.PHONY: test
test: check-pnpm
	$(PNPM) test

.PHONY: test-int
test-int: check-pnpm
	$(PNPM) test:integration

.PHONY: format
format: check-pnpm
	$(PNPM) format

.PHONY: format-check
format-check: check-pnpm
	$(PNPM) format:check

# ============================================================
# Living docs — keep the agent FEATURE_MAP + the in-app /help
# bundle in lockstep with the code. Modelled on the existing
# PROJECT_STATE freshness gate (scripts/check-state-doc-fresh.sh).
# Both scripts are dependency-free Node ESM (node: built-ins only),
# so they run on any contributor machine with Node and need no
# Docker/pnpm. See CLAUDE.md Rule 11 (DOCS STAY IN LOCKSTEP).
# ============================================================

# Copy docs/USER-GUIDE/*.md -> apps/web/src/content/user-guide/*.md so the
# in-app /help viewer ships the latest guides.
.PHONY: docs-sync
docs-sync:
	node scripts/docs/sync-user-guide.mjs

# Release gate: (1) the help bundle must already match docs/USER-GUIDE/, and
# (2) a code change to a feature module / web route must come with a matching
# FEATURE_MAP / user-guide update. Exits non-zero with an actionable message on
# drift. Run this before shipping.
.PHONY: docs-check
docs-check:
	node scripts/docs/sync-user-guide.mjs --check && node scripts/docs/check-docs-fresh.mjs

# 10-locale message-catalog parity (keys + ICU placeholders). Mirrors the CI
# `pnpm i18n:check` step so local and CI gate sets agree.
.PHONY: i18n-check
i18n-check:
	node scripts/i18n/check-parity.mjs

# Per-route first-load JS budgets. Mirrors the CI `pnpm check:bundle` step; run
# after a build so the route artifacts exist.
.PHONY: bundle-check
bundle-check:
	node scripts/check-bundle-budget.mjs

# ============================================================
# Design system — generate the design-token region of
# apps/web/src/styles/globals.css from the W3C-DTCG token source
# (design/tokens/vewport.tokens.json) and gate filename conventions
# + no-raw-hex. Dependency-free Node ESM (node: built-ins only), so it
# runs anywhere Node does. See docs/UI_DESIGN_SYSTEM.md + docs/CONVENTIONS.md.
# ============================================================
.PHONY: tokens
tokens:
	node scripts/design/build-tokens.mjs

.PHONY: tokens-check
tokens-check:
	node scripts/design/build-tokens.mjs --check

.PHONY: design-check
design-check:
	node scripts/design/build-tokens.mjs --check && node scripts/design/check-conventions.mjs && node scripts/design/check-contrast.mjs --strict && node scripts/design/check-brand-hue.mjs && node scripts/design/check-adoption.mjs && node scripts/design/check-motion-mirror.mjs && node scripts/check-rebrand-leftovers.mjs

# WCAG-AA contrast report for every semantic text/fill pair. Translucent
# tone pairs are composited and checked statically here — they are NOT
# deferred to a runtime gate (the axe-core gate that comment once named was
# never installed in this repo, so 12 tone pairs went unverified for months).
.PHONY: contrast-check
contrast-check:
	node scripts/design/check-contrast.mjs

# Is every shipped primitive actually used? Ratchet baseline: new orphans
# fail, the recorded backlog may only shrink. See ADR 188.
.PHONY: adoption-check
adoption-check:
	node scripts/design/check-adoption.mjs

# Enforces the blue brand band (OKLCH hue 255-268) across every app, so an
# accent can never drift toward the stock indigo-violet (277).
.PHONY: brand-hue-check
brand-hue-check:
	node scripts/design/check-brand-hue.mjs

# Report-only duplication scan (no committed dependency; uses npx).
.PHONY: dup-report
dup-report:
	npx --yes jscpd apps/web/src apps/api/src --min-lines 12 --min-tokens 80 --reporters consoleFull || true

.PHONY: infra-up
infra-up: check-docker
	$(COMPOSE) up -d

.PHONY: infra-down
infra-down: check-docker
	$(COMPOSE) down

.PHONY: infra-ps
infra-ps: check-docker
	$(COMPOSE) ps

.PHONY: infra-logs
infra-logs: check-docker
	$(COMPOSE) logs -f

# ============================================================
# TEST stack — full env (api+web+player+marketing+odoo).
# Delegates to scripts/test-up.sh which is the source of truth
# for the multi-file compose invocation + the seed wiring.
#
# We invoke the script via `bash scripts/...` (not `./scripts/...`)
# so the targets work even if the executable bit got dropped — a
# common gotcha when a Windows contributor edits the file and
# git's filemode handling reverts the +x.
# ============================================================

.PHONY: up
up: check-docker
	bash scripts/test-up.sh up

.PHONY: down
down: check-docker
	bash scripts/test-up.sh down

.PHONY: nuke
nuke: check-docker
	bash scripts/test-up.sh nuke

.PHONY: logs
logs: check-docker
	bash scripts/test-up.sh logs $(s)

.PHONY: ps
ps: check-docker
	bash scripts/test-up.sh ps

.PHONY: restart
restart: check-docker
	bash scripts/test-up.sh restart $(s)

.PHONY: build-test
build-test: check-docker
	bash scripts/test-up.sh build $(s)

.PHONY: seed
seed: check-docker
	bash scripts/test-up.sh seed

.PHONY: urls
urls:
	@bash scripts/test-up.sh urls

# ------------------------------------------------------------
# Odoo dev helpers — only useful while the test stack is up.
# All run against the running odoo container in the test stack.
# ------------------------------------------------------------

.PHONY: odoo-init
odoo-init: check-docker
	bash scripts/test-up.sh odoo-init

.PHONY: odoo-reset
odoo-reset: check-docker
	bash scripts/test-up.sh odoo-reset

.PHONY: odoo-shell
odoo-shell: check-docker
	bash scripts/test-up.sh odoo-shell

.PHONY: odoo-update
odoo-update: check-docker
	bash scripts/test-up.sh odoo-update

# Recover a wedged service (typically: pnpm install was killed mid-flight
# and the node_modules volume now has a malformed package.json).
# Usage:  make recover s=player
.PHONY: recover
recover: check-docker
	bash scripts/test-up.sh recover $(s)

# ============================================================
# End-to-end demo bootstrap — wires the cross-product flow:
#   pnpm seed:demo -> mint API key -> push into Odoo -> sync screens
# ============================================================

.PHONY: demo
demo: check-docker
	@echo "==> Running pnpm seed:demo (idempotent)..."
	@bash scripts/test-up.sh seed
	@echo ""
	@echo "==> Bootstrapping the cross-product demo (Odoo wiring)..."
	@bash scripts/demo-bootstrap.sh

# ============================================================
# Production stack
# ============================================================

.PHONY: prod-up
prod-up: check-docker
	$(COMPOSE) $(PROD_FILES) up -d

.PHONY: prod-down
prod-down: check-docker
	$(COMPOSE) $(PROD_FILES) down

.PHONY: prod-build
prod-build: check-docker
	$(COMPOSE) $(PROD_FILES) build

# ============================================================
# Odoo self-host bundle
# ============================================================

.PHONY: selfhost-up
selfhost-up: check-docker
	bash distributions/odoo-selfhost/scripts/up.sh up

.PHONY: selfhost-down
selfhost-down: check-docker
	bash distributions/odoo-selfhost/scripts/up.sh down

.PHONY: selfhost-build
selfhost-build: check-docker
	bash distributions/odoo-selfhost/scripts/up.sh build

.PHONY: selfhost-package
selfhost-package:
	bash distributions/odoo-selfhost/scripts/package-release.sh

.PHONY: db-migrate
db-migrate: check-pnpm
	$(PNPM) db:migrate

.PHONY: db-generate
db-generate: check-pnpm
	$(PNPM) db:migrate:generate

.PHONY: db-revert
db-revert: check-pnpm
	$(PNPM) db:migrate:revert

.PHONY: db-seed
db-seed: check-pnpm
	$(PNPM) db:seed

.PHONY: clean
clean:
	@echo "Cleaning build outputs/caches..."
	@rm -rf .turbo
	@find . -type d \( -name dist -o -name .next -o -name out -o -name coverage \) -prune -exec rm -rf {} +

.PHONY: reset
reset:
	@if [ "$(CONFIRM)" != "1" ]; then \
		echo "Refusing to run reset without CONFIRM=1"; \
		echo "Example: make reset CONFIRM=1"; \
		exit 1; \
	fi
	@echo "Resetting local dev environment (node_modules + build outputs)..."
	@$(MAKE) infra-down >/dev/null 2>&1 || true
	@find . -type d -name node_modules -prune -exec rm -rf {} +
	@$(MAKE) clean
	@$(MAKE) install
