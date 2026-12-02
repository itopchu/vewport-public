import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import sharp from 'sharp';
import { Repository } from 'typeorm';
import { Composition } from '../modules/compositions/entities/composition.entity';
import { Design } from '../modules/designs/entities/design.entity';
import { VideoWall } from '../modules/video-walls/entities/video-wall.entity';
import {
  THUMBNAIL_JPEG_QUALITY,
  THUMBNAIL_QUEUE,
  THUMBNAIL_TARGET_WIDTH,
  normalizeThumbnailJobData,
  type ThumbnailEntityKind,
  type ThumbnailJobData,
} from './thumbnail.constants';
import { THUMBNAIL_STORAGE } from './storage/thumbnail-storage.token';
import type { ThumbnailStorage } from './storage/thumbnail-storage.interface';
import { IDLE_TUNED_WORKER_OPTIONS } from './worker-tuning.constants';

/**
 * Consumes `thumbnail-gen` jobs enqueued from the
 * `POST /:id/thumbnail` endpoints of designs, compositions, and video walls.
 *
 * Pipeline: base64 PNG bytes → Sharp resize (640px wide) → JPEG q=72
 * progressive → `ThumbnailStorage.put` → UPDATE `<entity>.thumbnail_url`.
 * The target table is chosen by `entityKind` (design / composition /
 * videowall). Legacy design-only payloads are folded into
 * `{ entityKind: 'design' }` by {@link normalizeThumbnailJobData}.
 *
 * Retries/backoff are configured on the producer side when `add()` is called,
 * so this processor stays pure (fail loud, let BullMQ re-enqueue).
 */
@Processor(THUMBNAIL_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class ThumbnailProcessor extends WorkerHost {
  private readonly logger = new Logger(ThumbnailProcessor.name);

  constructor(
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(Composition)
    private readonly compositionRepo: Repository<Composition>,
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    @Inject(THUMBNAIL_STORAGE)
    private readonly storage: ThumbnailStorage,
  ) {
    super();
  }

  async process(
    job: Job<ThumbnailJobData>,
  ): Promise<{ thumbnailUrl: string }> {
    const { entityKind, entityId, organizationId, pngBytesBase64 } =
      normalizeThumbnailJobData(job.data);
    this.logger.log(
      'Processing thumbnail job ' +
        String(job.id) +
        ' for ' +
        entityKind +
        ' ' +
        entityId,
    );

    // Confirm the target row still exists (and belongs to the org) before
    // spending CPU on the resize. A row deleted between enqueue and dequeue
    // is dropped silently — BullMQ should not retry a vanished entity.
    const exists = await this.entityExists(entityKind, entityId, organizationId);
    if (!exists) {
      this.logger.warn(
        entityKind +
          ' ' +
          entityId +
          ' not found for thumbnail job; dropping',
      );
      return { thumbnailUrl: '' };
    }

    const inputBuffer = Buffer.from(pngBytesBase64, 'base64');
    const optimized = await sharp(inputBuffer)
      .resize({ width: THUMBNAIL_TARGET_WIDTH, withoutEnlargement: true })
      .jpeg({ quality: THUMBNAIL_JPEG_QUALITY, progressive: true })
      .toBuffer();

    const url = await this.storage.put(
      entityId,
      optimized,
      'image/jpeg',
      entityKind,
    );

    await this.updateThumbnailUrl(entityKind, entityId, organizationId, url);

    this.logger.log(
      'Thumbnail persisted for ' +
        entityKind +
        ' ' +
        entityId +
        ' -> ' +
        url +
        ' (' +
        String(optimized.length) +
        ' bytes)',
    );
    return { thumbnailUrl: url };
  }

  /** Tenant-scoped existence check for the target entity. */
  private async entityExists(
    kind: ThumbnailEntityKind,
    id: string,
    organizationId: string,
  ): Promise<boolean> {
    switch (kind) {
      case 'design':
        return (
          (await this.designRepo.count({ where: { id, organizationId } })) > 0
        );
      case 'composition':
        return (
          (await this.compositionRepo.count({
            where: { id, organizationId },
          })) > 0
        );
      case 'videowall':
        return (
          (await this.videoWallRepo.count({
            where: { id, organizationId },
          })) > 0
        );
      default: {
        const exhaustive: never = kind;
        throw new Error('Unhandled thumbnail entity kind: ' + String(exhaustive));
      }
    }
  }

  /** Stamp `thumbnail_url` on the right table, tenant-scoped. */
  private async updateThumbnailUrl(
    kind: ThumbnailEntityKind,
    id: string,
    organizationId: string,
    url: string,
  ): Promise<void> {
    switch (kind) {
      case 'design':
        await this.designRepo.update(
          { id, organizationId },
          { thumbnailUrl: url },
        );
        return;
      case 'composition':
        await this.compositionRepo.update(
          { id, organizationId },
          { thumbnailUrl: url },
        );
        return;
      case 'videowall':
        await this.videoWallRepo.update(
          { id, organizationId },
          { thumbnailUrl: url },
        );
        return;
      default: {
        const exhaustive: never = kind;
        throw new Error('Unhandled thumbnail entity kind: ' + String(exhaustive));
      }
    }
  }
}
