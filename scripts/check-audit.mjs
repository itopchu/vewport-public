#!/usr/bin/env node
/**
 * check-audit.mjs
 *
 * Supply-chain gate for CI. Runs `pnpm audit --json`, then fails ONLY on
 * high/critical advisories that are not in the accepted baseline allowlist
 * (`scripts/security/audit-baseline.json`).
 *
 * Why a baseline rather than a raw `pnpm audit --audit-level high`?
 *   The monorepo carries a set of high/critical advisories that are either
 *   dev/build-time-only transitives (tar, rollup, vitest, glob, ...) or pinned
 *   behind a framework upgrade (next), each reviewed and deliberately deferred
 *   in audit-baseline.json. A raw blocking audit would paint CI permanently red
 *   for reasons unrelated to a given PR and train the team to ignore it.
 *
 *   This gate is still real: it fails on ANY high/critical advisory not in the
 *   baseline — i.e. anything a PR newly introduces, including a regression of
 *   the Multer/DOMPurify fixes (which are NOT baselined; root pnpm.overrides
 *   pin their patched versions). Axios was unused and removed, including its
 *   override; adding it again requires review of its new dependency graph.
 *
 * Behaviour:
 *   - Prints every high/critical advisory found, tagged [baselined] or [NEW].
 *   - Lists stale baseline entries (allowlisted but no longer present) so the
 *     list can be pruned, but does NOT fail on them.
 *   - Exits 1 if any [NEW] high/critical advisory exists; 0 otherwise.
 *
 * Environment overrides (used by tooling/tests):
 *   - AUDIT_JSON_FILE   : read audit JSON from this file instead of running
 *                         `pnpm audit` (useful in tests / offline runs).
 *   - AUDIT_BASELINE    : path to the baseline JSON (default: repo baseline).
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_BASELINE = path.join(
  SCRIPT_DIR,
  'security',
  'audit-baseline.json',
);

const BLOCKING_SEVERITIES = new Set(['high', 'critical']);

/**
 * @typedef {Object} Advisory
 * @property {string} id        github advisory id (or numeric id as string)
 * @property {string} severity  'low' | 'moderate' | 'high' | 'critical'
 * @property {string} module    affected package name
 * @property {string} title     advisory title
 */

/**
 * Load the accepted-baseline allowlist of advisory ids.
 * @param {string} baselineFile
 * @returns {Promise<Set<string>>}
 */
async function loadBaseline(baselineFile) {
  const raw = await readFile(baselineFile, 'utf8');
  /** @type {{ advisories?: Record<string, string> }} */
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !parsed.advisories) {
    throw new Error(
      'audit-baseline.json is malformed: missing "advisories" object at ' +
        baselineFile,
    );
  }
  return new Set(Object.keys(parsed.advisories));
}

/**
 * Obtain the raw `pnpm audit --json` output, either from a file (test/offline)
 * or by spawning pnpm. pnpm exits non-zero when advisories exist, which is
 * expected here — we parse stdout regardless of exit code.
 * @returns {Promise<string>}
 */
async function getAuditJson() {
  const fromFile = process.env.AUDIT_JSON_FILE;
  if (fromFile && fromFile.length > 0) {
    return readFile(path.resolve(fromFile), 'utf8');
  }
  const result = spawnSync('pnpm', ['audit', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  if (result.error) {
    throw new Error('Failed to run `pnpm audit`: ' + result.error.message);
  }
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  if (stdout.trim().length === 0) {
    throw new Error(
      '`pnpm audit --json` produced no output (stderr: ' +
        (result.stderr || '').slice(0, 500) +
        ')',
    );
  }
  return stdout;
}

/**
 * Parse `pnpm audit --json` output into a flat advisory list. pnpm emits one
 * JSON object containing an `advisories` map keyed by id.
 * @param {string} raw
 * @returns {Advisory[]}
 */
function parseAdvisories(raw) {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    throw new Error('Could not parse `pnpm audit --json` output: ' + e.message);
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('advisories' in parsed)
  ) {
    // No advisories key — pnpm prints `{}` or a metadata-only object when clean.
    return [];
  }
  const advisoriesRecord = /** @type {Record<string, unknown>} */ (
    /** @type {{ advisories: Record<string, unknown> }} */ (parsed).advisories
  );
  /** @type {Advisory[]} */
  const out = [];
  for (const key of Object.keys(advisoriesRecord)) {
    const entry = advisoriesRecord[key];
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const a = /** @type {Record<string, unknown>} */ (entry);
    const severity = typeof a.severity === 'string' ? a.severity : 'unknown';
    const id =
      typeof a.github_advisory_id === 'string' && a.github_advisory_id.length > 0
        ? a.github_advisory_id
        : String(a.id ?? key);
    const moduleName =
      typeof a.module_name === 'string' ? a.module_name : 'unknown';
    const title = typeof a.title === 'string' ? a.title : '';
    out.push({ id, severity, module: moduleName, title });
  }
  return out;
}

async function main() {
  const baselineFile =
    process.env.AUDIT_BASELINE && process.env.AUDIT_BASELINE.length > 0
      ? path.resolve(process.env.AUDIT_BASELINE)
      : DEFAULT_BASELINE;

  const baseline = await loadBaseline(baselineFile);
  const raw = await getAuditJson();
  const advisories = parseAdvisories(raw);

  const blocking = advisories.filter((a) => BLOCKING_SEVERITIES.has(a.severity));

  /** @type {Advisory[]} */
  const offenders = [];
  const seenIds = new Set();

  for (const a of blocking) {
    seenIds.add(a.id);
    const tag = baseline.has(a.id) ? '[baselined]' : '[NEW]';
    // eslint-disable-next-line no-console
    console.log(
      tag +
        ' ' +
        a.severity +
        ' ' +
        a.module +
        ' (' +
        a.id +
        ')' +
        (a.title ? ' — ' + a.title : ''),
    );
    if (!baseline.has(a.id)) {
      offenders.push(a);
    }
  }

  // Surface stale baseline entries so the allowlist can be pruned over time.
  const stale = [...baseline].filter((id) => !seenIds.has(id));
  if (stale.length > 0) {
    // eslint-disable-next-line no-console
    console.log(
      '\n' +
        stale.length +
        ' baseline advisory id(s) no longer present (safe to remove from ' +
        'audit-baseline.json): ' +
        stale.join(', '),
    );
  }

  if (offenders.length > 0) {
    // eslint-disable-next-line no-console
    console.error(
      '\nSecurity audit FAILED: ' +
        offenders.length +
        ' new high/critical advisory(ies) not in the accepted baseline. ' +
        'Fix the dependency (preferred) or, after review, add the advisory id ' +
        'to scripts/security/audit-baseline.json with a reason.',
    );
    process.exit(1);
    return;
  }

  // eslint-disable-next-line no-console
  console.log(
    '\nSecurity audit OK: ' +
      blocking.length +
      ' high/critical advisory(ies), all in the accepted baseline.',
  );
  process.exit(0);
}

main().catch((err) => {
  const e = err instanceof Error ? err : new Error(String(err));
  // eslint-disable-next-line no-console
  console.error('check-audit failed: ' + e.message);
  if (e.stack) {
    // eslint-disable-next-line no-console
    console.error(e.stack);
  }
  process.exit(1);
});
