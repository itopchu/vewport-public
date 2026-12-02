import 'reflect-metadata';
import process from 'node:process';
import { Queue } from 'bullmq';
import type { RedisOptions } from 'ioredis';
import { Brackets } from 'typeorm';
import { MediaType } from '@vewport/shared-types';
import { AppDataSource } from '../src/config/data-source';
import { MediaAsset } from '../src/modules/media/entities/media-asset.entity';
import { MEDIA_QUEUE, type MediaJobData } from '../src/workers/media.constants';

/**
 * One-time media backfill (Session 6.8 — player efficiency).
 *
 * Re-enqueues the media worker's single `process` job (thumbnail + image
 * optimizer + HLS video ladder) for assets that pre-date a capability:
 *
 *   - images, any of:
 *       a. `optimized_variants IS NULL` AND width unknown-or-≥480 — never ran
 *          through the WebP/AVIF optimizer, so the player still pulls the
 *          full-res original. (Width < 480 is skipped here: the optimizer
 *          never builds variants below the smallest rung.)
 *       b. `thumbnail_url = url` — the SEED-DATA class: onboarding/seed rows
 *          historically stamped the full-resolution original as its own
 *          "thumbnail", defeating every preview tier. The re-enqueued job
 *          overwrites `thumbnail_url` on BOTH `media_contents` and every
 *          linked `media_assets` row (MediaProcessor.writeDerived).
 *       c. `thumbnail_url IS NULL` AND `transcode_status = 'pending'` — row
 *          created but its process job was lost; re-enqueue authors the
 *          missing thumbnail (+ variants when eligible).
 *   - videos: `mediaType = video` AND `transcode_status IN (pending, failed)` —
 *     no usable HLS ladder, so the player streams the raw MP4.
 *   - audio: `thumbnail_url IS NULL` — rows that pre-date the cover-art arm
 *     (they used to fall through the unsupported-mime path). The re-enqueued
 *     job extracts embedded cover art into a real thumbnail when the file has
 *     any. CAVEAT: a file with NO embedded art stays thumbnail-less, and the DB
 *     cannot distinguish "processed, no art" from "never processed" — so those
 *     rows re-match on every run. Harmless (one ffprobe each) but noisy;
 *     scope with --org/--limit if that matters.
 *
 * Disabled (moderated) and bucket-less (embed/stream → storage_key NULL) rows
 * are always excluded.
 *
 * SAFE + IDEMPOTENT: re-enqueuing `process` regenerates the same outputs; a
 * stable per-asset jobId (`backfill-media-<id>`, no colon — BullMQ rejects
 * colons in a jobId) means a re-run de-dupes against any job still queued.
 * The job shape + queue name match MediaService exactly, so the existing prod
 * media worker drains them with no code change.
 *
 * DRY-RUN BY DEFAULT — prints what it WOULD enqueue and exits. Pass `--apply`
 * to actually enqueue. Verify the media worker (ffmpeg/sharp) is healthy first.
 *
 * Usage (inside the api container):
 *   npx ts-node scripts/backfill-media-variants.ts                 # dry run, all
 *   npx ts-node scripts/backfill-media-variants.ts --apply         # enqueue all
 *   npx ts-node scripts/backfill-media-variants.ts --kind=images --apply
 *   npx ts-node scripts/backfill-media-variants.ts --kind=audio --apply
 *   npx ts-node scripts/backfill-media-variants.ts --org=<uuid> --apply
 *   npx ts-node scripts/backfill-media-variants.ts --limit=50 --apply
 *
 * `--kind=all` (the default) covers images + videos + audio; `--kind=both` is
 * the pre-audio legacy alias for images + videos only.
 */

type Kind = 'images' | 'videos' | 'audio' | 'both' | 'all';

interface Args {
  apply: boolean;
  kind: Kind;
  org: string | null;
  limit: number | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, kind: 'all', org: null, limit: null };
  for (const raw of argv.slice(2)) {
    if (raw === '--apply') {
      args.apply = true;
    } else if (raw.startsWith('--kind=')) {
      const v = raw.slice('--kind='.length);
      if (v === 'images' || v === 'videos' || v === 'audio' || v === 'both' || v === 'all') {
        args.kind = v;
      } else {
        throw new Error('--kind must be images|videos|audio|both|all (got "' + v + '")');
      }
    } else if (raw.startsWith('--org=')) {
      args.org = raw.slice('--org='.length) || null;
    } else if (raw.startsWith('--limit=')) {
      const n = Number(raw.slice('--limit='.length));
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error('--limit must be a positive integer');
      }
      args.limit = n;
    } else {
      throw new Error('unknown argument: ' + raw);
    }
  }
  return args;
}

/**
 * Mirror of `buildRedisOptions` (src/config/redis.config.ts) using process.env
 * directly so this standalone script needs no Nest ConfigService. The BullMQ
 * default key prefix ("bull") is unchanged from the app, so jobs land on the
 * same queue the prod worker consumes.
 */
function redisOptionsFromEnv(): RedisOptions {
  const password = process.env['REDIS_PASSWORD'];
  const useTls = process.env['REDIS_TLS'] === 'true';
  return {
    host: process.env['REDIS_HOST'] ?? '127.0.0.1',
    port: Number(process.env['REDIS_PORT'] ?? '6379'),
    db: Number(process.env['REDIS_DB'] ?? '0'),
    password: password && password.length > 0 ? password : undefined,
    tls: useTls ? {} : undefined,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  };
}

async function findImageBackfill(org: string | null, limit: number | null): Promise<MediaAsset[]> {
  const qb = AppDataSource.getRepository(MediaAsset)
    .createQueryBuilder('m')
    .where('m.mediaType = :type', { type: MediaType.IMAGE })
    .andWhere('m.storageKey IS NOT NULL')
    .andWhere('m.disabledAt IS NULL')
    .andWhere(
      new Brackets((w) => {
        // (a) never optimized. The optimizer never authors variants below the
        // smallest (480px) rung; skip too-small sources here (unknown width
        // is kept — let the worker decide).
        w.where(
          'm.optimizedVariants IS NULL AND (m.width IS NULL OR m.width >= 480)',
        )
          // (b) the seed-data class: full-res original stamped as its own
          // "thumbnail" — the job re-authors + re-stamps the real one.
          .orWhere('m.thumbnailUrl = m.url')
          // (c) thumbnail never authored and the pipeline never ran.
          .orWhere(
            "m.thumbnailUrl IS NULL AND m.transcodeStatus = 'pending'",
          );
      }),
    )
    .orderBy('m.createdAt', 'ASC');
  if (org) qb.andWhere('m.organizationId = :org', { org });
  if (limit) qb.take(limit);
  return qb.getMany();
}

/**
 * Audio rows without a thumbnail: re-enqueuing runs the (new) cover-art arm,
 * which authors a real thumbnail when the file embeds artwork and leaves the
 * row thumbnail-less otherwise (idempotent either way).
 */
async function findAudioBackfill(org: string | null, limit: number | null): Promise<MediaAsset[]> {
  const qb = AppDataSource.getRepository(MediaAsset)
    .createQueryBuilder('m')
    .where('m.mediaType = :type', { type: MediaType.AUDIO })
    .andWhere('m.thumbnailUrl IS NULL')
    .andWhere('m.storageKey IS NOT NULL')
    .andWhere('m.disabledAt IS NULL')
    .orderBy('m.createdAt', 'ASC');
  if (org) qb.andWhere('m.organizationId = :org', { org });
  if (limit) qb.take(limit);
  return qb.getMany();
}

async function findVideoBackfill(org: string | null, limit: number | null): Promise<MediaAsset[]> {
  const qb = AppDataSource.getRepository(MediaAsset)
    .createQueryBuilder('m')
    .where('m.mediaType = :type', { type: MediaType.VIDEO })
    .andWhere('m.transcodeStatus IN (:...statuses)', { statuses: ['pending', 'failed'] })
    .andWhere('m.storageKey IS NOT NULL')
    .andWhere('m.disabledAt IS NULL')
    .orderBy('m.createdAt', 'ASC');
  if (org) qb.andWhere('m.organizationId = :org', { org });
  if (limit) qb.take(limit);
  return qb.getMany();
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  console.log(
    '[backfill] mode=' + (args.apply ? 'APPLY' : 'DRY-RUN') +
      ' kind=' + args.kind +
      ' org=' + (args.org ?? 'all') +
      ' limit=' + (args.limit ?? 'none'),
  );

  await AppDataSource.initialize();
  let queue: Queue<MediaJobData> | null = null;

  try {
    const wantImages = args.kind === 'images' || args.kind === 'both' || args.kind === 'all';
    const wantVideos = args.kind === 'videos' || args.kind === 'both' || args.kind === 'all';
    const wantAudio = args.kind === 'audio' || args.kind === 'all';
    const images = wantImages ? await findImageBackfill(args.org, args.limit) : [];
    const videos = wantVideos ? await findVideoBackfill(args.org, args.limit) : [];
    const audio = wantAudio ? await findAudioBackfill(args.org, args.limit) : [];

    console.log(
      '[backfill] candidates: ' + images.length + ' image(s) without variants, ' +
        videos.length + ' video(s) without an HLS ladder, ' +
        audio.length + ' audio row(s) without a thumbnail',
    );

    const targets = [...images, ...videos, ...audio];
    for (const m of targets) {
      console.log(
        '  - ' + m.mediaType + ' ' + m.id +
          ' org=' + m.organizationId +
          ' key=' + (m.storageKey ?? '(none)'),
      );
    }

    if (!args.apply) {
      console.log('[backfill] DRY-RUN — nothing enqueued. Re-run with --apply to enqueue.');
      return;
    }
    if (targets.length === 0) {
      console.log('[backfill] nothing to enqueue.');
      return;
    }

    queue = new Queue<MediaJobData>(MEDIA_QUEUE, { connection: redisOptionsFromEnv() });
    let enqueued = 0;
    for (const m of targets) {
      if (!m.storageKey) continue; // guarded by the query, narrows the type
      await queue.add(
        'process',
        {
          mediaId: m.id,
          organizationId: m.organizationId,
          mimeType: m.mimeType,
          storageKey: m.storageKey,
          // Blob-backed rows: key derived artifacts per BLOB so writeDerived
          // stamps media_contents AND every linked entry. (The processor also
          // falls back to the entry's own contentId, but be explicit.)
          ...(m.contentId ? { contentId: m.contentId } : {}),
        },
        // Stable, colon-free jobId so a re-run de-dupes against a job that is
        // still waiting (BullMQ rejects ':' in a jobId — see the alerts fix).
        { jobId: 'backfill-media-' + m.id },
      );
      enqueued += 1;
    }
    console.log('[backfill] enqueued ' + enqueued + ' process job(s) onto "' + MEDIA_QUEUE + '".');
  } finally {
    if (queue) await queue.close();
    await AppDataSource.destroy();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error('[backfill] FAILED:', error instanceof Error ? error.stack ?? error.message : error);
    process.exit(1);
  });
