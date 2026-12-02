#!/usr/bin/env node
/**
 * check-sourcemaps.mjs
 *
 * Asserts that every emitted JS bundle has a sibling `.js.map` file.
 * Without source maps, Sentry shows minified stack traces — that's
 * the precondition for `pnpm build:sourcemaps` to actually be useful
 * (Decision #108).
 *
 * Targets (skipped cleanly if missing):
 *   - apps/web/.next/static/chunks/**\/*.js   (page + framework chunks)
 *   - apps/api/dist/**\/*.js                  (compiled NestJS bundle)
 *   - apps/player/dist/**\/*.js               (compiled Vite bundle)
 *
 * Behaviour:
 *   - Walks each target dir; for each `.js` file, checks for a sibling
 *     `<name>.js.map`.
 *   - Prints a count + lists missing maps.
 *   - Exits 1 if any maps are missing; 0 otherwise.
 *   - If a target dir is absent, prints `[skip]` and continues — only
 *     a real "directory present, maps missing" case is fatal.
 *
 * Environment overrides (used by tests):
 *   - SOURCEMAP_TARGETS : comma-separated list of `path[:label]` entries
 *                        overriding the default targets.
 */

import { readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

/**
 * @typedef {Object} Target
 * @property {string} label  Human-readable name for output
 * @property {string} dir    Absolute directory to walk
 */

/**
 * Build the default target list relative to repo root.
 * @returns {Target[]}
 */
function defaultTargets() {
  return [
    {
      label: 'web',
      dir: path.join(REPO_ROOT, 'apps', 'web', '.next', 'static', 'chunks'),
    },
    { label: 'api', dir: path.join(REPO_ROOT, 'apps', 'api', 'dist') },
    { label: 'player', dir: path.join(REPO_ROOT, 'apps', 'player', 'dist') },
  ];
}

/**
 * Parse SOURCEMAP_TARGETS env var.
 * Format: `path1:label1,path2:label2` (label optional — defaults to basename).
 * @returns {Target[] | null}
 */
function targetsFromEnv() {
  const raw = process.env.SOURCEMAP_TARGETS;
  if (!raw || raw.length === 0) {
    return null;
  }
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const idx = entry.lastIndexOf(':');
      // Treat colons that look like Windows drive letters (e.g. "C:\\")
      // as part of the path, not a label separator.
      if (idx <= 1) {
        return { label: path.basename(entry), dir: path.resolve(entry) };
      }
      const dir = entry.slice(0, idx);
      const label = entry.slice(idx + 1);
      return { label, dir: path.resolve(dir) };
    });
}

/**
 * Check whether a directory exists.
 * @param {string} p
 * @returns {Promise<boolean>}
 */
async function dirExists(p) {
  try {
    const s = await stat(p);
    return s.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Check whether a file exists.
 * @param {string} p
 * @returns {Promise<boolean>}
 */
async function fileExists(p) {
  try {
    const s = await stat(p);
    return s.isFile();
  } catch {
    return false;
  }
}

/**
 * Recursively collect all `.js` files under a directory. Skips `.js.map`,
 * `.d.ts`, and any file in a `node_modules` subtree.
 * @param {string} root
 * @returns {Promise<string[]>}
 */
async function collectJsFiles(root) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const stack = [root];
  while (stack.length > 0) {
    const dir = /** @type {string} */ (stack.pop());
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith('.js')) continue;
      if (entry.name.endsWith('.js.map')) continue;
      out.push(full);
    }
  }
  return out;
}

async function main() {
  const targets = targetsFromEnv() ?? defaultTargets();

  let totalChecked = 0;
  /** @type {string[]} */
  const missing = [];
  /** @type {string[]} */
  const skipped = [];

  for (const target of targets) {
    if (!(await dirExists(target.dir))) {
      skipped.push(target.label);
      // eslint-disable-next-line no-console
      console.log(
        '[skip] no build artifacts for "' +
          target.label +
          '" at ' +
          target.dir,
      );
      continue;
    }
    const jsFiles = await collectJsFiles(target.dir);
    for (const js of jsFiles) {
      totalChecked++;
      const mapPath = js + '.map';
      if (!(await fileExists(mapPath))) {
        missing.push(path.relative(REPO_ROOT, js));
      }
    }
    // eslint-disable-next-line no-console
    console.log(
      '[' +
        (jsFiles.length === 0 ? 'empty' : 'ok') +
        '] ' +
        target.label +
        ': ' +
        jsFiles.length +
        ' .js file(s) under ' +
        path.relative(REPO_ROOT, target.dir),
    );
  }

  // eslint-disable-next-line no-console
  console.log(
    '\nChecked ' +
      totalChecked +
      ' .js file(s); ' +
      missing.length +
      ' missing .js.map sibling(s); ' +
      skipped.length +
      ' target(s) skipped.',
  );

  if (missing.length > 0) {
    // eslint-disable-next-line no-console
    console.error('\nMissing source maps:');
    for (const m of missing) {
      // eslint-disable-next-line no-console
      console.error('  - ' + m);
    }
    process.exit(1);
    return;
  }
  process.exit(0);
}

main().catch((err) => {
  const e = err instanceof Error ? err : new Error(String(err));
  // eslint-disable-next-line no-console
  console.error('check-sourcemaps failed: ' + e.message);
  if (e.stack) {
    // eslint-disable-next-line no-console
    console.error(e.stack);
  }
  process.exit(1);
});
