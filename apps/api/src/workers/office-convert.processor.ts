import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import type { EnvConfig } from '../config/app.config';
import { MEDIA_STORAGE } from './storage/media-storage.token';
import type { MediaStorage } from './storage/media-storage.interface';
import {
  OFFICE_CONVERT_QUEUE,
  type OfficeConvertJobData,
} from './office-convert.constants';
import { IDLE_TUNED_WORKER_OPTIONS } from './worker-tuning.constants';
import { OfficeConversionService } from './office-convert.service';
import { OfficeRasterizer, isMissingOfficeBinary } from './office-rasterizer';

/**
 * P1b — office/deck conversion CONSUMER (mirrors the screen-recorder posture).
 *
 * Per job: resolve the source DOCUMENT (org-scoped) → download its bytes →
 * rasterize to per-page PNGs (LibreOffice + poppler) → assemble per-page IMAGE
 * media + a Playlist of single-image Compositions → flip the source READY +
 * link the playlist.
 *
 * Registered ONLY when `OFFICE_CONVERT_WORKER_ENABLED=true` (the dedicated
 * `office-convert` compose service has LibreOffice + poppler; the api image
 * does not). When the binaries are missing the rasterize rejects, the source
 * is marked `failed`, and a single warning is logged — no retry storm.
 */
@Processor(OFFICE_CONVERT_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class OfficeConvertProcessor extends WorkerHost {
  private readonly logger = new Logger(OfficeConvertProcessor.name);
  private readonly rasterizer: OfficeRasterizer;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly conversion: OfficeConversionService,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
  ) {
    super();
    this.rasterizer = new OfficeRasterizer(config);
  }

  async process(
    job: Job<OfficeConvertJobData>,
  ): Promise<{ converted: boolean; pageCount?: number; reason?: string }> {
    const { mediaId, organizationId, uploadedByUserId, storageKey, sourceKind, deckName } =
      job.data;
    this.logger.log(
      'Processing office-convert job ' +
        String(job.id) +
        ' for media ' +
        mediaId +
        ' (' +
        sourceKind +
        ', org ' +
        organizationId +
        ')',
    );

    try {
      const source = await this.conversion.findSource(organizationId, mediaId);
      if (!source.storageKey) {
        await this.conversion.markFailed(
          organizationId,
          mediaId,
          'source has no storage key',
        );
        return { converted: false, reason: 'no-storage-key' };
      }

      const buffer = await this.storage.getObject(storageKey);
      const pages = await this.rasterizer.rasterize(buffer, sourceKind);
      if (pages.length === 0) {
        await this.conversion.markFailed(
          organizationId,
          mediaId,
          'conversion produced zero pages',
        );
        return { converted: false, reason: 'zero-pages' };
      }

      const pageSeconds = this.config.get('OFFICE_CONVERT_PAGE_SECONDS', {
        infer: true,
      });
      const result = await this.conversion.assembleDeck({
        organizationId,
        uploadedByUserId,
        sourceMediaId: mediaId,
        deckName,
        pages,
        pageSeconds,
      });
      // Author the source DOCUMENT's own thumbnail from page 1 BEFORE the
      // READY flip, so the media grid's ready-status refetch already sees it.
      // Best-effort inside the service — never fails the conversion.
      const page1 = pages[0];
      if (page1) {
        await this.conversion.writeSourceThumbnail(organizationId, source, page1);
      }
      await this.conversion.finalizeSource(
        organizationId,
        mediaId,
        result.playlistId,
      );
      this.logger.log(
        'Converted ' +
          mediaId +
          ' → ' +
          String(result.pageCount) +
          ' pages, playlist ' +
          result.playlistId,
      );
      return { converted: true, pageCount: result.pageCount };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (isMissingOfficeBinary(err)) {
        this.logger.warn(
          'LibreOffice/poppler unavailable — office-convert worker cannot run (' +
            err.message +
            ')',
        );
        await this.conversion.markFailed(
          organizationId,
          mediaId,
          'office binary missing',
        );
        return { converted: false, reason: 'binary-missing' };
      }
      this.logger.error(
        'Office conversion failed for media ' + mediaId + ': ' + err.message,
        err.stack,
      );
      await this.conversion.markFailed(organizationId, mediaId, err.message);
      throw err;
    }
  }
}
