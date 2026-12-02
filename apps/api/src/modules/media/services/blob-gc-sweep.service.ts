import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import { MediaAssetStatus } from '@vewport/shared-types';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaContent } from '../entities/media-content.entity';
import { MediaCleanupService } from './media-cleanup.service';

/**
 * Collects orphan candidates after the established grace TTL. MediaCleanupService
 * rechecks media/plugin/install references under a content-row lock, inserts the
 * durable cleanup job and deletes the blob row in the same transaction. Object
 * deletion and required CDN purge are retried by the separate bounded worker.
 * Background scheduling and the FAILED-entry grace period retain their existing
 * behavior. New plugin leases are real RESTRICT references, not a timer-only hint.
 */
@Injectable()
export class BlobGcSweepService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(BlobGcSweepService.name);
  private sweeper: NodeJS.Timeout | null = null;
  private readonly intervalMs = 3_600_000;
  private readonly graceTtlMs = 24 * 60 * 60 * 1000;
  // FAILED-upload entries are terminal — their bytes are corrupt/incomplete and
  // are already EXCLUDED from the storage quota (StorageUsageService), so a blob
  // referenced only by FAILED entries is stored, uncharged, AND un-reclaimable
  // (its FAILED reference blocks the orphan reaper). To keep
  // "stored == billed-or-reclaimed" true (finding #16) WITHOUT silently dropping
  // a freshly-failed entry the operator might still inspect/delete, we reap
  // FAILED entries only after a generous TTL (7×24h ≫ the blob grace), which
  // turns their blobs into true orphans the standard reaper then reclaims. This
  // mirrors the pending-upload sweep. NOTE/follow-up: this reclaims the bytes; a
  // richer UX (operator-visible "retry"/"discard" on a FAILED upload) is a
  // separate product decision and intentionally out of scope here.
  private readonly failedEntryTtlMs = 7 * 24 * 60 * 60 * 1000;
  private running = false;

  constructor(
    @InjectRepository(MediaContent)
    private readonly mediaContentRepo: Repository<MediaContent>,
    @InjectRepository(MediaAsset)
    private readonly mediaAssetRepo: Repository<MediaAsset>,
    private readonly cleanup: MediaCleanupService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly sweeps: SweepCoordinatorService,
  ) {}

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'Blob-GC sweep not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    this.sweeper = setInterval(() => {
      // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs
      // this reap; siblings skip silently. Redis down → fail-open (all run).
      void this.sweeps.withLeaderLock('blob-gc', this.intervalMs, () =>
        this.sweep(),
      );
    }, this.intervalMs);
    this.sweeper.unref?.();
    this.logger.log(
      'Blob-GC sweep armed (interval=' +
        String(this.intervalMs) +
        'ms, graceTtl=' +
        String(this.graceTtlMs) +
        'ms)',
    );
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  /**
   * Reclaim every orphan blob older than the grace TTL. "Orphan" = no row in
   * `media_assets` references it via `content_id`. Returns the reaped count for
   * testability.
   */
  async sweep(): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    const cutoff = new Date(Date.now() - this.graceTtlMs);

    try {
      // Pre-pass (finding #16): reap terminally-FAILED entries past their (long)
      // TTL so their blobs become true orphans the reaper below can reclaim,
      // keeping "stored == billed-or-reclaimed" true. Deleting the ENTRY (not
      // the blob) respects the RESTRICT FK ordering naturally.
      await this.reapFailedEntries();

      // Candidate orphans = zero references AND past the grace window. The grace
      // window is judged from `last_referenced_at` (finding #5) so a blob that
      // was recently re-referenced (a dedup reuse / finalize) is never a
      // candidate within the window. The NOT EXISTS keeps the predicate in the
      // DB so we never load the whole blob table. Each candidate is re-checked
      // under a row lock below before any destructive action.
      const candidates = await this.mediaContentRepo
        .createQueryBuilder('c')
        .where('c.last_referenced_at < :cutoff', { cutoff })
        .andWhere(
          'NOT EXISTS (SELECT 1 FROM media_assets ma WHERE ma.content_id = c.id AND ma.organization_id = c.organization_id)',
        )
        .andWhere('NOT EXISTS (SELECT 1 FROM widget_plugins p WHERE p.bundle_content_id = c.id AND p.organization_id = c.organization_id)')
        .andWhere(
          'NOT EXISTS (SELECT 1 FROM widget_bundle_installs wi WHERE wi.content_id = c.id AND wi.organization_id = c.organization_id)',
        )
        .andWhere('NOT EXISTS (SELECT 1 FROM agent_media_imports ai WHERE ai.content_id = c.id AND ai.organization_id = c.organization_id)')
        .getMany();

      if (candidates.length === 0) {
        return 0;
      }

      let reaped = 0;
      for (const candidate of candidates) {
        if (await this.reapBlob(candidate.organizationId, candidate.id, cutoff)) {
          reaped += 1;
        }
      }

      if (reaped > 0) {
        this.logger.log(
          'Blob-GC sweep reaped ' + String(reaped) + ' orphan blob(s) older than ' +
            cutoff.toISOString() + ' (' + String(candidates.length) +
            ' candidate(s) inspected)',
        );
      }
      return reaped;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Blob-GC sweep failed: ' + err.message, err.stack);
      return 0;
    } finally {
      this.running = false;
    }
  }

  /**
   * Delete terminally-FAILED bytes-backed media entries past the FAILED TTL
   * (finding #16). A FAILED entry's bytes are corrupt/incomplete and uncharged,
   * yet its `content_id` reference blocks the orphan reaper — so after a generous
   * TTL we delete the entry, which (a) removes the only blocker and (b) leaves
   * the blob a true orphan the standard reaper reclaims next pass (or this one,
   * if the blob is also past its own grace). Only FAILED entries that actually
   * link a blob are reaped (EMBED/STREAM never go FAILED-with-bytes). Best-effort
   * per row; one failure logs and does not block the rest.
   */
  private async reapFailedEntries(): Promise<void> {
    const cutoff = new Date(Date.now() - this.failedEntryTtlMs);
    let failed: MediaAsset[];
    try {
      failed = await this.mediaAssetRepo
        .createQueryBuilder('ma')
        .where('ma.status = :status', { status: MediaAssetStatus.FAILED })
        .andWhere('ma.content_id IS NOT NULL')
        .andWhere('ma.updated_at < :cutoff', { cutoff })
        .getMany();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('Blob-GC: FAILED-entry scan failed: ' + err.message);
      return;
    }
    if (failed.length === 0) return;

    let reaped = 0;
    for (const entry of failed) {
      try {
        await this.mediaAssetRepo.delete({ id: entry.id, organizationId: entry.organizationId });
        reaped += 1;
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Blob-GC: failed to delete terminally-FAILED entry ' + entry.id +
            ': ' + err.message,
        );
      }
    }
    if (reaped > 0) {
      this.logger.log(
        'Blob-GC reaped ' + String(reaped) + ' terminally-FAILED entr(y/ies) ' +
          'older than ' + cutoff.toISOString() + ' (their blobs now orphaned for reclaim)',
      );
    }
  }

  /** Queue retirement under the content lock; physical deletion is a durable, bounded job. */
  private async reapBlob(orgId: string, blobId: string, cutoff: Date): Promise<boolean> {
    try {
      return await this.cleanup.queueOrphan(orgId, blobId, cutoff);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Blob-GC retirement retained for retry ' + blobId + ': ' + err.message, err.stack);
      return false;
    }
  }
}
