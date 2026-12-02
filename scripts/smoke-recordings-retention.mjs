#!/usr/bin/env node
/**
 * Vewport - recordings retention dry-run.
 *
 * Read-only operator script that connects to the configured Postgres,
 * walks every org, and reports what WOULD be evicted under the current
 * per-plan retention policy. NEVER deletes anything - mirrors the
 * `PreviewRecordingsRetentionService` SELECT logic without the DELETE
 * + S3 side-effects.
 *
 * Usage:
 *   pnpm smoke:recordings-retention
 *
 * Required env (same vars as a running api):
 *   DATABASE_URL                                 (libpq connection string)
 *   PREVIEW_RECORDING_RETENTION_FREE_DAYS        (default 7)
 *   PREVIEW_RECORDING_RETENTION_PRO_DAYS         (default 30)
 *   PREVIEW_RECORDING_RETENTION_BUSINESS_DAYS    (default 365)
 *   PREVIEW_RECORDING_RETENTION_ENTERPRISE_DAYS  (default 365)
 *
 * Exit codes:
 *   0 - completed (whether or not anything would be evicted)
 *   1 - connection / config / query failure
 *
 * The script uses `pg` directly (NOT TypeORM) so it works without
 * bootstrapping the full Nest app. Safe to run against production
 * because every statement is a SELECT - there are no DELETE / UPDATE
 * / INSERT statements anywhere in this file.
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// `pg` is a dep of `apps/api`, not the workspace root. Resolve it from
// the api's package so this script works whether it's invoked via
// `pnpm smoke:recordings-retention` (workspace cwd) or directly.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiRequire = createRequire(
  path.resolve(__dirname, '..', 'apps', 'api', 'package.json'),
);
/** @type {{ Client: new (cfg: { connectionString: string }) => import('pg').Client }} */
const { Client } = apiRequire('pg');

/**
 * Parse a positive integer env var, falling back when unset / invalid.
 *
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 */
function readInt(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * Mirror of `PreviewRecordingsRetentionService.getRetentionDaysForPlan`.
 * STARTER + PROFESSIONAL + the legacy "PRO" alias share the PRO window;
 * unknown plans fall back to FREE so the script stays read-only-safe
 * even if a new plan ships before the script is updated.
 *
 * @param {{ free: number; pro: number; business: number; enterprise: number; }} retention
 * @param {string} plan
 * @returns {number}
 */
function planRetention(retention, plan) {
  switch (plan) {
    case 'FREE':
      return retention.free;
    case 'STARTER':
    case 'PROFESSIONAL':
    case 'PRO':
      return retention.pro;
    case 'BUSINESS':
      return retention.business;
    case 'ENTERPRISE':
      return retention.enterprise;
    default:
      return retention.free;
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error(
      '[smoke:recordings-retention] DATABASE_URL is not set - export it or pass via dotenv',
    );
    process.exit(1);
  }

  const retention = {
    free: readInt('PREVIEW_RECORDING_RETENTION_FREE_DAYS', 7),
    pro: readInt('PREVIEW_RECORDING_RETENTION_PRO_DAYS', 30),
    business: readInt('PREVIEW_RECORDING_RETENTION_BUSINESS_DAYS', 365),
    enterprise: readInt('PREVIEW_RECORDING_RETENTION_ENTERPRISE_DAYS', 365),
  };

  console.log(
    '[smoke:recordings-retention] retention windows: FREE=' +
      retention.free +
      'd, PRO=' +
      retention.pro +
      'd, BUSINESS=' +
      retention.business +
      'd, ENTERPRISE=' +
      retention.enterprise +
      'd',
  );

  const client = new Client({ connectionString: url });
  try {
    await client.connect();
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    console.error('[smoke:recordings-retention] DB connect failed: ' + msg);
    process.exit(1);
  }

  try {
    const orgs = await client.query(
      'SELECT id, plan FROM organizations ORDER BY id',
    );

    console.log(
      '[smoke:recordings-retention] dry-run starting (' +
        orgs.rows.length +
        ' orgs)',
    );

    let grandTotal = 0;
    let grandBytes = 0;

    for (const org of orgs.rows) {
      const planRaw = org.plan == null ? 'FREE' : String(org.plan);
      const plan = planRaw.toUpperCase();
      const days = planRetention(retention, plan);
      const cutoff = new Date(Date.now() - days * 86_400_000);

      const result = await client.query(
        'SELECT COUNT(*)::int AS n, COALESCE(SUM(size_bytes), 0)::bigint AS total ' +
          'FROM live_preview_recordings ' +
          'WHERE organization_id = $1 AND started_at < $2',
        [org.id, cutoff],
      );

      const row = result.rows[0] ?? { n: 0, total: '0' };
      const count = Number(row.n ?? 0);
      const total = Number(row.total ?? 0);

      if (count > 0) {
        const mb = (total / (1024 * 1024)).toFixed(1);
        console.log(
          '  Org ' +
            org.id +
            ' (' +
            plan +
            ', ' +
            days +
            'd retention): would evict ' +
            count +
            ' recordings (' +
            mb +
            ' MB, cutoff ' +
            cutoff.toISOString() +
            ')',
        );
        grandTotal += count;
        grandBytes += total;
      }
    }

    const grandMb = (grandBytes / (1024 * 1024)).toFixed(1);
    console.log(
      '[smoke:recordings-retention] total: ' +
        grandTotal +
        ' recordings, ' +
        grandMb +
        ' MB across ' +
        orgs.rows.length +
        ' orgs (DRY-RUN, nothing was deleted)',
    );
    process.exit(0);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    console.error('[smoke:recordings-retention] query failed: ' + msg);
    process.exit(1);
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((err) => {
  const msg = err && err.message ? err.message : String(err);
  console.error('[smoke:recordings-retention] FATAL: ' + msg);
  process.exit(1);
});
