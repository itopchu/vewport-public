#!/usr/bin/env node
/**
 * Vewport Postgres backup runner.
 *
 * Two modes:
 *
 * 1. Default — dump+upload+prune.
 *    Dumps the production database with `pg_dump -Fc` (custom format,
 *    compressed) and uploads it to S3/MinIO under BACKUP_S3_PREFIX.
 *    Then prunes any objects older than BACKUP_RETENTION_DAYS.
 *
 *    Intended to be invoked by cron from the host:
 *      0 3 * * * docker compose -f docker-compose.prod.yml \
 *          --profile backup run --rm backup
 *
 * 2. --verify — non-destructive restore check.
 *    Pulls the most recent backup from S3 (sorted by LastModified DESC
 *    under BACKUP_S3_PREFIX), then runs `pg_restore --schema-only`
 *    against BACKUP_VERIFY_DATABASE_URL. This proves the dump is
 *    parseable and applies cleanly — catches silent corruption that
 *    a successful upload alone can't catch.
 *
 *    Recommended cron (1 h after the 3 AM backup):
 *      0 5 * * * cd /srv/vewport && pnpm smoke:backup-verify \
 *          >> /var/log/vewport-backup-verify.log 2>&1
 *
 *    Usage:
 *      node apps/api/scripts/backup.mjs --verify
 *      pnpm smoke:backup-verify
 *
 *    BACKUP_VERIFY_DATABASE_URL must point at a SEPARATE Postgres
 *    instance/database from production — typically a per-day spun-up
 *    empty DB (docker run postgres:16) so verification can never touch
 *    prod. If it's unset, the script logs a skip and exits 0
 *    (CI-friendly).
 *
 * Required env (default mode):
 *   DATABASE_URL          postgresql://user:pass@host:port/db
 *   BACKUP_S3_BUCKET      S3 bucket name.
 *   STORAGE_ACCESS_KEY    Access key id.
 *   STORAGE_SECRET_KEY    Secret access key.
 *
 * Required env (--verify mode):
 *   BACKUP_S3_BUCKET             same bucket as default mode.
 *   STORAGE_ACCESS_KEY           same.
 *   STORAGE_SECRET_KEY           same.
 *   BACKUP_VERIFY_DATABASE_URL   separate postgres URL for restore.
 *
 * Optional env:
 *   BACKUP_S3_PREFIX          default "backups/postgres/"
 *   BACKUP_RETENTION_DAYS     default 30
 *   STORAGE_ENDPOINT          MinIO/S3-compatible endpoint URL
 *   STORAGE_REGION            default "us-east-1"
 *   STORAGE_USE_SSL           "true"/"false"; default true unless endpoint is http:
 *
 * Exit codes (--verify mode):
 *   0  — verify passed OR cleanly skipped (BACKUP_VERIFY_DATABASE_URL unset).
 *   1  — verify failed (pg_restore non-zero, corrupted dump, etc).
 *   2  — pre-flight failure (no backup found in S3, missing required env).
 */

import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { URL, fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

import {
  S3Client,
  ListObjectsV2Command,
  DeleteObjectCommand,
  GetObjectCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { s3PathStyle } from './s3-path-style.mjs';

function log(message) {
  const ts = new Date().toISOString();
  process.stdout.write(`[${ts}] [sc-backup] ${message}\n`);
}

function logError(message) {
  const ts = new Date().toISOString();
  process.stderr.write(`[${ts}] [sc-backup] ERROR: ${message}\n`);
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value || value.length === 0) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

function parseDatabaseUrl(urlString) {
  const url = new URL(urlString);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(`DATABASE_URL must use postgres:// or postgresql:// scheme (got ${url.protocol})`);
  }
  return {
    host: url.hostname,
    port: url.port || '5432',
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ''),
  };
}

function formatTimestamp(date) {
  // ISO, but strip `:` and `.` so filename is safe on Windows mounts.
  return date.toISOString().replace(/[:.]/g, '-');
}

/**
 * Runs pg_dump as a subprocess. Uses Fc (custom) format — it's
 * compressed, supports parallel restore, and is the canonical choice
 * for Postgres backups.
 */
async function runPgDump(dbConfig, outputPath) {
  return new Promise((resolve, reject) => {
    const args = [
      '-Fc',
      '--no-owner',
      '--no-privileges',
      '--host', dbConfig.host,
      '--port', dbConfig.port,
      '--username', dbConfig.user,
      '--dbname', dbConfig.database,
      '--file', outputPath,
    ];

    log(`Running pg_dump against ${dbConfig.host}:${dbConfig.port}/${dbConfig.database}`);

    const child = spawn('pg_dump', args, {
      windowsHide: true,
      env: {
        ...process.env,
        PGPASSWORD: dbConfig.password,
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    child.on('error', (error) => {
      reject(new Error(`pg_dump spawn failed: ${error.message}`));
    });
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`pg_dump exited with code=${code ?? 'null'} signal=${signal ?? 'null'}`));
      }
    });
  });
}

function buildS3Client() {
  const region = process.env.STORAGE_REGION ?? 'us-east-1';
  const endpoint = process.env.STORAGE_ENDPOINT;
  const useSsl = (() => {
    const raw = process.env.STORAGE_USE_SSL;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    // Default: SSL on unless endpoint begins with http://
    return endpoint ? endpoint.startsWith('https://') : true;
  })();

  return new S3Client({
    region,
    endpoint: endpoint || undefined,
    forcePathStyle: s3PathStyle(process.env.STORAGE_FORCE_PATH_STYLE, Boolean(endpoint)),
    credentials: {
      accessKeyId: requireEnv('STORAGE_ACCESS_KEY'),
      secretAccessKey: requireEnv('STORAGE_SECRET_KEY'),
    },
    tls: useSsl,
  });
}

async function uploadToS3(s3, bucket, key, filePath) {
  const fileStat = await stat(filePath);
  log(`Uploading ${filePath} (${fileStat.size} bytes) -> s3://${bucket}/${key}`);

  const body = createReadStream(filePath);
  const uploader = new Upload({
    client: s3,
    params: {
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: 'application/x-postgres-dump',
      Metadata: {
        'sc-created-at': new Date().toISOString(),
        'sc-source': 'sc-backup.mjs',
      },
    },
    queueSize: 4,
    partSize: 16 * 1024 * 1024,
    leavePartsOnError: false,
  });

  uploader.on('httpUploadProgress', (progress) => {
    if (progress.loaded !== undefined && progress.total !== undefined) {
      const pct = ((progress.loaded / progress.total) * 100).toFixed(1);
      log(`upload progress: ${pct}% (${progress.loaded}/${progress.total})`);
    }
  });

  await uploader.done();
  log(`Upload complete: s3://${bucket}/${key}`);
}

async function pruneOldBackups(s3, bucket, prefix, retentionDays) {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  log(`Pruning objects under s3://${bucket}/${prefix} older than ${cutoff.toISOString()}`);

  let continuationToken;
  let deletedCount = 0;
  let scannedCount = 0;

  do {
    const listResp = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );

    const objects = listResp.Contents ?? [];
    scannedCount += objects.length;

    for (const obj of objects) {
      if (!obj.Key || !obj.LastModified) continue;
      if (obj.LastModified < cutoff) {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: obj.Key }));
        log(`deleted: ${obj.Key} (age ${Math.floor((Date.now() - obj.LastModified.getTime()) / 86400000)}d)`);
        deletedCount += 1;
      }
    }

    continuationToken = listResp.IsTruncated ? listResp.NextContinuationToken : undefined;
  } while (continuationToken);

  log(`Prune done: scanned=${scannedCount} deleted=${deletedCount}`);
}

async function findLatestBackupKey(s3, bucket, prefix) {
  let continuationToken;
  /** @type {{ key: string, lastModified: Date, size: number } | null} */
  let latest = null;
  let scanned = 0;

  do {
    const listResp = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );

    const objects = listResp.Contents ?? [];
    scanned += objects.length;

    for (const obj of objects) {
      if (!obj.Key || !obj.LastModified) continue;
      // Only consider .dump files — defensive in case the prefix is
      // shared with other artefacts (compose logs, manifests, etc).
      if (!obj.Key.endsWith('.dump')) continue;
      if (latest === null || obj.LastModified > latest.lastModified) {
        latest = {
          key: obj.Key,
          lastModified: obj.LastModified,
          size: obj.Size ?? 0,
        };
      }
    }

    continuationToken = listResp.IsTruncated ? listResp.NextContinuationToken : undefined;
  } while (continuationToken);

  log(`Scanned ${scanned} objects under s3://${bucket}/${prefix}`);
  return latest;
}

async function downloadObject(s3, bucket, key, destPath) {
  log(`Downloading s3://${bucket}/${key} -> ${destPath}`);
  const resp = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const body = resp.Body;
  if (!body) {
    throw new Error(`S3 GetObject returned no body for ${key}`);
  }
  // SDK v3 returns either a Node Readable (in node) or a web-stream
  // (in browser). In node we always get a Readable, but use Readable.from
  // defensively if not — pipeline accepts both.
  const stream = body instanceof Readable ? body : Readable.from(body);
  await pipeline(stream, createWriteStream(destPath));
}

/**
 * Validates a dump file by listing its TOC. `pg_restore -l` reads the
 * dump header + table-of-contents, exits non-zero on a corrupted file,
 * and never connects to a database. The output is one line per object —
 * we parse it to return the count for the operator log.
 */
function listDumpToc(dumpPath) {
  const result = spawnSync('pg_restore', ['--list', dumpPath], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    throw new Error(`pg_restore spawn failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim();
    throw new Error(
      `pg_restore --list exited with code=${result.status} signal=${result.signal ?? 'null'}\n${stderr}`,
    );
  }
  const lines = (result.stdout || '').split(/\r?\n/);
  // pg_restore -l output: comment lines start with ';' or are empty.
  // Each TOC entry is "<id>; <tag> <type> ..."; counting non-comment
  // non-empty lines gives the object count.
  let objectCount = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.startsWith(';')) continue;
    objectCount += 1;
  }
  return objectCount;
}

/**
 * Runs `pg_restore --schema-only` against the verify database. This
 * applies only schema (CREATE TABLE, indexes, constraints) — no row
 * data — which is enough to prove the dump is restorable without
 * burning the wall time of a full data restore. Errors out fast on a
 * corrupt dump.
 *
 * We do NOT use --clean here because the verify DB is expected to be
 * fresh-and-empty; --clean would issue DROPs that error on an empty DB.
 */
async function runPgRestoreSchemaOnly(dbConfig, dumpPath) {
  return new Promise((resolve, reject) => {
    const args = [
      '--schema-only',
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      '--host', dbConfig.host,
      '--port', dbConfig.port,
      '--username', dbConfig.user,
      '--dbname', dbConfig.database,
      dumpPath,
    ];

    log(
      `Running pg_restore --schema-only against ${dbConfig.host}:${dbConfig.port}/${dbConfig.database}`,
    );

    const child = spawn('pg_restore', args, {
      windowsHide: true,
      env: {
        ...process.env,
        PGPASSWORD: dbConfig.password,
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    child.on('error', (error) => {
      reject(new Error(`pg_restore spawn failed: ${error.message}`));
    });
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `pg_restore --schema-only exited with code=${code ?? 'null'} signal=${signal ?? 'null'}`,
          ),
        );
      }
    });
  });
}

/**
 * Verify-mode entry point. Exposed for unit tests so they can drive
 * the script with a controlled env without spawning a child node.
 *
 * Returns the exit code rather than calling process.exit — the test
 * asserts on the return value, the CLI wrapper translates it.
 */
export async function runVerify({
  env = process.env,
  logger = { log, error: logError },
} = {}) {
  const verifyDbUrl = env.BACKUP_VERIFY_DATABASE_URL;
  if (typeof verifyDbUrl !== 'string' || verifyDbUrl.trim().length === 0) {
    logger.log(
      'skipping verify — BACKUP_VERIFY_DATABASE_URL not set (this is a no-op in CI / dev).',
    );
    return 0;
  }

  // Required for finding + downloading the most recent backup.
  const requiredS3Vars = ['BACKUP_S3_BUCKET', 'STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY'];
  const missing = requiredS3Vars.filter((name) => {
    const value = env[name];
    return typeof value !== 'string' || value.trim().length === 0;
  });
  if (missing.length > 0) {
    logger.error(
      'verify pre-flight failed — missing env: ' + missing.join(', '),
    );
    return 2;
  }

  // We need to point buildS3Client at `env`, but it reads
  // process.env directly. Patch process.env entries before the call —
  // safe because the script is invoked once and exits.
  for (const key of [
    'BACKUP_S3_BUCKET',
    'STORAGE_ACCESS_KEY',
    'STORAGE_SECRET_KEY',
    'STORAGE_ENDPOINT',
    'STORAGE_REGION',
    'STORAGE_USE_SSL',
    'STORAGE_FORCE_PATH_STYLE',
    'BACKUP_S3_PREFIX',
  ]) {
    if (typeof env[key] === 'string' && env !== process.env) {
      process.env[key] = env[key];
    }
  }

  const bucket = env.BACKUP_S3_BUCKET;
  const prefixRaw = env.BACKUP_S3_PREFIX ?? 'backups/postgres/';
  const prefix = prefixRaw.endsWith('/') ? prefixRaw : `${prefixRaw}/`;

  const verifyConfig = parseDatabaseUrl(verifyDbUrl);
  const s3 = buildS3Client();
  const tmpDir = await mkdtemp(join(tmpdir(), 'sc-backup-verify-'));
  let exitCode = 0;

  try {
    const latest = await findLatestBackupKey(s3, bucket, prefix);
    if (latest === null) {
      logger.error(`No .dump objects found under s3://${bucket}/${prefix}`);
      return 2;
    }
    logger.log(
      `Latest backup: ${latest.key} (${latest.size} bytes, last modified ${latest.lastModified.toISOString()})`,
    );

    const localPath = join(tmpDir, 'verify.dump');
    await downloadObject(s3, bucket, latest.key, localPath);

    const objectCount = listDumpToc(localPath);
    if (objectCount <= 0) {
      logger.error(
        `pg_restore --list parsed 0 objects from ${latest.key} — dump is empty or corrupted.`,
      );
      return 1;
    }
    logger.log(`pg_restore --list parsed ${objectCount} object(s) in TOC.`);

    await runPgRestoreSchemaOnly(verifyConfig, localPath);
    logger.log(`Verify passed: ${latest.key} restored cleanly into verify DB (${objectCount} objects).`);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Verify failed: ' + err.message);
    if (err.stack) {
      process.stderr.write(err.stack + '\n');
    }
    exitCode = 1;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
    s3.destroy();
  }

  return exitCode;
}

async function runDefault() {
  const databaseUrl = requireEnv('DATABASE_URL');
  const bucket = requireEnv('BACKUP_S3_BUCKET');
  const prefixRaw = process.env.BACKUP_S3_PREFIX ?? 'backups/postgres/';
  const prefix = prefixRaw.endsWith('/') ? prefixRaw : `${prefixRaw}/`;
  const retentionDays = Number.parseInt(process.env.BACKUP_RETENTION_DAYS ?? '30', 10);

  if (!Number.isFinite(retentionDays) || retentionDays < 1) {
    throw new Error(`BACKUP_RETENTION_DAYS must be a positive integer (got ${process.env.BACKUP_RETENTION_DAYS})`);
  }

  const dbConfig = parseDatabaseUrl(databaseUrl);
  const now = new Date();
  const timestamp = formatTimestamp(now);
  const filename = `sc-${dbConfig.database}-${timestamp}.dump`;

  const tmpDir = await mkdtemp(join(tmpdir(), 'sc-backup-'));
  const dumpPath = join(tmpDir, filename);

  const s3 = buildS3Client();
  const s3Key = `${prefix}${filename}`;

  try {
    await runPgDump(dbConfig, dumpPath);
    await uploadToS3(s3, bucket, s3Key, dumpPath);
    await pruneOldBackups(s3, bucket, prefix, retentionDays);
    log('Backup completed successfully');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  s3.destroy();
}

async function main() {
  const args = process.argv.slice(2);
  const isVerify = args.includes('--verify');

  if (isVerify) {
    const code = await runVerify();
    process.exit(code);
  }

  await runDefault();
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
  main().catch((error) => {
    const err = error instanceof Error ? error : new Error(String(error));
    logError(err.message);
    if (err.stack) {
      process.stderr.write(err.stack + '\n');
    }
    process.exit(1);
  });
}

// Keep the bundler from dropping `readFile` — it's included for
// potential future restore tooling that shares this module.
void readFile;
