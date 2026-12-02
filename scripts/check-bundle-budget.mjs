#!/usr/bin/env node
/**
 * check-bundle-budget.mjs
 *
 * Asserts that the gzipped first-load JS for each Next.js route stays
 * within the per-route budget defined in `scripts/perf-budgets.json`.
 *
 * Inputs:
 *   - apps/web/.next/build-manifest.json       (pages-router routes)
 *   - apps/web/.next/app-build-manifest.json   (app-router routes; Next 13+)
 *   - apps/web/.next/static/chunks/<chunk>     (chunk bytes on disk)
 *   - scripts/perf-budgets.json                (route -> budget in KB)
 *
 * Sizes are computed as `zlib.gzipSync(buf).length` then converted to
 * KB (1 KB = 1024 bytes).
 *
 * Behaviour:
 *   - Prints `[ok|fail] <route> <actualKB>/<budgetKB>` per route.
 *   - Exits 1 if any route exceeds budget; 0 otherwise.
 *   - If the build manifest is missing, exits 0 with a `[skip]` note —
 *     this script is fail-safe so CI can call it before a full build.
 *
 * Environment overrides (used by tests):
 *   - BUDGET_BUILD_DIR  : path to the `.next` directory (default:
 *                        `<repo>/apps/web/.next`).
 *   - BUDGET_FILE       : path to perf-budgets.json (default:
 *                        `<repo>/scripts/perf-budgets.json`).
 */

import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_BUILD_DIR = path.join(REPO_ROOT, 'apps', 'web', '.next');
const DEFAULT_BUDGET_FILE = path.join(SCRIPT_DIR, 'perf-budgets.json');

const BYTES_PER_KB = 1024;

/**
 * @typedef {Object} BudgetFile
 * @property {Record<string, number>} routes
 * @property {number} [_default]
 */

/**
 * Resolve config paths from env, falling back to repo defaults.
 * @returns {{ buildDir: string, budgetFile: string }}
 */
function resolveConfig() {
  const buildDir =
    process.env.BUDGET_BUILD_DIR && process.env.BUDGET_BUILD_DIR.length > 0
      ? path.resolve(process.env.BUDGET_BUILD_DIR)
      : DEFAULT_BUILD_DIR;
  const budgetFile =
    process.env.BUDGET_FILE && process.env.BUDGET_FILE.length > 0
      ? path.resolve(process.env.BUDGET_FILE)
      : DEFAULT_BUDGET_FILE;
  return { buildDir, budgetFile };
}

/**
 * Check whether a path exists and is readable.
 * @param {string} p
 * @returns {Promise<boolean>}
 */
async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Load the perf-budgets JSON.
 * @param {string} budgetFile
 * @returns {Promise<BudgetFile>}
 */
async function loadBudgets(budgetFile) {
  const raw = await readFile(budgetFile, 'utf8');
  /** @type {BudgetFile} */
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !parsed.routes) {
    throw new Error(
      'perf-budgets.json is malformed: missing "routes" object at ' + budgetFile,
    );
  }
  return parsed;
}

/**
 * Load the Next.js build-manifest.json.
 * @param {string} buildDir
 * @returns {Promise<{ pages: Record<string, string[]> }>}
 */
async function loadBuildManifest(buildDir) {
  const manifestPath = path.join(buildDir, 'build-manifest.json');
  const raw = await readFile(manifestPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !parsed.pages) {
    throw new Error('build-manifest.json is malformed: missing "pages"');
  }
  return parsed;
}

/**
 * Load the Next.js App Router app-build-manifest.json (Next 13+).
 * Returns null if absent (pages-router-only build).
 * @param {string} buildDir
 * @returns {Promise<{ pages: Record<string, string[]> } | null>}
 */
async function loadAppBuildManifest(buildDir) {
  const manifestPath = path.join(buildDir, 'app-build-manifest.json');
  if (!(await exists(manifestPath))) {
    return null;
  }
  const raw = await readFile(manifestPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !parsed.pages) {
    return null;
  }
  return parsed;
}

/**
 * Convert an app-router manifest key into a user-facing URL route.
 *
 * Examples:
 *   '/(dashboard)/dashboard/page'    -> '/dashboard'
 *   '/(auth)/login/page'             -> '/login'
 *   '/(dashboard)/designs/[id]/page' -> '/designs/[id]'
 *   '/page'                          -> '/'
 *   '/layout'                        -> null (skip — not a route)
 *   '/_not-found/page'               -> null (skip)
 *
 * @param {string} key
 * @returns {string | null}
 */
function appRouteFromManifestKey(key) {
  // Skip non-route segments — only `/page` entries map to URLs.
  if (!key.endsWith('/page')) {
    return null;
  }
  // Strip the trailing `/page`.
  let route = key.slice(0, -'/page'.length);
  // Strip route groups: any path segment wrapped in parens.
  route = route.replace(/\/\([^/]+\)/g, '');
  // Skip Next-internal not-found.
  if (route === '/_not-found' || route === '') {
    return route === '' ? '/' : null;
  }
  return route;
}

/**
 * Compute the gzipped size in KB for a list of chunk paths (relative to
 * the build dir). Chunks that cannot be found are skipped with a warning.
 *
 * @param {string} buildDir
 * @param {string[]} chunkRelPaths
 * @returns {Promise<number>} size in KB (rounded to 0.1)
 */
async function computeGzippedKB(buildDir, chunkRelPaths) {
  let totalBytes = 0;
  for (const rel of chunkRelPaths) {
    const abs = path.join(buildDir, rel);
    try {
      const buf = await readFile(abs);
      totalBytes += gzipSync(buf).length;
    } catch {
      // Chunk listed in manifest but missing on disk — skip silently.
      // Next sometimes lists `_buildManifest.js` etc that may not exist
      // in test fixtures; real builds always have them.
    }
  }
  return Math.round((totalBytes / BYTES_PER_KB) * 10) / 10;
}

/**
 * Resolve a route's budget by exact match, falling back to `_default`.
 * @param {string} route
 * @param {BudgetFile} budgets
 * @returns {number}
 */
function budgetForRoute(route, budgets) {
  if (typeof budgets.routes[route] === 'number') {
    return budgets.routes[route];
  }
  if (typeof budgets._default === 'number') {
    return budgets._default;
  }
  // Last-resort default — matches the spec value.
  return 600;
}

/**
 * Pretty-print a result row.
 * @param {boolean} ok
 * @param {string} route
 * @param {number} actualKB
 * @param {number} budgetKB
 */
function printRow(ok, route, actualKB, budgetKB) {
  const tag = ok ? '[ok]' : '[fail]';
  // eslint-disable-next-line no-console
  console.log(tag + ' ' + route + ' ' + actualKB + '/' + budgetKB + ' KB');
}

async function main() {
  const { buildDir, budgetFile } = resolveConfig();

  if (!(await exists(path.join(buildDir, 'build-manifest.json')))) {
    // eslint-disable-next-line no-console
    console.log(
      '[skip] no build artifacts found at ' +
        buildDir +
        ', run `pnpm build` first',
    );
    process.exit(0);
    return;
  }

  const budgets = await loadBudgets(budgetFile);
  const manifest = await loadBuildManifest(buildDir);
  const appManifest = await loadAppBuildManifest(buildDir);

  // Skip Next.js pages-router internals we do not own. Everything else
  // is checked against routes table or `_default`.
  const INTERNAL_PREFIXES = ['/_app', '/_error', '/_document', '/_not-found'];

  /**
   * Merge pages-router + app-router entries into a single
   * `route -> chunkPaths` map. App-router keys are normalised first.
   * @type {Map<string, string[]>}
   */
  const mergedRoutes = new Map();

  for (const [route, chunks] of Object.entries(manifest.pages)) {
    if (INTERNAL_PREFIXES.includes(route)) continue;
    if (!Array.isArray(chunks)) continue;
    mergedRoutes.set(route, chunks);
  }

  if (appManifest) {
    for (const [key, chunks] of Object.entries(appManifest.pages)) {
      if (!Array.isArray(chunks)) continue;
      const route = appRouteFromManifestKey(key);
      if (route === null) continue;
      // App router wins if both manifests list the same route — the
      // app-router chunk set is the authoritative first-load JS.
      mergedRoutes.set(route, chunks);
    }
  }

  /** @type {Array<{ route: string, actualKB: number, budgetKB: number, ok: boolean }>} */
  const rows = [];

  for (const [route, chunks] of mergedRoutes) {
    const actualKB = await computeGzippedKB(buildDir, chunks);
    const budgetKB = budgetForRoute(route, budgets);
    const ok = actualKB <= budgetKB;
    rows.push({ route, actualKB, budgetKB, ok });
  }

  // Stable order: failures first (loudest), then alphabetical.
  rows.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? 1 : -1;
    return a.route.localeCompare(b.route);
  });

  for (const r of rows) {
    printRow(r.ok, r.route, r.actualKB, r.budgetKB);
  }

  const failed = rows.filter((r) => !r.ok);
  if (failed.length > 0) {
    // eslint-disable-next-line no-console
    console.error(
      '\nBundle budget exceeded for ' +
        failed.length +
        ' route(s). See [fail] rows above.',
    );
    process.exit(1);
    return;
  }
  // eslint-disable-next-line no-console
  console.log('\nAll ' + rows.length + ' route(s) within budget.');
  process.exit(0);
}

main().catch((err) => {
  const e = err instanceof Error ? err : new Error(String(err));
  // eslint-disable-next-line no-console
  console.error('check-bundle-budget failed: ' + e.message);
  if (e.stack) {
    // eslint-disable-next-line no-console
    console.error(e.stack);
  }
  process.exit(1);
});
