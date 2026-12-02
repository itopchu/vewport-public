/**
 * Zero-dependency `.env` loader for HOST-run ops scripts.
 *
 * Why not `dotenv`? The ops scripts in scripts/ are invoked on the production
 * host directly from the repo root (`cd /srv/vewport && node scripts/x.mjs`),
 * NOT through a workspace package. `dotenv` is a transitive dep that only
 * resolves from inside apps/api (where ensure-bucket.mjs runs it) — importing it
 * from a root-run script throws ERR_MODULE_NOT_FOUND. This loader has no
 * dependencies, so the cron line works regardless of install layout.
 *
 * Semantics match `dotenv`'s defaults that we rely on:
 *   - a var ALREADY present in process.env is NEVER overridden (the shell/cron
 *     environment wins over the .env file);
 *   - missing files are silently skipped;
 *   - `KEY=value` lines, `#` comments and blank lines; surrounding single or
 *     double quotes on the value are stripped.
 *
 * It does NOT attempt full dotenv compatibility (no multiline values, no
 * variable expansion) — ops config is flat KEY=value, which is all we need.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Parse a single .env file's contents into [key, value] pairs. Pure — no IO,
 * exported for unit testing.
 *
 * @param {string} contents raw file text
 * @returns {Array<[string, string]>}
 */
export function parseEnv(contents) {
  /** @type {Array<[string, string]>} */
  const pairs = [];
  if (typeof contents !== 'string') return pairs;
  for (const raw of contents.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    pairs.push([key, value]);
  }
  return pairs;
}

/**
 * Load one .env file into process.env. Existing keys are preserved (never
 * overridden). Missing/unreadable files are a no-op.
 *
 * @param {string} path absolute path to a .env file
 * @returns {number} count of keys newly set
 */
export function loadEnvFile(path) {
  if (!existsSync(path)) return 0;
  let contents;
  try {
    contents = readFileSync(path, 'utf-8');
  } catch {
    return 0;
  }
  let set = 0;
  for (const [key, value] of parseEnv(contents)) {
    if (key in process.env) continue; // existing env wins
    process.env[key] = value;
    set += 1;
  }
  return set;
}

/**
 * Load the repo-root `.env` then the monorepo-root `.env` (two levels up), the
 * same two paths ensure-bucket.mjs reads. Call once at script start.
 *
 * @param {string} [cwd] base directory (default process.cwd())
 */
export function loadEnvFiles(cwd = process.cwd()) {
  loadEnvFile(resolve(cwd, '.env'));
  loadEnvFile(resolve(cwd, '..', '..', '.env'));
}
