/**
 * Tests for `scripts/check-bundle-budget.mjs`.
 *
 * Run with:
 *   node --test scripts/__tests__/check-bundle-budget.spec.mjs
 *
 * The script accepts two env-var overrides used here as DI seams:
 *   - BUDGET_BUILD_DIR : path to a fake `.next` directory
 *   - BUDGET_FILE      : path to a fake perf-budgets.json
 *
 * Each test materialises a small fixture under `os.tmpdir()`, runs the
 * script via `spawnSync`, and asserts on exit code + stdout content.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(SPEC_DIR, '..', 'check-bundle-budget.mjs');

/**
 * Make a Buffer of approximately `targetGzipKB` KB after gzip. We use
 * `crypto.randomBytes` because cryptographically random bytes are very
 * near-incompressible — `gzipSync(buf).length ≈ buf.length` — which is
 * the property we rely on. The buffer is oversized slightly to absorb
 * gzip framing overhead.
 *
 * @param {number} targetGzipKB
 * @returns {Buffer}
 */
function makeIncompressibleBuffer(targetGzipKB) {
  const bytes = Math.ceil(targetGzipKB * 1024 * 1.05);
  return randomBytes(bytes);
}

/**
 * Materialise a fake `.next` build dir + a `perf-budgets.json`.
 *
 * @param {Object} opts
 * @param {Record<string, string[]>} opts.pages       build-manifest pages
 * @param {Record<string, Buffer>} opts.chunkContents chunk relative path -> bytes
 * @param {{ routes: Record<string, number>, _default?: number }} opts.budgets
 * @returns {Promise<{ buildDir: string, budgetFile: string, cleanup: () => Promise<void> }>}
 */
async function makeFixture(opts) {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-budget-'));
  const buildDir = path.join(root, '.next');
  await mkdir(buildDir, { recursive: true });
  await writeFile(
    path.join(buildDir, 'build-manifest.json'),
    JSON.stringify({ pages: opts.pages }, null, 2),
    'utf8',
  );
  for (const [rel, buf] of Object.entries(opts.chunkContents)) {
    const abs = path.join(buildDir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, buf);
  }
  const budgetFile = path.join(root, 'perf-budgets.json');
  await writeFile(budgetFile, JSON.stringify(opts.budgets, null, 2), 'utf8');
  return {
    buildDir,
    budgetFile,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/**
 * Run the script with env overrides.
 * @param {string} buildDir
 * @param {string} budgetFile
 */
function runScript(buildDir, budgetFile) {
  return spawnSync(process.execPath, [SCRIPT], {
    env: {
      ...process.env,
      BUDGET_BUILD_DIR: buildDir,
      BUDGET_FILE: budgetFile,
    },
    encoding: 'utf8',
  });
}

test('under-budget passes with exit 0 and prints [ok]', async () => {
  // ~5 KB chunk, budget 100 KB — easily under.
  const small = makeIncompressibleBuffer(5);
  // Sanity: the gzipped size is what the script measures.
  assert.ok(
    gzipSync(small).length < 100 * 1024,
    'fixture chunk gzip size should be well under 100 KB',
  );
  const fixture = await makeFixture({
    pages: {
      '/': ['static/chunks/pages/index.js'],
      '/login': ['static/chunks/pages/login.js'],
    },
    chunkContents: {
      'static/chunks/pages/index.js': small,
      'static/chunks/pages/login.js': small,
    },
    budgets: { routes: { '/': 100, '/login': 100 }, _default: 600 },
  });

  try {
    const result = runScript(fixture.buildDir, fixture.budgetFile);
    assert.equal(
      result.status,
      0,
      'expected exit 0, got ' +
        String(result.status) +
        '\nstdout: ' +
        result.stdout +
        '\nstderr: ' +
        result.stderr,
    );
    assert.match(result.stdout, /\[ok\] \//);
    assert.match(result.stdout, /\[ok\] \/login/);
    assert.doesNotMatch(result.stdout, /\[fail\]/);
    assert.match(result.stdout, /within budget/);
  } finally {
    await fixture.cleanup();
  }
});

test('over-budget fails with exit 1 and names the route', async () => {
  // ~50 KB chunk, budget 5 KB — clearly over.
  const oversized = makeIncompressibleBuffer(50);
  const small = makeIncompressibleBuffer(2);
  const fixture = await makeFixture({
    pages: {
      '/': ['static/chunks/pages/index.js'],
      '/dashboard/designs/[id]/edit': [
        'static/chunks/pages/dashboard/designs/edit.js',
      ],
    },
    chunkContents: {
      'static/chunks/pages/index.js': small,
      'static/chunks/pages/dashboard/designs/edit.js': oversized,
    },
    budgets: {
      routes: {
        '/': 100,
        '/dashboard/designs/[id]/edit': 5,
      },
      _default: 600,
    },
  });

  try {
    const result = runScript(fixture.buildDir, fixture.budgetFile);
    assert.equal(
      result.status,
      1,
      'expected exit 1, got ' +
        String(result.status) +
        '\nstdout: ' +
        result.stdout +
        '\nstderr: ' +
        result.stderr,
    );
    assert.match(result.stdout, /\[fail\] \/dashboard\/designs\/\[id\]\/edit/);
    assert.match(result.stdout, /\[ok\] \//);
    assert.match(
      result.stderr,
      /Bundle budget exceeded for 1 route/,
      'stderr should call out the regression count',
    );
  } finally {
    await fixture.cleanup();
  }
});
