#!/usr/bin/env node
/**
 * check-rebrand-leftovers.mjs
 *
 * Fails when the retired pre-rebrand brand name appears in a NEW
 * user-facing or tooling-critical location.
 *
 * The repo was renamed `signagecraft` -> `vewport`. CLAUDE.md ("Rebrand ->
 * Vewport") makes the standing rule explicit: never reintroduce the old name
 * in sources. Two leftovers cost real debugging time before this gate existed:
 *
 *   1. Dev-stack credentials that appeared not to work, because a stale
 *      pre-rebrand `demo@signagecraft.local` row sits alongside the current
 *      `demo@vewport.local` one in the local dev database.
 *   2. Dangling `node_modules` symlinks pointing at the OLD absolute repo path
 *      `/z/claude/projects/signagecraft/...`, which made `tsc` and `turbo`
 *      unrunnable — typecheck was silently impossible for ~6 weeks.
 *
 * Behaviour:
 *   - Walks the repo, skipping generated/vendored trees (SKIP_DIRS) and
 *     binary assets (SKIP_EXTENSIONS).
 *   - Flags every case-insensitive `signagecraft` hit.
 *   - Hits in ALLOWLIST files are tolerated and reported as `[allow]`.
 *   - Any other hit is a failure -> exit 1.
 *
 * The ALLOWLIST is deliberately explicit (one entry per file, each with a
 * category and a written reason) so a human can audit exactly what is
 * tolerated and why. It is NOT a pattern list — adding a new tolerated file
 * has to be a conscious, reviewed edit.
 *
 * Categories (matching the rebrand-sweep triage):
 *   INFRASTRUCTURE — real deployed resource names (DB, bucket, compose
 *                    project). Renaming these is destructive and expensive;
 *                    they are correct as written.
 *   HISTORICAL     — changelogs, ADRs, plans, dated reviews, and code comments
 *                    that record what happened. Rewriting these falsifies the
 *                    record and must never be done.
 *   QA-INTENT      — QA checklists where the old brand name is the string
 *                    being searched FOR. Removing it breaks the check.
 *   TEST-FIXTURE   — assertions that legacy/bucket-prefixed URLs are handled.
 *                    The literal IS the fixture.
 *
 * Environment overrides (used by tests / ad-hoc scans):
 *   - REBRAND_SCAN_ROOT : absolute path to scan instead of the repo root.
 *
 * Usage:  node scripts/check-rebrand-leftovers.mjs
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

/** The retired brand name, matched case-insensitively. */
const NEEDLE = 'signagecraft';

/**
 * Directory names skipped anywhere in the tree. These are vendored,
 * generated, or session-scratch trees — a hit inside them says nothing about
 * the source of truth, and `.claude/worktrees` in particular holds whole
 * pre-rebrand copies of the repo that would swamp the signal.
 */
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.pnpm-store', // pnpm content-addressable cache — vendored package payloads
  '.tmp-read', // scratch
  'dist',
  'build',
  '.next',
  '.turbo',
  'coverage',
  '.artifacts',
  '.playwright-mcp',
  'graphify-out',
  'worktrees', // .claude/worktrees — stale pre-rebrand repo copies
  '.cprofile', // design/brand/.cprofile — throwaway Chrome profile, embeds the old absolute repo path
  '__pycache__',
  '.venv',
  'venv',
]);

/** Binary / generated file extensions that are never worth scanning. */
const SKIP_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.icns', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp4', '.webm', '.mov', '.mp3', '.wav', '.ogg',
  '.zip', '.gz', '.tgz', '.tar', '.7z', '.bz2', '.xz',
  '.pdf', '.exe', '.dll', '.so', '.dylib', '.node', '.wasm',
  '.db', '.sqlite', '.sqlite3', '.pyc', '.class', '.jar',
  '.map', // generated source maps
]);

/** Exact repo-relative files skipped wholesale (generated lockfiles etc). */
const SKIP_FILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  // This gate itself necessarily contains the needle.
  path.join('scripts', 'check-rebrand-leftovers.mjs'),
]);

/** Files larger than this are skipped (nothing brand-relevant is this big). */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Tolerated occurrences. Keyed by repo-relative path (POSIX separators).
 *
 * @typedef {Object} AllowEntry
 * @property {'INFRASTRUCTURE'|'HISTORICAL'|'QA-INTENT'|'TEST-FIXTURE'} category
 * @property {string} reason  Why this hit is correct / must not be rewritten.
 *
 * @type {Record<string, AllowEntry>}
 */
const ALLOWLIST = {
  // ---------------------------------------------------------------
  // INFRASTRUCTURE — deployed resource names. These are NOT typos.
  // ---------------------------------------------------------------
  '.env': {
    category: 'INFRASTRUCTURE',
    reason:
      'Local dev env (gitignored, per-machine). DB_NAME / DB_USER / ' +
      'STORAGE_BUCKET / COMPOSE_PROJECT_NAME still pin the pre-rebrand ' +
      'Postgres database, MinIO bucket, and compose project. Renaming any of ' +
      'them orphans the running containers + named volumes and destroys the ' +
      'local dev dataset. The committed defaults (.env.example, ' +
      'docker-compose*.yml) are already "vewport".',
  },
  'docker/nginx/conf.d/media-gateway.conf.template': {
    category: 'INFRASTRUCTURE',
    reason:
      'The PRODUCTION MinIO bucket is literally named "signagecraft" ' +
      '(verified live — see plans/private-media-gateway.md). Both the ' +
      '`proxy_pass http://minio:9000/signagecraft/$mkey` line and the ' +
      '`location ^~ /signagecraft/` presign route must match the real bucket ' +
      'name exactly. Changing either 404s/403s ALL production media delivery.',
  },
  'docker-compose.ct100.yml': {
    category: 'INFRASTRUCTURE',
    reason:
      'Comment describing the live `/signagecraft/` presign route served by ' +
      'the media-gateway above. Accurate description of deployed behaviour.',
  },

  // ---------------------------------------------------------------
  // HISTORICAL — the record of what happened. Rewriting = falsifying.
  // ---------------------------------------------------------------
  'docs/deploy/DECOMMISSION-2026-09-05.md': {
    category: 'HISTORICAL',
    reason:
      'Owner-directed temporary shutdown record. The deployment directory, ' +
      'Compose project and preserved volume names identify the actual ' +
      'resources to restart; replacing them with the current product name ' +
      'would make the recovery instructions target different resources.',
  },
  'plans/private-media-gateway.md': {
    category: 'HISTORICAL',
    reason:
      'Shipped plan for the media gateway. Records the live bucket name and ' +
      'the first-cutover incident (a cutover WITHOUT the /signagecraft/ ' +
      'proxy broke every browser->bucket presigned op and was rolled back). ' +
      'That warning only works if the real path stays written down.',
  },
  'docs/archive/INSPECTION-2026-06-02.md': {
    category: 'HISTORICAL',
    reason:
      'Archived dated inspection ledger — logs the stale SC_/SignageCraft ' +
      'env-prefix tech debt as found on 2026-06-02.',
  },
  'docs/REVIEW/APP_REVIEW_2026-06-20.md': {
    category: 'HISTORICAL',
    reason:
      'Dated review. The finding is literally "zero signagecraft in ' +
      'marketing/odoo source" — a positive result that has to name the term.',
  },
  'docs/EXTERNAL_PREREQS.md': {
    category: 'HISTORICAL',
    reason:
      'Documents the storage bucket path history ("historically ' +
      'signagecraft, now vewport by default") as the reason the Cloudflare ' +
      'cache rule must NOT be widened past /m/. Losing the history loses the ' +
      'warning.',
  },
  'apps/player/vitest.config.ts': {
    category: 'HISTORICAL',
    reason:
      'Comment explaining WHY each @vewport/* package is hard-pointed at an ' +
      'on-disk path: the @signagecraft->@vewport scope rename left the ' +
      "app-level node_modules symlinks unreliable for vite's resolver. This " +
      'is the root-cause note for the dangling-symlink class of bug.',
  },
  'apps/api/src/modules/media/media-keys.ts': {
    category: 'HISTORICAL',
    reason:
      'Doc comment on normalizeThumbnailKey(). Uses a bucket-prefixed key ' +
      '("signagecraft/thumbnails/...") as the worked example of the ' +
      'double-bucket 404 it exists to prevent — and that is still the real ' +
      'prod bucket name.',
  },

  // ---------------------------------------------------------------
  // QA-INTENT — the old name is the string being searched FOR.
  // ---------------------------------------------------------------
  'docs/QA_TESTER_PLAN.md': {
    category: 'QA-INTENT',
    reason:
      'Instructs the tester to flag the old brand name if they see it. ' +
      'Removing the term removes the test.',
  },
  'docs/qa/QA_TEST_PLAN.md': {
    category: 'QA-INTENT',
    reason: 'Same — "Zero SignageCraft anywhere" is the acceptance criterion.',
  },
  'docs/qa/cases/marketing-ops.md': {
    category: 'QA-INTENT',
    reason:
      'MARKETING-OPS-110 test case: grep rendered HTML for the old brand ' +
      'name. The literal is the test input.',
  },

  // ---------------------------------------------------------------
  // TEST-FIXTURE — the literal IS the fixture.
  // ---------------------------------------------------------------
  'apps/web/src/lib/__tests__/thumbnail-url.test.ts': {
    category: 'TEST-FIXTURE',
    reason:
      'Asserts a legacy bucket-prefixed thumbnail URL is rewritten correctly.',
  },
  'apps/api/src/modules/media/__tests__/media-url-signer.spec.ts': {
    category: 'TEST-FIXTURE',
    reason:
      'Regression test for the double-bucket bug — asserts the signed URL ' +
      'never contains "signagecraft/signagecraft" or "/signagecraft/thumbnails".',
  },
  'apps/api/src/modules/admin/__tests__/admin-content.service.spec.ts': {
    category: 'TEST-FIXTURE',
    reason: 'Stubs STORAGE_BUCKET with the real prod bucket name.',
  },
};

/**
 * Convert an absolute path to a repo-relative POSIX path.
 * @param {string} root
 * @param {string} abs
 * @returns {string}
 */
function relPosix(root, abs) {
  return path.relative(root, abs).split(path.sep).join('/');
}

/**
 * Recursively collect scannable files under a root.
 * @param {string} root
 * @returns {Promise<string[]>}
 */
async function collectFiles(root) {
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
        if (SKIP_DIRS.has(entry.name)) continue;
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (SKIP_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      const rel = relPosix(root, full);
      if (SKIP_FILES.has(entry.name)) continue;
      if (SKIP_FILES.has(rel.split('/').join(path.sep))) continue;
      out.push(full);
    }
  }
  return out;
}

/**
 * Find every line in `text` containing the needle (case-insensitive).
 * @param {string} text
 * @returns {{ line: number, text: string }[]}
 */
function findHits(text) {
  /** @type {{ line: number, text: string }[]} */
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = /** @type {string} */ (lines[i]);
    if (line.toLowerCase().includes(NEEDLE)) {
      hits.push({ line: i + 1, text: line.trim().slice(0, 160) });
    }
  }
  return hits;
}

async function main() {
  const root = process.env.REBRAND_SCAN_ROOT
    ? path.resolve(process.env.REBRAND_SCAN_ROOT)
    : REPO_ROOT;

  const files = await collectFiles(root);

  /** @type {{ file: string, line: number, text: string }[]} */
  const violations = [];
  /** @type {Map<string, number>} */
  const allowed = new Map();

  for (const file of files) {
    let info;
    try {
      info = await stat(file);
    } catch {
      continue;
    }
    if (info.size > MAX_FILE_BYTES) continue;

    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      continue; // unreadable / not valid utf8 — not a source file we care about
    }
    if (!text.toLowerCase().includes(NEEDLE)) continue;

    const rel = relPosix(root, file);
    const hits = findHits(text);
    if (ALLOWLIST[rel]) {
      allowed.set(rel, hits.length);
      continue;
    }
    for (const hit of hits) {
      violations.push({ file: rel, line: hit.line, text: hit.text });
    }
  }

  // eslint-disable-next-line no-console
  console.log(
    'Scanned ' + files.length + ' file(s) under ' + root + ' for "' + NEEDLE + '".',
  );

  if (allowed.size > 0) {
    // eslint-disable-next-line no-console
    console.log('\nTolerated (allowlisted):');
    for (const [rel, count] of [...allowed.entries()].sort()) {
      const entry = /** @type {AllowEntry} */ (ALLOWLIST[rel]);
      // eslint-disable-next-line no-console
      console.log(
        '  [allow] ' + rel + ' (' + count + ' hit(s)) — ' + entry.category,
      );
    }
  }

  // A stale allowlist entry is informational, not fatal: `.env` is
  // per-machine, so a dev who already cleaned theirs must not fail the gate.
  const unused = Object.keys(ALLOWLIST)
    .filter((rel) => !allowed.has(rel))
    .sort();
  if (unused.length > 0) {
    // eslint-disable-next-line no-console
    console.log('\nAllowlist entries with no current hits (safe to prune):');
    for (const rel of unused) {
      // eslint-disable-next-line no-console
      console.log('  [stale] ' + rel);
    }
  }

  if (violations.length > 0) {
    // eslint-disable-next-line no-console
    console.error(
      '\nFAIL: ' +
        violations.length +
        ' un-allowlisted "' +
        NEEDLE +
        '" reference(s) found:',
    );
    for (const v of violations) {
      // eslint-disable-next-line no-console
      console.error('  ' + v.file + ':' + v.line + ': ' + v.text);
    }
    // eslint-disable-next-line no-console
    console.error(
      '\nThe repo was renamed signagecraft -> vewport. Use "vewport".\n' +
        'If a reference is genuinely correct (a deployed resource name, or a\n' +
        'historical record that must not be rewritten), add the file to\n' +
        'ALLOWLIST in scripts/check-rebrand-leftovers.mjs with a category and\n' +
        'a written reason.',
    );
    process.exit(1);
    return;
  }

  // eslint-disable-next-line no-console
  console.log('\n[ok] No un-allowlisted "' + NEEDLE + '" references.');
  process.exit(0);
}

main().catch((err) => {
  const e = err instanceof Error ? err : new Error(String(err));
  // eslint-disable-next-line no-console
  console.error('check-rebrand-leftovers failed: ' + e.message);
  if (e.stack) {
    // eslint-disable-next-line no-console
    console.error(e.stack);
  }
  process.exit(1);
});
