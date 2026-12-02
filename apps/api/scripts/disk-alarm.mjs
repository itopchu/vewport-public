#!/usr/bin/env node
// @ts-check
/**
 * Disk / storage early-warning alarm for the single-VM Vewport prod box (ct100).
 *
 * Measures several storage signals and, when any crosses a warn/critical
 * threshold, emails the ops contact via the existing SMTP config. It is the
 * safety net that converts a silent ENOSPC outage into an early page.
 *
 * Design goals:
 *   - Every probe is independently guarded: one failing signal must not abort
 *     the others. We collect what we can and report on it.
 *   - Unconfigured-safe: missing SMTP/recipients does NOT fail; the alert is
 *     printed to stderr instead (cron captures it to the logfile) and we note
 *     that email was not sent.
 *   - The alarm must NEVER crash the cron in a way that hides a real problem:
 *     exit 2 is reserved for the alarm script itself failing to run, so a
 *     dead-man's-switch can detect a broken alarm.
 *
 * Usage:
 *   node scripts/disk-alarm.mjs            # gather + evaluate + email on warn/crit
 *   node scripts/disk-alarm.mjs --check    # gather + evaluate + print; NEVER email
 *
 * Exit codes:
 *   default mode: 0 = ok / warn / (crit successfully handled), 2 = alarm itself broke
 *   --check mode: 0 = ok or warn, 1 = crit (no email sent), 2 = alarm itself broke
 *
 * Environment (all optional; missing signals are simply skipped):
 *   DISK_ALARM_MOUNT                        Mount to check (default '/')
 *   DISK_ALARM_WARN_PCT                     Host FS warn %% (default 70)
 *   DISK_ALARM_CRIT_PCT                     Host FS crit %% (default 85)
 *   DISK_ALARM_DOCKER_RECLAIMABLE_WARN_GB   Docker reclaimable warn GB (default 20)
 *   DISK_ALARM_STORAGE_WARN_GB              Bucket size warn GB (only if set)
 *   DISK_ALARM_BACKUP_DIR                   Local backup dir to size (optional)
 *   DISK_ALARM_BACKUP_WARN_GB              Backup dir warn GB (default 20)
 *   STORAGE_ENDPOINT / STORAGE_ACCESS_KEY / STORAGE_SECRET_KEY / STORAGE_BUCKET
 *   STORAGE_REGION (default us-east-1), STORAGE_USE_SSL
 *   MAIL_HOST / MAIL_PORT / MAIL_USER / MAIL_PASSWORD / MAIL_SECURE
 *   MAIL_FROM_ADDRESS / MAIL_FROM_NAME
 *   ALERT_EMAIL_TO                          Comma-separated recipient list
 */

import { hostname } from 'node:os';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, stat } from 'node:fs/promises';
import { s3PathStyle } from './s3-path-style.mjs';

const execFileAsync = promisify(execFile);

const log = (msg) => console.log('[disk-alarm] ' + msg);
const warn = (msg) => console.warn('[disk-alarm] WARN ' + msg);
const errlog = (msg) => console.error('[disk-alarm] ERROR ' + msg);

const GB = 1024 ** 3;

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit testing)
// ---------------------------------------------------------------------------

/**
 * Read a number from env with a default fallback.
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 */
function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Format a byte count as a human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return value.toFixed(2) + ' ' + units[unit];
}

/**
 * Parse a human-readable size string (as emitted by `docker system df`) into
 * bytes. Handles "0B", "872.6MB", "93.29GB", "1.5kB", etc. Returns 0 for the
 * literal "0" / "N/A" / unparseable input (so a single weird field never
 * derails the sum).
 * @param {string} text
 * @returns {number}
 */
export function parseDockerSize(text) {
  const s = String(text).trim();
  if (s === '' || s === '0' || s.toUpperCase() === 'N/A') return 0;
  const m = s.match(/^([\d.]+)\s*([KMGTP]?i?B)$/i);
  if (!m) return 0;
  const value = parseFloat(m[1]);
  if (!Number.isFinite(value)) return 0;
  const unit = m[2].toUpperCase().replace('I', '');
  /** @type {Record<string, number>} */
  const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4, PB: 1024 ** 5 };
  const factor = mult[unit];
  if (factor === undefined) return 0;
  return Math.round(value * factor);
}

/**
 * Parse `df -P -k` output into a usage record.
 * @param {string} stdout
 * @returns {{ mount: string, totalBytes: number, usedBytes: number, availBytes: number, usePct: number } | null}
 */
export function parseDfOutput(stdout) {
  const lines = String(stdout).trim().split('\n');
  if (lines.length < 2) return null;
  // POSIX `df -P -k` second line: Filesystem 1024-blocks Used Available Capacity Mounted-on
  const cols = lines[1].trim().split(/\s+/);
  if (cols.length < 6) return null;
  const totalBytes = Number(cols[1]) * 1024;
  const usedBytes = Number(cols[2]) * 1024;
  const availBytes = Number(cols[3]) * 1024;
  const usePct = Number(String(cols[4]).replace('%', ''));
  const mount = cols[5];
  if (!Number.isFinite(usePct)) return null;
  return { mount, totalBytes, usedBytes, availBytes, usePct };
}

/**
 * Sum the Reclaimable bytes across all `docker system df --format "{{json .}}"`
 * lines (one JSON object per type: Images / Containers / Local Volumes / Build
 * Cache). Lines that do not parse, or that carry no Reclaimable field, are
 * skipped rather than aborting the sum.
 * @param {string} stdout
 * @returns {number} total reclaimable bytes
 */
export function sumDockerReclaimable(stdout) {
  let total = 0;
  for (const line of String(stdout).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    const reclaimable = /** @type {Record<string, unknown>} */ (obj).Reclaimable;
    if (typeof reclaimable !== 'string') continue;
    // Docker formats reclaimable as e.g. "93.29GB (78%)" — keep only the size.
    const sizePart = reclaimable.split('(')[0].trim();
    total += parseDockerSize(sizePart);
  }
  return total;
}

/**
 * PURE evaluation core. Takes the gathered metrics + thresholds and returns the
 * overall level plus a human-readable list of every breach. NO IO.
 *
 * @param {{
 *   filesystem?: { mount: string, usePct: number, usedBytes?: number, totalBytes?: number } | null,
 *   dockerReclaimableBytes?: number | null,
 *   storageBytes?: number | null,
 *   backupBytes?: number | null,
 * }} metrics
 * @param {{
 *   warnPct: number,
 *   critPct: number,
 *   dockerReclaimableWarnGb: number,
 *   storageWarnGb?: number,
 *   backupWarnGb: number,
 * }} thresholds
 * @returns {{ level: 'ok' | 'warn' | 'crit', breaches: string[] }}
 */
export function evaluate(metrics, thresholds) {
  /** @type {string[]} */
  const breaches = [];
  let level = /** @type {'ok' | 'warn' | 'crit'} */ ('ok');

  /** @param {'warn' | 'crit'} next */
  const raise = (next) => {
    if (next === 'crit') {
      level = 'crit';
    } else if (level === 'ok') {
      level = 'warn';
    }
  };

  // 1. Host filesystem usage %.
  const fs = metrics.filesystem;
  if (fs && Number.isFinite(fs.usePct)) {
    if (fs.usePct >= thresholds.critPct) {
      breaches.push(
        'CRIT host filesystem ' + fs.mount + ' at ' + fs.usePct + '% (>= ' + thresholds.critPct + '% crit)',
      );
      raise('crit');
    } else if (fs.usePct >= thresholds.warnPct) {
      breaches.push(
        'WARN host filesystem ' + fs.mount + ' at ' + fs.usePct + '% (>= ' + thresholds.warnPct + '% warn)',
      );
      raise('warn');
    }
  }

  // 2. Docker reclaimable bytes (warn-only — reclaimable is recoverable space).
  const dockerBytes = metrics.dockerReclaimableBytes;
  if (typeof dockerBytes === 'number' && Number.isFinite(dockerBytes)) {
    const limit = thresholds.dockerReclaimableWarnGb * GB;
    if (dockerBytes >= limit) {
      breaches.push(
        'WARN docker reclaimable ' +
          formatBytes(dockerBytes) +
          ' (>= ' +
          thresholds.dockerReclaimableWarnGb +
          ' GB warn) — run `docker system prune -af --volumes` after review',
      );
      raise('warn');
    }
  }

  // 3. Object-storage bucket size (warn-only, opt-in via storageWarnGb).
  const storageBytes = metrics.storageBytes;
  if (
    typeof thresholds.storageWarnGb === 'number' &&
    typeof storageBytes === 'number' &&
    Number.isFinite(storageBytes)
  ) {
    const limit = thresholds.storageWarnGb * GB;
    if (storageBytes >= limit) {
      breaches.push(
        'WARN object storage ' +
          formatBytes(storageBytes) +
          ' (>= ' +
          thresholds.storageWarnGb +
          ' GB warn)',
      );
      raise('warn');
    }
  }

  // 4. Local backup directory size (warn-only).
  const backupBytes = metrics.backupBytes;
  if (typeof backupBytes === 'number' && Number.isFinite(backupBytes)) {
    const limit = thresholds.backupWarnGb * GB;
    if (backupBytes >= limit) {
      breaches.push(
        'WARN backup dir ' +
          formatBytes(backupBytes) +
          ' (>= ' +
          thresholds.backupWarnGb +
          ' GB warn)',
      );
      raise('warn');
    }
  }

  return { level, breaches };
}

// ---------------------------------------------------------------------------
// IO / gathering (each probe independently guarded)
// ---------------------------------------------------------------------------

/**
 * Sum object sizes in a bucket via paginated ListObjectsV2. The @aws-sdk
 * client is loaded with a graceful dynamic import (mirroring the nodemailer
 * pattern) so a working tree without the SDK installed degrades to "storage
 * not measured" instead of crashing the alarm. Mirrors the buildS3Client
 * STORAGE_* pattern from apps/api/scripts/backup.mjs.
 *
 * @param {string} bucket
 * @returns {Promise<number | null>} total bytes, or null when not measurable
 */
async function sumBucketBytes(bucket) {
  const endpoint = process.env.STORAGE_ENDPOINT;
  const accessKeyId = process.env.STORAGE_ACCESS_KEY;
  const secretAccessKey = process.env.STORAGE_SECRET_KEY;
  if (!accessKeyId || !secretAccessKey) {
    return null;
  }

  /** @type {typeof import('@aws-sdk/client-s3') | null} */
  let sdk = null;
  try {
    sdk = await import('@aws-sdk/client-s3');
  } catch (error) {
    throw new Error(
      '@aws-sdk/client-s3 not resolvable: ' + (error instanceof Error ? error.message : String(error)),
    );
  }
  const { S3Client, ListObjectsV2Command } = sdk;

  const region = process.env.STORAGE_REGION ?? 'us-east-1';
  const useSsl = (() => {
    const raw = process.env.STORAGE_USE_SSL;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    // Default: SSL on unless endpoint begins with http://
    return endpoint ? endpoint.startsWith('https://') : true;
  })();
  const client = new S3Client({
    region,
    endpoint: endpoint || undefined,
    forcePathStyle: s3PathStyle(process.env.STORAGE_FORCE_PATH_STYLE, Boolean(endpoint)),
    credentials: { accessKeyId, secretAccessKey },
    tls: useSsl,
  });

  let totalBytes = 0;
  /** @type {string | undefined} */
  let token;
  try {
    do {
      const res = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }),
      );
      for (const obj of res.Contents ?? []) {
        totalBytes += obj.Size ?? 0;
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
  } finally {
    client.destroy();
  }
  return totalBytes;
}

/**
 * Recursively sum file sizes under a directory. Symlinks are not followed.
 * @param {string} dir
 * @returns {Promise<number>} total bytes
 */
async function sumDirBytes(dir) {
  let total = 0;
  /** @type {import('node:fs').Dirent[]} */
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await sumDirBytes(full);
    } else if (entry.isFile()) {
      try {
        const st = await stat(full);
        total += st.size;
      } catch {
        // Vanished/permission-denied file — skip, don't abort the walk.
      }
    }
  }
  return total;
}

/**
 * Gather every storage signal we can. Each probe is guarded so one failure
 * never aborts the rest.
 * @returns {Promise<{
 *   hostname: string,
 *   filesystem: ReturnType<typeof parseDfOutput>,
 *   dockerReclaimableBytes: number | null,
 *   storageBytes: number | null,
 *   storageBucket: string | null,
 *   backupBytes: number | null,
 *   backupDir: string | null,
 *   probeErrors: string[],
 * }>}
 */
async function gatherMetrics() {
  /** @type {string[]} */
  const probeErrors = [];

  // 1. Host filesystem.
  /** @type {ReturnType<typeof parseDfOutput>} */
  let filesystem = null;
  const mount = process.env.DISK_ALARM_MOUNT || '/';
  try {
    const { stdout } = await execFileAsync('df', ['-P', '-k', mount]);
    filesystem = parseDfOutput(stdout);
    if (!filesystem) probeErrors.push('df output for "' + mount + '" was unparseable');
  } catch (error) {
    probeErrors.push('df failed: ' + (error instanceof Error ? error.message : String(error)));
  }

  // 2. Docker reclaimable.
  /** @type {number | null} */
  let dockerReclaimableBytes = null;
  try {
    const { stdout } = await execFileAsync('docker', ['system', 'df', '--format', '{{json .}}']);
    dockerReclaimableBytes = sumDockerReclaimable(stdout);
  } catch (error) {
    probeErrors.push(
      'docker system df failed: ' + (error instanceof Error ? error.message : String(error)),
    );
  }

  // 3. Object storage bucket. sumBucketBytes builds (and destroys) its own S3
  // client from STORAGE_* via a graceful dynamic import — it returns null when
  // creds are absent, and throws only when the SDK is unresolvable or the list
  // call fails (caught here as a non-fatal probe error).
  /** @type {number | null} */
  let storageBytes = null;
  const bucket = process.env.STORAGE_BUCKET || null;
  if (bucket) {
    try {
      storageBytes = await sumBucketBytes(bucket);
    } catch (error) {
      probeErrors.push(
        'bucket sizing failed: ' + (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  // 4. Local backup dir.
  /** @type {number | null} */
  let backupBytes = null;
  const backupDir = process.env.DISK_ALARM_BACKUP_DIR || null;
  if (backupDir) {
    try {
      const st = await stat(backupDir);
      if (st.isDirectory()) {
        backupBytes = await sumDirBytes(backupDir);
      } else {
        probeErrors.push('DISK_ALARM_BACKUP_DIR "' + backupDir + '" is not a directory');
      }
    } catch {
      // Missing dir is fine (nothing to size) — note it and move on.
      probeErrors.push('backup dir "' + backupDir + '" not accessible; skipping');
    }
  }

  return {
    hostname: hostname(),
    filesystem,
    dockerReclaimableBytes,
    storageBytes,
    storageBucket: bucket,
    backupBytes,
    backupDir,
    probeErrors,
  };
}

/**
 * Resolve thresholds from env.
 * @returns {{ warnPct: number, critPct: number, dockerReclaimableWarnGb: number, storageWarnGb: number | undefined, backupWarnGb: number }}
 */
function resolveThresholds() {
  const storageRaw = process.env.DISK_ALARM_STORAGE_WARN_GB;
  return {
    warnPct: envNumber('DISK_ALARM_WARN_PCT', 70),
    critPct: envNumber('DISK_ALARM_CRIT_PCT', 85),
    dockerReclaimableWarnGb: envNumber('DISK_ALARM_DOCKER_RECLAIMABLE_WARN_GB', 20),
    storageWarnGb:
      storageRaw === undefined || storageRaw === ''
        ? undefined
        : envNumber('DISK_ALARM_STORAGE_WARN_GB', 0),
    backupWarnGb: envNumber('DISK_ALARM_BACKUP_WARN_GB', 20),
  };
}

/**
 * Render a human-readable report of all metrics + breaches.
 * @param {Awaited<ReturnType<typeof gatherMetrics>>} m
 * @param {ReturnType<typeof resolveThresholds>} t
 * @param {{ level: 'ok' | 'warn' | 'crit', breaches: string[] }} verdict
 * @returns {string}
 */
function renderReport(m, t, verdict) {
  const lines = [];
  lines.push('Vewport disk alarm on ' + m.hostname + ' — level: ' + verdict.level.toUpperCase());
  lines.push('');
  lines.push('Metrics:');
  if (m.filesystem) {
    lines.push(
      '  filesystem ' +
        m.filesystem.mount +
        ': ' +
        m.filesystem.usePct +
        '% used (' +
        formatBytes(m.filesystem.usedBytes) +
        ' / ' +
        formatBytes(m.filesystem.totalBytes) +
        ', avail ' +
        formatBytes(m.filesystem.availBytes) +
        ') [warn ' +
        t.warnPct +
        '% / crit ' +
        t.critPct +
        '%]',
    );
  } else {
    lines.push('  filesystem: (not measured)');
  }
  lines.push(
    '  docker reclaimable: ' +
      (m.dockerReclaimableBytes === null
        ? '(not measured)'
        : formatBytes(m.dockerReclaimableBytes) + ' [warn ' + t.dockerReclaimableWarnGb + ' GB]'),
  );
  lines.push(
    '  object storage' +
      (m.storageBucket ? ' (' + m.storageBucket + ')' : '') +
      ': ' +
      (m.storageBytes === null
        ? '(not measured / not configured)'
        : formatBytes(m.storageBytes) +
          (t.storageWarnGb !== undefined ? ' [warn ' + t.storageWarnGb + ' GB]' : ' [no threshold]')),
  );
  lines.push(
    '  backup dir' +
      (m.backupDir ? ' (' + m.backupDir + ')' : '') +
      ': ' +
      (m.backupBytes === null
        ? '(not measured / not configured)'
        : formatBytes(m.backupBytes) + ' [warn ' + t.backupWarnGb + ' GB]'),
  );
  if (m.probeErrors.length) {
    lines.push('');
    lines.push('Probe errors (non-fatal):');
    for (const e of m.probeErrors) lines.push('  - ' + e);
  }
  lines.push('');
  if (verdict.breaches.length) {
    lines.push('Breaches:');
    for (const b of verdict.breaches) lines.push('  - ' + b);
  } else {
    lines.push('Breaches: none');
  }
  return lines.join('\n');
}

/**
 * Send the alert email via the existing SMTP config. Unconfigured-safe: if
 * nodemailer is not resolvable, MAIL_HOST is empty, or ALERT_EMAIL_TO is empty,
 * this returns false (caller prints to stderr instead) rather than throwing.
 * @param {string} subject
 * @param {string} body
 * @returns {Promise<boolean>} true if an email was actually sent
 */
async function sendAlertEmail(subject, body) {
  const recipients = (process.env.ALERT_EMAIL_TO || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const mailHost = process.env.MAIL_HOST;

  if (!mailHost || recipients.length === 0) {
    return false;
  }

  /** @type {typeof import('nodemailer') | null} */
  let nodemailer = null;
  try {
    nodemailer = (await import('nodemailer')).default;
  } catch (error) {
    warn('nodemailer not resolvable: ' + (error instanceof Error ? error.message : String(error)));
    return false;
  }
  if (!nodemailer) return false;

  const port = envNumber('MAIL_PORT', 587);
  const secure = (process.env.MAIL_SECURE || 'false') === 'true';
  const user = process.env.MAIL_USER;
  const pass = process.env.MAIL_PASSWORD;
  const fromAddress = process.env.MAIL_FROM_ADDRESS || user || 'fixture-account-1@example.invalid';
  const fromName = process.env.MAIL_FROM_NAME || 'Vewport Alerts';

  try {
    const transport = nodemailer.createTransport({
      host: mailHost,
      port,
      secure,
      auth: user ? { user, pass } : undefined,
    });
    await transport.sendMail({
      from: '"' + fromName + '" <' + fromAddress + '>',
      to: recipients.join(', '),
      subject,
      text: body,
    });
    return true;
  } catch (error) {
    warn('sendMail failed: ' + (error instanceof Error ? error.message : String(error)));
    return false;
  }
}

/**
 * Entry point.
 */
async function main() {
  const checkOnly = process.argv.includes('--check');

  const metrics = await gatherMetrics();
  const thresholds = resolveThresholds();
  const verdict = evaluate(
    {
      filesystem: metrics.filesystem,
      dockerReclaimableBytes: metrics.dockerReclaimableBytes,
      storageBytes: metrics.storageBytes,
      backupBytes: metrics.backupBytes,
    },
    thresholds,
  );

  const report = renderReport(metrics, thresholds, verdict);

  if (checkOnly) {
    log(
      'level=' +
        verdict.level +
        ' breaches=' +
        verdict.breaches.length +
        (metrics.probeErrors.length ? ' probeErrors=' + metrics.probeErrors.length : ''),
    );
    console.log(report);
    console.log(
      JSON.stringify(
        {
          level: verdict.level,
          breaches: verdict.breaches,
          metrics: {
            hostname: metrics.hostname,
            filesystem: metrics.filesystem,
            dockerReclaimableBytes: metrics.dockerReclaimableBytes,
            storageBytes: metrics.storageBytes,
            storageBucket: metrics.storageBucket,
            backupBytes: metrics.backupBytes,
            backupDir: metrics.backupDir,
            probeErrors: metrics.probeErrors,
          },
          thresholds,
        },
        null,
        2,
      ),
    );
    // --check: ok/warn => 0, crit => 1. Never emails.
    process.exit(verdict.level === 'crit' ? 1 : 0);
  }

  // Default mode: email on warn/crit, stay silent on ok.
  if (verdict.level === 'ok') {
    log('level=ok — all storage signals within thresholds; no alert.');
    process.exit(0);
  }

  const subject =
    '[Vewport][' + verdict.level.toUpperCase() + '] disk alarm on ' + metrics.hostname;
  const sent = await sendAlertEmail(subject, report);

  if (sent) {
    log('level=' + verdict.level + ' — alert email sent to ALERT_EMAIL_TO.');
  } else {
    // Unconfigured-safe: print the full alert so cron captures it to the log.
    warn(
      'level=' +
        verdict.level +
        ' — email NOT sent (no MAIL_HOST/ALERT_EMAIL_TO or nodemailer unavailable). Alert follows:',
    );
    errlog(subject);
    errlog('\n' + report);
  }

  // Either an alert was emailed or it was logged; both are a successful run.
  process.exit(0);
}

const invokedAsScript =
  typeof process.argv[1] === 'string' &&
  import.meta.url === 'file://' + process.argv[1].replace(/\\/g, '/');
if (invokedAsScript) {
  main().catch((error) => {
    // exit 2 is reserved for the alarm itself failing to run, so a
    // dead-man's-switch can distinguish "alarm broke" from "all clear".
    errlog(
      'alarm script failed: ' +
        (error instanceof Error ? error.stack || error.message : String(error)),
    );
    process.exit(2);
  });
}
