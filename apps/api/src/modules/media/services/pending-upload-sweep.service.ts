import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import { MediaAssetStatus } from '@vewport/shared-types';
import { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import { MEDIA_STORAGE } from '../../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { enqueueMediaCleanupJob } from '../enqueue-media-cleanup-job';

/**
 * Session 6.3 / Track B — periodic sweep of abandoned presigned uploads.
 *
 * A `pending_upload` row represents a row we inserted when a user asked
 * for a presigned S3 PUT URL but never finalized (user closed the tab,
 * network died, etc.). Without this sweep the row squats on a quota slot
 * and the (possibly zero-byte) S3 object leaks.
 *
 * Mirrors `HeartbeatRetentionService`:
 *   - `OnModuleInit` arms a 1-hour `setInterval`.
 *   - `OnApplicationShutdown` clears it.
 *   - A `running` guard prevents overlapping ticks on a stalled DB.
 *   - Bounded, projected keyset batches; failed entries retain their holds.
 *   - Idempotent S3 delete must succeed before metadata can be removed.
 *
 * The 24-hour TTL comfortably exceeds the 1-hour presigned URL TTL + any
 * reasonable retry window. Age makes a row eligible for cleanup, not proof
 * that its object is absent or that an upload can never arrive later.
 */
@Injectable()
export class PendingUploadSweepService
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(PendingUploadSweepService.name);
  private sweeper: NodeJS.Timeout | null = null;
  private readonly intervalMs = 3_600_000;
  private readonly ttlMs = 24 * 60 * 60 * 1000;
  private running = false;
  // Move past failed rows without loading the entire backlog. Restarting a
  // process safely starts again from the beginning; this is not a durable lease.
  private afterId: string | null = null;

  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly sweeps: SweepCoordinatorService,
  ) {}

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'Pending-upload sweep not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    this.sweeper = setInterval(() => {
      // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs
      // this reap; siblings skip silently. Redis down → fail-open (all run).
      void this.runCoordinated();
    }, this.intervalMs);
    this.sweeper.unref?.();
    this.logger.log(
      'Pending-upload sweep armed (interval=' +
        String(this.intervalMs) +
        'ms, ttl=' +
        String(this.ttlMs) +
        'ms)',
    );
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  private async runCoordinated(): Promise<void> {
    try {
      await this.sweeps.withLeaderLock('pending-upload', this.intervalMs, () =>
        this.sweep(),
      );
    } catch {
      this.logFailure('Pending-upload sweep coordination failed');
    }
  }

  /**
   * Attempts one bounded batch of expired, unlinked pending uploads. A failed
   * origin or metadata delete retains the row and its capacity hold for retry.
   * Returns actual removed rows, not selected candidates. A fresh row lock
   * coordinates with finalization; late PUTs still need a grant lifecycle.
   */
  async sweep(): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    const cutoff = new Date(Date.now() - this.ttlMs);

    try {
      const batch = Math.min(
        this.config.get('MEDIA_CLEANUP_BATCH_SIZE', { infer: true }),
        this.config.get('MEDIA_CLEANUP_KEYS_PER_SWEEP', { infer: true }),
      );
      const findBatch = (afterId: string | null): Promise<MediaAsset[]> =>
        this.mediaRepo.find({
          select: { id: true, organizationId: true, storageKey: true },
          where: {
            status: MediaAssetStatus.PENDING_UPLOAD,
            contentId: IsNull(),
            createdAt: LessThan(cutoff),
            ...(afterId === null ? {} : { id: MoreThan(afterId) }),
          },
          order: { id: 'ASC' },
          take: batch,
        });
      let stale = await findBatch(this.afterId);
      if (stale.length === 0 && this.afterId !== null) {
        this.afterId = null;
        stale = await findBatch(null);
      }

      if (stale.length === 0) {
        return 0;
      }

      let reaped = 0;
      for (const asset of stale) {
        this.afterId = asset.id;
        // A pending_upload row is always bucket-backed; the null-guard only
        // satisfies the now-nullable column type (EMBED assets never enter
        // the pending_upload state).
        const storageKey = asset.storageKey;
        if (!storageKey) {
          this.logFailure('Pending upload has no object key; reservation retained');
          continue;
        }
        try {
          const removed = await this.mediaRepo.manager.transaction(async manager => {
            const repo = manager.getRepository(MediaAsset);
            const where = {
              id: asset.id, organizationId: asset.organizationId, storageKey,
              status: MediaAssetStatus.PENDING_UPLOAD, contentId: IsNull(), createdAt: LessThan(cutoff),
            };
            // Discovery is only a hint. Finalization takes this same row lock
            // before linking a blob; never act on the stale selected status/key.
            const current = await repo.findOne({ select: { id: true, organizationId: true, storageKey: true, fileSize: true, isSample: true }, where, lock: { mode: 'pessimistic_write' } });
            if (!current) return false;
            // Automatic expiry must preserve the entry anchoring copy status /
            // recovery. Both phases count: checkpointing changes phase without
            // creating a gap. Admission owns this same entry write fence.
            const activeCopies = await manager.getRepository(MediaCleanupJob).count({ where: {
              organizationId: current.organizationId, sourceId: current.id,
              sourceKind: In(['upload-adoption', 'upload-verified']),
            } });
            if (activeCopies > 0) return false;
            if (!Number.isSafeInteger(current.fileSize) || current.fileSize <= 0) {
              this.logFailure('Pending-upload size is unconfirmed; reservation retained');
              return false;
            }
            try {
              await this.storage.deleteObject(
                storageKey,
                AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true })),
              );
            } catch {
              this.logFailure('Pending-upload origin deletion failed; reservation retained for retry');
              return false;
            }
            // Origin absence does not prove that a previously authorized PUT
            // cannot finish later. Move ownership/charge before dropping the row.
            await enqueueMediaCleanupJob(manager, { kind: 'pending-upload', asset: current });
            const result = await repo.delete(where);
            if (result.affected !== 1) throw new Error('Pending upload retirement was not confirmed');
            return true;
          });
          if (removed) reaped++;
        } catch {
          this.logFailure('Pending-upload metadata deletion failed; reservation retained for retry');
        }
      }

      this.logger.log(
        'Pending-upload sweep reaped ' + String(reaped) + ' of ' + String(stale.length) +
          ' rows older than ' + cutoff.toISOString(),
      );
      return reaped;
    } catch {
      this.logFailure('Pending-upload sweep failed; reservations retained');
      return 0;
    } finally {
      this.running = false;
    }
  }

  private logFailure(message: string): void {
    // Provider/DB errors and their stacks can contain private filenames, signed
    // URLs or query parameters. Keep a local diagnostic stack, never the cause.
    this.logger.error(message, new Error(message).stack);
  }
}
