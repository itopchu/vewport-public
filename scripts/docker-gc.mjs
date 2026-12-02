#!/usr/bin/env node
/**
 * Vewport Docker garbage collector — bounded build-cache + dangling-image GC.
 *
 * WHY THIS EXISTS
 * ---------------
 * On the ct100 production host the Docker BUILD CACHE grew to ~115 GB (~93 GB
 * reclaimable) because every coordinated api+web+player deploy produces a fresh
 * set of build layers and Docker never evicts old build cache on its own. That
 * data disk is SHARED by Postgres (the primary database) and MinIO (all media
 * objects). If the build cache fills it, Postgres can no longer write WAL or
 * extend tables and MinIO refuses uploads — i.e. a full-platform outage caused
 * purely by garbage. This script keeps the reclaimable footprint bounded on a
 * schedule so that can never happen silently.
 *
 * WHAT IT DOES (default, no flags)
 * --------------------------------
 *   1. Prints a "before" snapshot (`docker system df`).
 *   2. Reclaims BUILD CACHE with a keep-window:
 *        docker builder prune -f --keep-storage <N>GB
 *      keep-storage RETAINS the most recent <N> GB of cache so the next deploy
 *      is a warm (not cold) build. N defaults to 10, override with
 *      DOCKER_GC_KEEP_STORAGE_GB.
 *   3. Reclaims DANGLING images only:
 *        docker image prune -f
 *      Plain `image prune` removes ONLY untagged <none> layers. We deliberately
 *      never pass -a.
 *   4. Prints an "after" snapshot and a one-line reclaimed-bytes summary.
 *
 * COMMANDS THAT ARE DELIBERATELY *NEVER* RUN (safety rationale)
 * ------------------------------------------------------------
 *   - `docker volume prune`            → would delete the Postgres data volume,
 *                                        the MinIO object volume, and any other
 *                                        named volume not currently attached to a
 *                                        running container. DATA LOSS. Forbidden.
 *   - `docker image prune -a`          → removes EVERY image not used by a running
 *                                        container, including the previous tagged
 *                                        api/web/player images we keep for instant
 *                                        rollback. ROLLBACK LOSS. Forbidden.
 *   - `docker system prune --volumes`  → combines both of the above (volumes +
 *                                        all-images) plus stopped containers and
 *                                        networks. DATA LOSS + ROLLBACK LOSS.
 *                                        Forbidden.
 *   - any CONTAINER op (rm/stop/        → `docker container prune`, `rm`, `stop`,
 *     restart/kill/container prune)       `restart`, `kill` would interrupt live
 *                                        traffic. DOWNTIME. Forbidden.
 *   This script ONLY ever touches build cache + dangling image layers — never
 *   containers, never named/data volumes, never tagged images.
 *
 * FLAGS
 * -----
 *   --report   read-only; print `docker system df` and exit 0 (prunes nothing).
 *   --dry-run  print the EXACT docker commands that WOULD run + current
 *              reclaimable totals, but execute none of the prunes. Exit 0.
 *   (default)  prune as described above.
 *
 * EXIT CODES
 * ----------
 *   0  success, or --report / --dry-run completed, or docker-not-installed skip.
 *   1  a docker invocation failed (CLI present but a command returned non-zero,
 *      or spawn error).
 *
 * FAIL-SAFE
 * ---------
 * If the Docker CLI is not installed / not on PATH (e.g. this cron line was
 * copied to a host that does not run Docker), the script logs a clear skip and
 * exits 0 — an unconfigured cron is a harmless no-op, never a crash-loop. This
 * mirrors backup.mjs --verify exiting 0 when BACKUP_VERIFY_DATABASE_URL is
 * unset. An actual docker command FAILURE (CLI present but command errored) is a
 * real error → exit 1.
 *
 * USAGE
 *   node scripts/docker-gc.mjs            # prune (build-cache keep-window + dangling)
 *   node scripts/docker-gc.mjs --report   # read-only snapshot
 *   node scripts/docker-gc.mjs --dry-run  # show what would run
 *   pnpm ops:docker-gc                    # same as the default prune
 *
 * Optional env:
 *   DOCKER_GC_KEEP_STORAGE_GB   GB of recent build cache to retain; default 10.
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { loadEnvFiles } from './lib/load-env.mjs';

// ---------------------------------------------------------------------------
// Env load — zero-dependency loader (this script runs host-side from the repo
// root, where `dotenv` does not resolve). A var already in process.env wins, so
// a value set by the cron/shell environment overrides the .env files.
// ---------------------------------------------------------------------------
loadEnvFiles();

// ---------------------------------------------------------------------------
// Log helpers (house style: timestamped, tagged; errors/warnings to stderr).
// ---------------------------------------------------------------------------
function log(message) {
  const ts = new Date().toISOString();
  process.stdout.write(`[${ts}] [docker-gc] ${message}\n`);
}

function logWarn(message) {
  const ts = new Date().toISOString();
  process.stderr.write(`[${ts}] [docker-gc] WARN: ${message}\n`);
}

function logError(message) {
  const ts = new Date().toISOString();
  process.stderr.write(`[${ts}] [docker-gc] ERROR: ${message}\n`);
}

// ---------------------------------------------------------------------------
// Pure, testable helpers (exported for the unit test).
// ---------------------------------------------------------------------------

/**
 * Normalise the keep-storage GB input into a positive integer, defaulting to 10.
 * Accepts string (env) or number. Non-numeric / <= 0 / NaN falls back to 10.
 *
 * @param {string | number | undefined | null} raw
 * @returns {number} positive integer GB
 */
export function resolveKeepStorageGb(raw) {
  if (raw === undefined || raw === null || raw === '') return 10;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n <= 0) return 10;
  return Math.floor(n);
}

/**
 * Build the argv for `docker builder prune` with a keep-storage window.
 * Returns the full argument array (excluding the leading "docker").
 *
 * @param {number} keepStorageGb positive integer GB to retain
 * @returns {string[]}
 */
export function buildPruneArgs(keepStorageGb) {
  const gb = resolveKeepStorageGb(keepStorageGb);
  return ['builder', 'prune', '-f', '--keep-storage', `${gb}GB`];
}

/**
 * Convert a Docker human-readable size ("0B", "12.3GB", "512.0MB",
 * "12.3GB (45%)", "1.5GiB") into bytes. Returns 0 for anything unrecognised.
 *
 * @param {string} value
 * @returns {number} bytes
 */
export function parseSizeToBytes(value) {
  if (typeof value !== 'string') return 0;
  const match = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*([KMGTP]?i?B|B)/i);
  if (!match) return 0;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return 0;
  const unit = match[2].toUpperCase();
  const factors = {
    B: 1,
    KB: 1e3,
    KIB: 1024,
    MB: 1e6,
    MIB: 1024 ** 2,
    GB: 1e9,
    GIB: 1024 ** 3,
    TB: 1e12,
    TIB: 1024 ** 4,
    PB: 1e15,
    PIB: 1024 ** 5,
  };
  const factor = factors[unit] ?? 1;
  return Math.round(amount * factor);
}

/**
 * Parse the total reclaimable bytes from the JSON rows emitted by
 * `docker system df --format '{{json .}}'`. Docker prints one JSON object per
 * line (Images / Containers / Local Volumes / Build Cache), each with a
 * human-readable "Reclaimable" field like "12.3GB (45%)" or "0B".
 *
 * Returns the summed reclaimable bytes across all rows. Unparseable / missing
 * values contribute 0 (never throws) so a snapshot is always reportable.
 *
 * @param {string} stdout raw stdout of `docker system df --format '{{json .}}'`
 * @returns {number} total reclaimable bytes
 */
export function parseReclaimable(stdout) {
  if (!stdout) return 0;
  let total = 0;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row;
    try {
      row = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const reclaimable = row && row.Reclaimable;
    if (typeof reclaimable !== 'string') continue;
    total += parseSizeToBytes(reclaimable);
  }
  return total;
}

/**
 * Format a byte count as a short human-readable string (base-1000, matching
 * how Docker reports sizes in `system df`).
 *
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i += 1;
  }
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

// ---------------------------------------------------------------------------
// docker invocation (captured stdio via spawnSync; never inherits a shell).
// ---------------------------------------------------------------------------

/**
 * Run a docker subcommand with captured stdio.
 *
 * @param {string[]} args argv after the leading "docker"
 * @returns {{ status: number, stdout: string, stderr: string, spawnError?: Error }}
 */
function runDocker(args) {
  const result = spawnSync('docker', args, {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    return {
      status: -1,
      stdout: '',
      stderr: '',
      spawnError:
        result.error instanceof Error ? result.error : new Error(String(result.error)),
    };
  }
  return {
    status: typeof result.status === 'number' ? result.status : -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

/**
 * Detect whether the docker CLI is available on PATH (used for the fail-safe
 * skip). A spawn error (ENOENT) means docker is not installed.
 *
 * @returns {boolean}
 */
function dockerAvailable() {
  const result = spawnSync('docker', ['--version'], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  return !result.error && (result.status === 0 || result.status === null);
}

/**
 * Capture `docker system df` (human table) for snapshot logging, plus the JSON
 * form for reclaimable arithmetic. Throws on non-zero status of the table call.
 *
 * @returns {{ table: string, reclaimableBytes: number }}
 */
function captureSystemDf() {
  const table = runDocker(['system', 'df']);
  if (table.spawnError) throw table.spawnError;
  if (table.status !== 0) {
    throw new Error(
      `\`docker system df\` exited with code=${table.status}: ${table.stderr.trim()}`,
    );
  }
  const json = runDocker(['system', 'df', '--format', '{{json .}}']);
  // The JSON form is best-effort: if it fails we still return the table with 0
  // reclaimable rather than aborting the whole run.
  const reclaimableBytes =
    !json.spawnError && json.status === 0 ? parseReclaimable(json.stdout) : 0;
  return { table: table.stdout.trimEnd(), reclaimableBytes };
}

/**
 * Print a labelled `docker system df` snapshot and return reclaimable bytes.
 *
 * @param {string} label
 * @returns {number} reclaimable bytes at this snapshot
 */
function printSnapshot(label) {
  const snap = captureSystemDf();
  log(`${label} — docker system df:`);
  for (const line of snap.table.split(/\r?\n/)) log(`  ${line}`);
  log(`${label} — reclaimable total: ${formatBytes(snap.reclaimableBytes)}`);
  return snap.reclaimableBytes;
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------

/**
 * @param {string[]} argv process.argv.slice(2)
 * @returns {Promise<number>} exit code
 */
async function main(argv) {
  const report = argv.includes('--report');
  const dryRun = argv.includes('--dry-run');

  // Fail-safe: docker CLI absent → no-op skip, exit 0 (never crash-loop a cron).
  if (!dockerAvailable()) {
    logWarn('docker CLI not found on PATH — nothing to do; skipping. (exit 0)');
    return 0;
  }

  const keepStorageGb = resolveKeepStorageGb(process.env.DOCKER_GC_KEEP_STORAGE_GB);
  const builderArgs = buildPruneArgs(keepStorageGb);
  const imageArgs = ['image', 'prune', '-f'];

  // --report: read-only snapshot, prune nothing.
  if (report) {
    log('mode=report (read-only; no pruning)');
    printSnapshot('current');
    log('done (report).');
    return 0;
  }

  // --dry-run: show exactly what would run + current reclaimable, run nothing.
  if (dryRun) {
    log('mode=dry-run (no commands executed)');
    const reclaimable = printSnapshot('current');
    log(`would run: docker ${builderArgs.join(' ')}`);
    log(`would run: docker ${imageArgs.join(' ')}`);
    log(
      `currently reclaimable (build cache + images + volumes): ${formatBytes(reclaimable)}`,
    );
    log(
      `NOTE: keep-storage retains the most recent ${keepStorageGb} GB of build cache.`,
    );
    log('done (dry-run).');
    return 0;
  }

  // Default: prune build cache (keep-window) + dangling images.
  log(`mode=prune (keep-storage=${keepStorageGb}GB; dangling images only)`);
  const before = printSnapshot('before');

  // 1) Build cache with keep-window.
  log(`running: docker ${builderArgs.join(' ')}`);
  const builder = runDocker(builderArgs);
  if (builder.spawnError) {
    logError(`failed to spawn \`docker builder prune\`: ${builder.spawnError.message}`);
    return 1;
  }
  if (builder.status !== 0) {
    logError(
      `\`docker builder prune\` exited with code=${builder.status}: ${builder.stderr.trim()}`,
    );
    return 1;
  }
  for (const line of builder.stdout.trim().split(/\r?\n/)) {
    if (line.trim()) log(`  ${line}`);
  }

  // 2) Dangling images only (NEVER -a — that would delete rollback images).
  log(`running: docker ${imageArgs.join(' ')}`);
  const image = runDocker(imageArgs);
  if (image.spawnError) {
    logError(`failed to spawn \`docker image prune\`: ${image.spawnError.message}`);
    return 1;
  }
  if (image.status !== 0) {
    logError(
      `\`docker image prune\` exited with code=${image.status}: ${image.stderr.trim()}`,
    );
    return 1;
  }
  for (const line of image.stdout.trim().split(/\r?\n/)) {
    if (line.trim()) log(`  ${line}`);
  }

  // After snapshot + reclaimed summary.
  const after = printSnapshot('after');
  const reclaimed = Math.max(0, before - after);
  log(
    `reclaimed: ${formatBytes(reclaimed)} ` +
      `(before ${formatBytes(before)} → after ${formatBytes(after)} reclaimable)`,
  );
  log('done (prune).');
  return 0;
}

// ---------------------------------------------------------------------------
// invokedAsScript guard — only auto-run when executed directly, not on import
// (so the pure helpers above are unit-testable without side effects). Mirrors
// backup.mjs's realpath-based guard.
// ---------------------------------------------------------------------------
const invokedAsScript = (() => {
  if (typeof process.argv[1] !== 'string') return false;
  try {
    const here = realpathSync(fileURLToPath(import.meta.url));
    const argv = realpathSync(process.argv[1]);
    return here === argv;
  } catch {
    return false;
  }
})();

if (invokedAsScript) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      const err = error instanceof Error ? error : new Error(String(error));
      logError(err.message);
      if (err.stack) {
        process.stderr.write(err.stack + '\n');
      }
      process.exit(1);
    });
}
