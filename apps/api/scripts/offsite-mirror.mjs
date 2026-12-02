#!/usr/bin/env node
/**
 * Vewport offsite media mirror.
 *
 * Mirrors the MinIO media bucket (and, optionally, the Postgres backup
 * prefix) to an OFFSITE S3-compatible target, so losing the single ct100
 * host does not lose customer media. The database already has off-host dumps
 * via backup.mjs; media currently has NO offsite copy — this closes that gap.
 *
 * The mirror is incremental + idempotent: an object is copied only when it is
 * missing on the target or differs in size, so re-running daily is cheap.
 *
 * Ships CONFIGURED-OFF. If OFFSITE_S3_BUCKET is empty/unset the script logs a
 * clear skip and exits 0 — so it is safe to commit (and to wire into cron)
 * before the user provisions an offsite target + credentials. An unconfigured
 * cron is a no-op, never a crash-loop (same fail-safe stance as
 * backup.mjs --verify with no BACKUP_VERIFY_DATABASE_URL).
 *
 *   Source bucket  = existing STORAGE_* (the MinIO media store).
 *   Target bucket  = OFFSITE_S3_* (the offsite copy).
 *
 * Intended to be invoked by cron from the host, daily, after the backup:
 *   30 3 * * * cd /srv/vewport && node scripts/offsite-mirror.mjs \
 *       >> /var/log/vewport-offsite-mirror.log 2>&1
 *
 * Usage:
 *   node scripts/offsite-mirror.mjs
 *   node scripts/offsite-mirror.mjs --dry-run
 *   pnpm ops:offsite-mirror
 *
 * Config (NEW env):
 *   OFFSITE_S3_ENDPOINT           Offsite S3 endpoint URL (omit for real AWS S3).
 *   OFFSITE_S3_BUCKET             Offsite bucket name. EMPTY/unset => skip (exit 0).
 *   OFFSITE_S3_REGION             Offsite region. default "us-east-1".
 *   OFFSITE_S3_ACCESS_KEY         Offsite access key id.
 *   OFFSITE_S3_SECRET_KEY         Offsite secret access key.
 *   OFFSITE_S3_PREFIX             Key prefix to write under on the target. default "".
 *   OFFSITE_S3_USE_SSL            "true"/"false". default true unless endpoint is http:
 *   OFFSITE_MIRROR_SOURCE_BUCKET  Override source bucket. default STORAGE_BUCKET.
 *
 * Reused source env (existing):
 *   STORAGE_ENDPOINT  STORAGE_REGION  STORAGE_BUCKET
 *   STORAGE_ACCESS_KEY  STORAGE_SECRET_KEY  STORAGE_USE_SSL
 *
 * Exit codes:
 *   0  — success, OR cleanly skipped (OFFSITE_S3_BUCKET unset), OR dry-run done.
 *   1  — one or more individual object copies failed (each is logged + counted;
 *        a single bad object never aborts the whole run).
 *   2  — pre-flight failure (missing source creds while the target IS
 *        configured, or the source bucket is unreadable/unlistable).
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

import { config as loadEnv } from 'dotenv';
import { s3PathStyle } from './s3-path-style.mjs';
import {
  S3Client,
  ListObjectsV2Command,
  HeadObjectCommand,
  GetObjectCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

// Load env exactly like ensure-bucket.mjs (its sibling). This script lives in
// apps/api/scripts/ so dotenv + @aws-sdk resolve via apps/api/node_modules — the
// same reason backup.mjs lives here. dotenv does NOT override vars already in
// process.env, so a value injected by the cron/compose environment wins.
loadEnv({ path: resolve(process.cwd(), '.env') });
loadEnv({ path: resolve(process.cwd(), '..', '..', '.env') });

function log(message) {
  const ts = new Date().toISOString();
  process.stdout.write(`[${ts}] [sc-offsite-mirror] ${message}\n`);
}

function logWarn(message) {
  const ts = new Date().toISOString();
  process.stderr.write(`[${ts}] [sc-offsite-mirror] WARN: ${message}\n`);
}

function logError(message) {
  const ts = new Date().toISOString();
  process.stderr.write(`[${ts}] [sc-offsite-mirror] ERROR: ${message}\n`);
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value || value.length === 0) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

/**
 * Resolve whether SSL is used for an endpoint. An explicit *_USE_SSL of
 * "true"/"false" wins; otherwise default SSL on unless the endpoint is an
 * http:// URL — same logic shape as backup.mjs buildS3Client.
 */
function resolveUseSsl(useSslEnvName, endpoint) {
  const raw = process.env[useSslEnvName];
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return endpoint ? endpoint.startsWith('https://') : true;
}

/**
 * Build an S3Client. forcePathStyle is enabled whenever a custom endpoint is
 * set (MinIO and most S3-compatibles require path-style addressing) — same
 * shape as backup.mjs buildS3Client, parameterised for source vs. target.
 */
function buildS3Client({ endpoint, region, accessKey, secretKey, useSsl, pathStyle }) {
  return new S3Client({
    region: region ?? 'us-east-1',
    endpoint: endpoint || undefined,
    forcePathStyle: s3PathStyle(pathStyle, Boolean(endpoint)),
    credentials: {
      accessKeyId: accessKey,
      secretAccessKey: secretKey,
    },
    tls: useSsl,
  });
}

/**
 * PURE: decide whether a source object needs to be (re-)copied to the target.
 *
 * @param {{ Size?: number }} sourceObj  The ListObjectsV2 entry for the source.
 * @param {{ ContentLength?: number } | null} targetHeadOrNull  The target
 *        HeadObject result, or null when the target object does not exist.
 * @returns {boolean} true => copy; false => already mirrored, skip.
 *
 * Rule: copy if the target is missing, OR the byte sizes differ. We do NOT
 * compare ETags — MinIO multipart ETags are not plain MD5s and differ from a
 * single-part PUT of the same bytes, which would force endless re-copies. If
 * either size is unknown we conservatively copy (cannot prove identical).
 */
export function needsCopy(sourceObj, targetHeadOrNull) {
  if (targetHeadOrNull === null || targetHeadOrNull === undefined) return true;
  const sourceSize = typeof sourceObj?.Size === 'number' ? sourceObj.Size : undefined;
  const targetSize =
    typeof targetHeadOrNull.ContentLength === 'number' ? targetHeadOrNull.ContentLength : undefined;
  if (sourceSize === undefined || targetSize === undefined) return true;
  return sourceSize !== targetSize;
}

/**
 * True when an S3 error means "object not found".
 */
function isNotFound(err) {
  if (!err) return false;
  const name = err.name ?? err.Code ?? err.code;
  const status = err.$metadata?.httpStatusCode;
  return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
}

/**
 * HeadObject on the target; resolve to the head result, or null on
 * 404/NotFound. Any other error is re-thrown — it indicates a real target
 * problem and is handled per-object by the caller.
 */
async function headTarget(targetClient, targetBucket, targetKey) {
  try {
    return await targetClient.send(
      new HeadObjectCommand({ Bucket: targetBucket, Key: targetKey }),
    );
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * Stream-copy one object from source to target using @aws-sdk/lib-storage
 * (multipart, streaming) — partSize 16MB, queueSize 4, exactly like
 * backup.mjs uploadToS3. Returns the number of bytes uploaded.
 */
async function copyObject({
  sourceClient,
  sourceBucket,
  targetClient,
  targetBucket,
  sourceKey,
  targetKey,
  contentLength,
}) {
  const getResp = await sourceClient.send(
    new GetObjectCommand({ Bucket: sourceBucket, Key: sourceKey }),
  );
  const body = getResp.Body;
  if (!body) {
    throw new Error(`source object ${sourceKey} returned no body`);
  }

  const uploader = new Upload({
    client: targetClient,
    params: {
      Bucket: targetBucket,
      Key: targetKey,
      Body: body,
      ContentType: getResp.ContentType,
      ContentLength: getResp.ContentLength,
    },
    queueSize: 4,
    partSize: 16 * 1024 * 1024,
    leavePartsOnError: false,
  });

  await uploader.done();
  // Prefer the source list size we already had; fall back to the GET length.
  return typeof contentLength === 'number' ? contentLength : getResp.ContentLength ?? 0;
}

/**
 * Format a byte count for human-readable logs.
 */
function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

/**
 * Main entry point. Exposed for tests/imports; returns the process exit code
 * (0/1/2) rather than calling process.exit — the CLI wrapper translates it.
 */
export async function run({ dryRun = false } = {}) {
  // SKIP CONDITION — unconfigured offsite target is a clean no-op.
  const targetBucket = process.env.OFFSITE_S3_BUCKET;
  if (!targetBucket || targetBucket.trim().length === 0) {
    log('offsite mirror not configured (OFFSITE_S3_BUCKET unset) — skipping');
    return 0;
  }

  // Resolve config + build clients. Missing source/target creds while the
  // target IS set is a pre-flight failure (exit 2), not a silent skip.
  let sourceClient;
  let targetClient;
  let sourceBucket;
  let prefix;
  try {
    const sourceEndpoint = process.env.STORAGE_ENDPOINT;
    sourceBucket =
      (process.env.OFFSITE_MIRROR_SOURCE_BUCKET &&
        process.env.OFFSITE_MIRROR_SOURCE_BUCKET.trim()) ||
      requireEnv('STORAGE_BUCKET');
    sourceClient = buildS3Client({
      endpoint: sourceEndpoint,
      region: process.env.STORAGE_REGION ?? 'us-east-1',
      accessKey: requireEnv('STORAGE_ACCESS_KEY'),
      secretKey: requireEnv('STORAGE_SECRET_KEY'),
      useSsl: resolveUseSsl('STORAGE_USE_SSL', sourceEndpoint),
      pathStyle: process.env.STORAGE_FORCE_PATH_STYLE,
    });

    const targetEndpoint = process.env.OFFSITE_S3_ENDPOINT;
    targetClient = buildS3Client({
      endpoint: targetEndpoint,
      region: process.env.OFFSITE_S3_REGION ?? 'us-east-1',
      accessKey: requireEnv('OFFSITE_S3_ACCESS_KEY'),
      secretKey: requireEnv('OFFSITE_S3_SECRET_KEY'),
      useSsl: resolveUseSsl('OFFSITE_S3_USE_SSL', targetEndpoint),
      pathStyle: process.env.OFFSITE_S3_FORCE_PATH_STYLE,
    });

    prefix = process.env.OFFSITE_S3_PREFIX ?? '';
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logError(`pre-flight configuration error: ${err.message}`);
    return 2;
  }

  log(
    `mirroring source bucket "${sourceBucket}" -> target bucket "${targetBucket}"` +
      (prefix ? ` (prefix "${prefix}")` : '') +
      (dryRun ? ' [DRY-RUN]' : ''),
  );

  // Pre-flight: confirm we can actually list the source bucket. An unreadable
  // source (bad creds / wrong endpoint / missing bucket) is exit 2.
  try {
    await sourceClient.send(
      new ListObjectsV2Command({ Bucket: sourceBucket, MaxKeys: 1 }),
    );
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logError(`pre-flight: cannot list source bucket "${sourceBucket}": ${err.message}`);
    sourceClient.destroy();
    targetClient.destroy();
    return 2;
  }

  // Paginate the source, diff against the target, copy what is missing/changed.
  // Per-object failures are caught + counted, never abort the whole run.
  let scanned = 0;
  let copied = 0;
  let skipped = 0;
  let failedCount = 0;
  let bytesCopied = 0;

  let exitCode = 0;
  let continuationToken;
  try {
    do {
      let listResp;
      try {
        listResp = await sourceClient.send(
          new ListObjectsV2Command({
            Bucket: sourceBucket,
            ContinuationToken: continuationToken,
          }),
        );
      } catch (error) {
        // A list failure mid-pagination means we can no longer enumerate the
        // remaining keys — treat as a pre-flight-class failure (exit 2).
        const err = error instanceof Error ? error : new Error(String(error));
        logError(`failed to list source bucket "${sourceBucket}": ${err.message}`);
        return 2;
      }

      const objects = listResp.Contents ?? [];
      for (const obj of objects) {
        const sourceKey = obj.Key;
        // Skip "directory" placeholder keys (zero-byte folder markers).
        if (!sourceKey || sourceKey.endsWith('/')) continue;
        scanned += 1;
        const targetKey = `${prefix}${sourceKey}`;

        try {
          const targetHead = await headTarget(targetClient, targetBucket, targetKey);
          if (!needsCopy(obj, targetHead)) {
            skipped += 1;
            continue;
          }

          const objSize = typeof obj.Size === 'number' ? obj.Size : 0;
          if (dryRun) {
            log(`WOULD copy ${sourceKey} -> ${targetKey} (${formatBytes(objSize)})`);
            copied += 1;
            bytesCopied += objSize;
            continue;
          }

          const n = await copyObject({
            sourceClient,
            sourceBucket,
            targetClient,
            targetBucket,
            sourceKey,
            targetKey,
            contentLength: typeof obj.Size === 'number' ? obj.Size : undefined,
          });
          copied += 1;
          bytesCopied += n;
          log(`copied ${sourceKey} -> ${targetKey} (${formatBytes(n)})`);
        } catch (error) {
          // One bad object must not abort the run.
          const err = error instanceof Error ? error : new Error(String(error));
          failedCount += 1;
          logError(`failed to mirror ${sourceKey} -> ${targetKey}: ${err.message}`);
        }
      }

      continuationToken = listResp.IsTruncated ? listResp.NextContinuationToken : undefined;
    } while (continuationToken);

    log(
      `done${dryRun ? ' [DRY-RUN]' : ''}: scanned=${scanned} copied=${copied} ` +
        `skipped=${skipped} failed=${failedCount} bytesCopied=${formatBytes(bytesCopied)}`,
    );

    if (failedCount > 0) {
      logWarn(`${failedCount} object(s) failed to mirror — exiting non-zero`);
      exitCode = 1;
    }
  } finally {
    sourceClient.destroy();
    targetClient.destroy();
  }

  return exitCode;
}

async function main() {
  const dryRun = process.argv.slice(2).includes('--dry-run');
  return run({ dryRun });
}

// Only auto-run when invoked as a script (not when imported by tests).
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
  main()
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      const err = error instanceof Error ? error : new Error(String(error));
      logError(err.message);
      if (err.stack) {
        process.stderr.write(err.stack + '\n');
      }
      process.exit(2);
    });
}
