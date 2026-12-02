import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { DataSource, LessThanOrEqual } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { REDIS_CLIENT } from '../../../redis/redis.constants';
import { createBoundedRedisDuplicate } from '../../../redis/bounded-redis.util';
import { closeRedisConnection } from '../../../redis/close-redis-connection.util';
import { MEDIA_QUEUE, mediaProcessJobId, type MediaJobData } from '../../../workers/media.constants';
import { Organization } from '../../organizations/entities/organization.entity';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaContent } from '../entities/media-content.entity';
import { MediaProcessingDispatch } from '../entities/media-processing-dispatch.entity';

type DeliveryResult = 'enqueued' | 'active' | 'job-failed' | 'job-conflict' | 'completion-unconfirmed';
interface DispatchPlan { orgId: string; contentId: string; token: string; data: MediaJobData }

/** SQL owns delivery through queue loss/restart; BullMQ owns the processing job. */
@Injectable()
export class MediaProcessingDispatchService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(MediaProcessingDispatchService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopping = false;
  private activeClient: Redis | null = null;

  constructor(private readonly source: DataSource, private readonly config: ConfigService<EnvConfig, true>,
    @InjectQueue(MEDIA_QUEUE) private readonly mediaQueue: Queue<MediaJobData>, @Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  onModuleInit(): void {
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) return;
    const tick = (): void => { void this.sweep().catch(() => this.logFailure('Processing delivery sweep failed')); };
    this.timer = setInterval(tick, this.config.get('MEDIA_DISPATCH_INTERVAL_MS', { infer: true }));
    this.timer.unref(); tick();
  }
  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.activeClient) {
      try { await closeRedisConnection(this.activeClient, this.config.get('MEDIA_DISPATCH_IO_TIMEOUT_MS', { infer: true })); }
      catch { this.logFailure('Processing delivery shutdown closure was not confirmed'); throw new Error('Processing delivery shutdown closure was not confirmed'); }
    }
  }

  async sweep(): Promise<number> {
    if (this.running || this.stopping) return 0;
    this.running = true;
    try {
      // Only this bounded system discovery spans organizations. Every claimed
      // row and related lookup below carries its original organizationId.
      const rows = await this.source.getRepository(MediaProcessingDispatch).find({
        where: { nextAttemptAt: LessThanOrEqual(new Date()) }, order: { nextAttemptAt: 'ASC', contentId: 'ASC' },
        take: this.config.get('MEDIA_DISPATCH_BATCH_SIZE', { infer: true }),
      });
      let dispatched = 0;
      for (const row of rows) {
        if (this.stopping) break;
        try {
          const plan = await this.claim(row.organizationId, row.contentId);
          if (!plan) continue;
          dispatched++;
          let outcome: DeliveryResult | 'queue-unavailable';
          try { outcome = await this.publish(plan.data); }
          catch { outcome = 'queue-unavailable'; this.logFailure('Processing queue delivery unavailable; durable intent retained'); }
          await this.settle(plan, outcome);
        } catch { this.logFailure('Processing delivery checkpoint unavailable; original SQL intent retained'); }
      }
      return dispatched;
    } finally { this.running = false; }
  }

  private async claim(orgId: string, contentId: string): Promise<DispatchPlan | null> {
    return this.source.transaction(async manager => {
      const repo = manager.getRepository(MediaProcessingDispatch), row = await repo.findOne({
        where: { organizationId: orgId, contentId }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
      });
      if (!row || row.nextAttemptAt.getTime() > Date.now()) return null;
      const org = await manager.getRepository(Organization).findOne({ where: { id: orgId } });
      const blob = await manager.getRepository(MediaContent).findOne({ where: { id: contentId, organizationId: orgId } });
      const interval = this.config.get('MEDIA_DISPATCH_INTERVAL_MS', { infer: true });
      if (blob && (blob.status === 'ready' || blob.status === 'failed' || blob.isImmutable)) {
        await repo.delete({ organizationId: orgId, contentId });
        this.logger.log('Retired terminal processing delivery for content ' + contentId + ' in org ' + orgId); return null;
      }
      if (!org || !blob || blob.status !== 'processing' || !blob.sourceSha256 || !/^[a-f0-9]{64}$/.test(blob.sourceSha256) || !blob.storageKey.startsWith('protected/' + orgId + '/')) {
        row.state = 'blocked'; row.lastReason = 'content-invalid'; row.attemptToken = null;
      } else if (!org.suspendedAt && row.state !== 'blocked' && row.attempts < this.config.get('MEDIA_DISPATCH_MAX_ATTEMPTS', { infer: true })) {
        const asset = await manager.getRepository(MediaAsset).findOne({ where: { organizationId: orgId, contentId }, order: { id: 'ASC' } });
        if (!asset) {
          await repo.delete({ organizationId: orgId, contentId });
          this.logger.log('Retired unreferenced processing delivery for content ' + contentId + ' in org ' + orgId); return null;
        }
        row.attempts++; row.attemptToken = randomUUID();
        row.nextAttemptAt = new Date(Date.now() + interval + 2 * this.config.get('MEDIA_DISPATCH_IO_TIMEOUT_MS', { infer: true }));
        await repo.save(row); // Commit the exact attempt BEFORE any Redis I/O.
        this.logger.log('Claimed processing delivery for content ' + contentId + ' in org ' + orgId);
        return { orgId, contentId, token: row.attemptToken, data: { mediaId: asset.id, contentId, organizationId: orgId, mimeType: blob.mimeType, storageKey: blob.storageKey } };
      } else if (!org.suspendedAt && row.state !== 'blocked') {
        row.state = 'blocked'; row.lastReason = 'queue-unavailable'; row.attemptToken = null;
      }
      row.nextAttemptAt = new Date(Date.now() + interval);
      await repo.save(row);
      this.logger.log('Deferred processing delivery for content ' + contentId + ' in org ' + orgId); return null;
    });
  }

  private async settle(plan: DispatchPlan, result: DeliveryResult | 'queue-unavailable'): Promise<void> {
    await this.source.transaction(async manager => {
      const repo = manager.getRepository(MediaProcessingDispatch), row = await repo.findOne({
        where: { organizationId: plan.orgId, contentId: plan.contentId }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
      });
      if (!row || row.attemptToken !== plan.token) return; // A late ACK cannot settle another attempt.
      row.attemptToken = null;
      if (result === 'enqueued' || result === 'active') {
        row.state = 'awaiting-worker'; row.lastReason = null;
        if (result === 'active') row.attempts = Math.max(0, row.attempts - 1); // No new job was admitted.
        row.nextAttemptAt = new Date(Date.now() + this.config.get('MEDIA_DISPATCH_INTERVAL_MS', { infer: true }));
      } else {
        row.lastReason = result;
        row.state = result !== 'queue-unavailable' || row.attempts >= this.config.get('MEDIA_DISPATCH_MAX_ATTEMPTS', { infer: true }) ? 'blocked' : 'pending';
        const delay = Math.min(this.config.get('MEDIA_DISPATCH_RETRY_MAX_MS', { infer: true }), this.config.get('MEDIA_DISPATCH_RETRY_BASE_MS', { infer: true }) * 2 ** Math.min(20, row.attempts - 1));
        row.nextAttemptAt = new Date(Date.now() + delay);
      }
      await repo.save(row);
      this.logger.log('Processing delivery ' + row.state + ' for content ' + plan.contentId + ' in org ' + plan.orgId);
    });
  }

  protected openQueue(client: Redis): Queue<MediaJobData> {
    return new Queue<MediaJobData>(MEDIA_QUEUE, { connection: client, prefix: this.mediaQueue.opts.prefix,
      defaultJobOptions: this.mediaQueue.defaultJobOptions, skipWaitingForReady: true, skipVersionCheck: true, skipMetasUpdate: true });
  }

  private async publish(data: MediaJobData): Promise<DeliveryResult> {
    const timeout = this.config.get('MEDIA_DISPATCH_IO_TIMEOUT_MS', { infer: true });
    const client = createBoundedRedisDuplicate(this.redis, 'vewport-media-dispatch', true, timeout);
    this.activeClient = client;
    client.on('error', () => this.logFailure('Processing delivery Redis connection failed'));
    let queue: Queue<MediaJobData> | undefined, timer: NodeJS.Timeout | undefined;
    let outcome: DeliveryResult | undefined, failed = false, closed = false;
    try {
      const work = async (): Promise<DeliveryResult> => {
        if (client.status === 'wait') await client.connect();
        if (client.status !== 'ready' || this.stopping) throw new Error('Processing delivery connection unavailable');
        queue = this.openQueue(client); queue.on('error', () => this.logFailure('Processing delivery queue connection failed'));
        const existing = await queue.getJob(mediaProcessJobId(data.contentId ?? data.mediaId));
        if (existing) {
          if (existing.name !== 'process' || existing.data.contentId !== data.contentId || existing.data.organizationId !== data.organizationId || existing.data.storageKey !== data.storageKey || existing.data.mimeType !== data.mimeType) return 'job-conflict';
          const state = await existing.getState();
          if (state === 'failed') return 'job-failed';
          if (state === 'completed') return 'completion-unconfirmed';
          if (state !== 'unknown') return 'active';
        }
        if (this.stopping || client.status !== 'ready') throw new Error('Processing delivery was disposed before enqueue');
        await queue.add('process', data, { jobId: mediaProcessJobId(data.contentId ?? data.mediaId) }); return 'enqueued';
      };
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { client.disconnect(); reject(new Error('Processing delivery deadline exceeded')); }, timeout); timer.unref();
      });
      outcome = await Promise.race([work(), deadline]);
    } catch {
      failed = true;
    } finally {
      if (timer) clearTimeout(timer);
      try {
        await closeRedisConnection(client, timeout); this.activeClient = null; closed = true;
      } catch {
        this.stopping = true;
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this.logFailure('Processing delivery local closure unconfirmed; new dispatch attempts stopped');
      } finally {
        if (queue) void queue.close().catch(() => this.logFailure('Processing delivery queue close failed after connection disposal'));
      }
    }
    if (failed || !closed || outcome === undefined) throw new Error('Processing delivery outcome or local closure is unconfirmed');
    return outcome;
  }
  private logFailure(message: string): void { this.logger.error(message, new Error(message).stack); }
}
