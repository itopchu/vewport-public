import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, type EntityManager, In, LessThanOrEqual } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import { MEDIA_STORAGE } from '../../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { MediaContent } from '../entities/media-content.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { WidgetPlugin } from '../entities/widget-plugin.entity';
import { WidgetBundleInstall } from '../entities/widget-bundle-install.entity';
import { CdnPurgeService } from '../cdn-purge.service';
import { enqueueMediaCleanupJob, retireMediaContentIfOrphan } from '../enqueue-media-cleanup-job';

const PROCESSABLE_CLEANUP_KINDS: MediaCleanupJob['sourceKind'][] = ['media-content', 'legacy-widget', 'widget-inventory', 'bundle-inventory', 'upload-copy'];

/** Durable origin/CDN work. Only the bounded system sweep enumerates across organizations. */
@Injectable()
export class MediaCleanupService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(MediaCleanupService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
    private readonly cdn: CdnPurgeService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly sweeps: SweepCoordinatorService,
  ) {}

  onModuleInit(): void {
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) return;
    const interval = this.config.get('MEDIA_CLEANUP_INTERVAL_MS', { infer: true });
    this.timer = setInterval(() => { void this.runCoordinated(interval); }, interval);
    this.timer.unref();
    void this.runCoordinated(interval);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async runCoordinated(interval: number): Promise<void> {
    try {
      await this.sweeps.withLeaderLock('media-cleanup', interval, () => this.sweep());
    } catch (error: unknown) {
      this.logError('Media cleanup sweep failed', error);
    }
  }

  /** The outbox and row retirement commit together. A failed FK/delete rolls both back. */
  async queueOrphan(orgId: string, contentId: string, cutoff?: Date): Promise<boolean> {
    const queued = await this.dataSource.transaction(manager => retireMediaContentIfOrphan(manager, orgId, contentId, cutoff));
    if (queued) this.logger.log('Queued storage retirement for content ' + contentId + ' in org ' + orgId);
    return queued;
  }

  /** Called in the same transaction that removes/replaces the legacy plugin row. */
  async queueLegacy(manager: EntityManager, plugin: WidgetPlugin): Promise<void> {
    if (plugin.objectKeys.length === 0) return;
    await enqueueMediaCleanupJob(manager, { kind: 'legacy-widget', plugin });
    this.logger.log('Queued legacy widget retirement ' + plugin.id + ' in org ' + plugin.organizationId);
  }

  /** Bounded and restartable; object keys remain durable until both deletion and purge succeed. */
  async sweep(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const batch = this.config.get('MEDIA_CLEANUP_BATCH_SIZE', { infer: true });
      await this.expireInstalls(batch);
      const candidates = await this.dataSource.getRepository(MediaCleanupJob).find({
        where: { nextAttemptAt: LessThanOrEqual(new Date()), sourceKind: In(PROCESSABLE_CLEANUP_KINDS) },
        order: { nextAttemptAt: 'ASC', id: 'ASC' }, take: batch,
      });
      let remaining = this.config.get('MEDIA_CLEANUP_KEYS_PER_SWEEP', { infer: true });
      let completed = 0;
      for (const candidate of candidates) {
        if (remaining <= 0) break;
        const allowance = remaining;
        remaining = 0; // An uncertain transaction outcome consumes its whole allowance conservatively.
        try {
          const result = await this.processJob(candidate.organizationId, candidate.id, allowance);
          remaining = allowance - result.used;
          completed += result.complete ? 1 : 0;
        } catch (error: unknown) {
          // A failed commit preserves the previous outbox checkpoint for the next pass.
          this.logError('Cleanup transaction failed for job ' + candidate.id, error);
        }
      }
      return completed;
    } finally {
      this.running = false;
    }
  }

  private async processJob(orgId: string, id: string, budget: number): Promise<{ used: number; complete: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(MediaCleanupJob);
      const job = await repo.findOne({
        where: { id, organizationId: orgId }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
      });
      if (!job || job.nextAttemptAt.getTime() > Date.now()) return { used: 0, complete: false };
      // Legacy direct PUTs are not revocable through a metadata delete, expiry
      // or a successful origin DELETE. Preserve their journal/charge until a
      // separately proved writer-retirement path exists. Recheck under the lock
      // as well as discovery so direct/stale callers cannot bypass quarantine.
      if (!PROCESSABLE_CLEANUP_KINDS.includes(job.sourceKind)) return { used: 0, complete: false };
      let plugin: WidgetPlugin | null = null;
      let blob: MediaContent | null = null;
      if (job.sourceKind === 'widget-inventory') {
        plugin = await manager.getRepository(WidgetPlugin).findOne({
          where: { id: job.sourceId, organizationId: orgId }, lock: { mode: 'pessimistic_write' },
        });
        if (!plugin || plugin.bundleContentId !== null || plugin.legacyStoredBytes !== null) {
          await repo.delete({ id, organizationId: orgId });
          return { used: 0, complete: true };
        }
        if (plugin.revision !== job.expectedRevision) {
          job.objectKeys = [...new Set(plugin.objectKeys)];
          job.inventoryBytes = 0;
          job.expectedRevision = plugin.revision;
        }
      } else if (job.sourceKind === 'bundle-inventory') {
        blob = await manager.getRepository(MediaContent).findOne({
          where: { id: job.sourceId, organizationId: orgId }, lock: { mode: 'pessimistic_write' },
        });
        if (!blob || blob.widgetBundleBytesKnown) {
          await repo.delete({ id, organizationId: orgId });
          return { used: 0, complete: true };
        }
      }
      const inventory = plugin !== null || blob !== null;
      job.objectKeys = [...new Set(job.objectKeys)];
      let used = 0;
      try {
        while (job.objectKeys.length > 0 && used < budget) {
          const key = job.objectKeys[0];
          const signal = AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true }));
          used++;
          if (inventory) {
            const head = await this.storage.headObject(key, signal);
            if (head && (!Number.isSafeInteger(head.contentLength) || head.contentLength < 0)) {
              throw new Error('Object inventory did not return a valid byte count');
            }
            job.inventoryBytes += head?.contentLength ?? 0; // Only a confirmed missing object contributes zero.
          } else {
            await this.storage.deleteObject(key, signal);
            await this.cdn.purgeRequired(key, signal);
          }
          job.objectKeys = job.objectKeys.slice(1);
        }
      } catch (error: unknown) {
        job.attempts++;
        const base = this.config.get('MEDIA_CLEANUP_RETRY_BASE_MS', { infer: true });
        const max = this.config.get('MEDIA_CLEANUP_RETRY_MAX_MS', { infer: true });
        const exponent = Math.min(job.attempts - 1, Math.ceil(Math.log2(max / base)));
        job.nextAttemptAt = new Date(Date.now() + Math.min(max, base * 2 ** exponent));
        this.logError('Storage job ' + id + ' retained for retry', error);
        await repo.save(job);
        return { used, complete: false };
      }
      if (job.objectKeys.length > 0) {
        job.nextAttemptAt = new Date();
        await repo.save(job);
        return { used, complete: false };
      }
      if (plugin) {
        plugin.legacyStoredBytes = job.inventoryBytes;
        await manager.getRepository(WidgetPlugin).save(plugin);
      }
      if (blob) {
        blob.fileSize = job.inventoryBytes;
        blob.widgetBundleBytesKnown = true;
        await manager.getRepository(MediaContent).save(blob);
      }
      await repo.delete({ id, organizationId: orgId });
      this.logger.log('Completed ' + job.sourceKind + ' job ' + id + ' in org ' + orgId);
      return { used, complete: true };
    });
  }

  private async expireInstalls(batch: number): Promise<void> {
    const candidates = await this.dataSource.getRepository(WidgetBundleInstall).find({
      where: { expiresAt: LessThanOrEqual(new Date()) }, order: { expiresAt: 'ASC', id: 'ASC' }, take: batch,
    });
    for (const candidate of candidates) {
      try {
        const contentId = await this.dataSource.transaction(async (manager) => {
          const repo = manager.getRepository(WidgetBundleInstall);
          const row = await repo.findOne({
            where: { id: candidate.id, organizationId: candidate.organizationId },
            lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
          });
          if (!row || row.expiresAt.getTime() > Date.now()) return null;
          await repo.delete({ id: row.id, organizationId: row.organizationId });
          this.logger.log('Expired widget install ' + row.id + ' in org ' + row.organizationId);
          return row.contentId;
        });
        if (contentId) await this.queueOrphan(candidate.organizationId, contentId);
      } catch (error: unknown) {
        this.logError('Could not expire widget install ' + candidate.id, error);
      }
    }
  }

  private logError(message: string, error: unknown): void {
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error(message + ': ' + err.message, err.stack);
  }
}
