import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import sharp from 'sharp';
import { Repository } from 'typeorm';
import {
  CompositionStatus,
  ImportSource,
  MediaAssetStatus,
  MediaType,
  TransitionType,
  type Placement,
  type PlacementFitMode,
} from '@vewport/shared-types';
import { MediaAsset } from '../modules/media/entities/media-asset.entity';
import { MediaContent } from '../modules/media/entities/media-content.entity';
import { Composition } from '../modules/compositions/entities/composition.entity';
import { Playlist } from '../modules/playlists/entities/playlist.entity';
import { PlaylistItem } from '../modules/playlists/entities/playlist-item.entity';
import {
  thumbnailKeyForContentId,
  thumbnailKeyForMediaId,
} from '../modules/media/media-keys';
import { MEDIA_STORAGE } from './storage/media-storage.token';
import type { MediaStorage } from './storage/media-storage.interface';
import {
  MEDIA_THUMBNAIL_JPEG_QUALITY,
  MEDIA_THUMBNAIL_TARGET_WIDTH,
} from './media.constants';
import { readPngDimensions } from './office-rasterizer';
import type { Redis } from 'ioredis';
import {
  MEDIA_STATUS_CHANNEL,
  REDIS_CLIENT,
  type MediaStatusMessage,
} from '../redis/redis.constants';

export interface AssembleDeckParams {
  organizationId: string;
  uploadedByUserId: string;
  /** The source DOCUMENT media id (used for page storage keys + import refs). */
  sourceMediaId: string;
  /** Display name for the generated playlist + page assets. */
  deckName: string;
  /** Ordered per-page PNG buffers from the rasterizer. */
  pages: Buffer[];
  /** Per-page on-screen duration (seconds). */
  pageSeconds: number;
}

export interface AssembleDeckResult {
  playlistId: string;
  pageCount: number;
}

const FIT_CONTAIN: PlacementFitMode = 'contain';

/**
 * P1b — DB-side assembly of a converted deck. Pure of any headless binary (it
 * receives the already-rasterized page buffers), so it is fully unit-testable
 * with repo + storage mocks. Builds, per uploaded `.pptx`/`.pdf`:
 *
 *   - one IMAGE MediaAsset per page (importSource OFFICE, importRef
 *     `<sourceMediaId>:<pageIndex>`),
 *   - one single-image Composition per page (full-bleed `contain` placement),
 *   - one Playlist ordering those compositions at `pageSeconds` each.
 *
 * Tenant isolation: every row carries the caller's `organizationId`; the
 * source media is resolved org-scoped via {@link findSource}.
 */
@Injectable()
export class OfficeConversionService {
  private readonly logger = new Logger(OfficeConversionService.name);

  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(MediaContent)
    private readonly mediaContentRepo: Repository<MediaContent>,
    @InjectRepository(Composition)
    private readonly compositionRepo: Repository<Composition>,
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(PlaylistItem)
    private readonly playlistItemRepo: Repository<PlaylistItem>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
  ) {}

  /** Best-effort live-dashboard notification (see MEDIA_STATUS_CHANNEL). */
  private publishStatus(
    orgId: string,
    mediaId: string,
    status: MediaStatusMessage['status'],
  ): void {
    const message: MediaStatusMessage = { orgId, mediaId, status };
    this.redis
      .publish(MEDIA_STATUS_CHANNEL, JSON.stringify(message))
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'media:status publish failed for ' + mediaId + ': ' + err.message,
        );
      });
  }

  /** Resolve the source DOCUMENT row (org-scoped). Throws 404 cross-org. */
  async findSource(orgId: string, mediaId: string): Promise<MediaAsset> {
    const asset = await this.mediaRepo.findOne({
      where: { id: mediaId, organizationId: orgId },
    });
    if (!asset) {
      throw new NotFoundException(
        'Source document ' + mediaId + ' not found in org ' + orgId,
      );
    }
    return asset;
  }

  async assembleDeck(params: AssembleDeckParams): Promise<AssembleDeckResult> {
    const { organizationId, uploadedByUserId, sourceMediaId, deckName, pages } =
      params;
    const pageSeconds = Math.max(1, Math.min(600, Math.trunc(params.pageSeconds)));

    if (pages.length === 0) {
      throw new Error('office conversion produced zero pages');
    }

    const compositionIds: string[] = [];
    for (let i = 0; i < pages.length; i += 1) {
      const buffer = pages[i] as Buffer;
      const dims = readPngDimensions(buffer) ?? { width: 1920, height: 1080 };
      const pageNo = i + 1;

      // 1) Upload the page PNG + create the IMAGE media row.
      const mediaId = randomUUID();
      const storageKey =
        'org/' +
        organizationId +
        '/office/' +
        sourceMediaId +
        '/page-' +
        String(pageNo) +
        '.png';
      const put = await this.storage.putObject(
        storageKey,
        buffer,
        'image/png',
        buffer.length,
      );
      // Content-addressed storage: each rendered page gets its own blob. The
      // checksum is namespaced per page (office:<src>:<i>) so identical slides
      // never collide on the (org, checksum) constraint and a re-run upserts the
      // same blob at the stable key. The IMAGE entry denormalizes the blob's
      // byte fields so the signer/quota/player read path is uniform.
      const pageChecksum = createHash('sha256')
        .update('office:' + sourceMediaId + ':' + String(i))
        .digest('hex');
      let pageBlob = await this.mediaContentRepo.findOne({
        where: { organizationId, checksumSha256: pageChecksum },
      });
      if (pageBlob) {
        pageBlob.storageKey = put.storageKey;
        pageBlob.mimeType = 'image/png';
        pageBlob.fileSize = buffer.length;
        pageBlob.width = dims.width;
        pageBlob.height = dims.height;
        pageBlob.status = 'ready';
        pageBlob.transcodeStatus = 'skipped';
        // Re-render of an existing page blob re-references it (finding #5):
        // restart its GC grace clock so the sweep can't reap it mid-rebuild.
        pageBlob.lastReferencedAt = new Date();
        pageBlob = await this.mediaContentRepo.save(pageBlob);
      } else {
        pageBlob = await this.mediaContentRepo.save(
          this.mediaContentRepo.create({
            id: randomUUID(),
            organizationId,
            checksumSha256: pageChecksum,
            storageKey: put.storageKey,
            mimeType: 'image/png',
            fileSize: buffer.length,
            width: dims.width,
            height: dims.height,
            duration: null,
            thumbnailUrl: null,
            renditions: [],
            hlsManifestKey: null,
            transcodeStatus: 'skipped',
            optimizedVariants: null,
            status: 'ready',
            lastReferencedAt: new Date(),
          }),
        );
      }

      const pageMedia = this.mediaRepo.create({
        id: mediaId,
        organizationId,
        fileName: deckName + ' — Page ' + String(pageNo),
        originalName: deckName + '-page-' + String(pageNo) + '.png',
        mediaType: MediaType.IMAGE,
        mimeType: 'image/png',
        fileSize: buffer.length,
        width: dims.width,
        height: dims.height,
        duration: null,
        url: put.url,
        thumbnailUrl: null,
        storageKey: put.storageKey,
        checksumSha256: pageChecksum,
        contentId: pageBlob.id,
        folderId: null,
        importSource: ImportSource.OFFICE,
        importRef: sourceMediaId + ':' + String(i),
        status: MediaAssetStatus.READY,
        uploadedByUserId,
      });
      const savedMedia = await this.mediaRepo.save(pageMedia);

      // 2) One full-bleed single-image composition per page.
      const placement: Placement = {
        id: randomUUID(),
        name: 'Slide ' + String(pageNo),
        transform: { x: 0, y: 0, w: dims.width, h: dims.height, zIndex: 0 },
        content: { kind: 'media', mediaAssetId: savedMedia.id },
        fitMode: FIT_CONTAIN,
      };
      const composition = this.compositionRepo.create({
        organizationId,
        name: deckName + ' — Page ' + String(pageNo),
        description: 'Auto-generated from ' + deckName,
        canvasW: dims.width,
        canvasH: dims.height,
        backgroundColor: null,
        placements: [placement],
        status: CompositionStatus.PUBLISHED,
        isAuto: true,
        createdById: uploadedByUserId,
      });
      const savedComposition = await this.compositionRepo.save(composition);
      compositionIds.push(savedComposition.id);
    }

    // 3) The playlist ordering the per-page compositions.
    const playlist = this.playlistRepo.create({
      organizationId,
      createdByUserId: uploadedByUserId,
      name: deckName,
      description: 'Imported deck — one slide per item',
      defaults: {
        itemDurationSeconds: pageSeconds,
        transition: { type: TransitionType.FADE, durationMs: 400 },
      },
      itemCount: compositionIds.length,
      totalDurationSeconds: compositionIds.length * pageSeconds,
    });
    const savedPlaylist = await this.playlistRepo.save(playlist);

    for (let i = 0; i < compositionIds.length; i += 1) {
      const item = this.playlistItemRepo.create({
        playlistId: savedPlaylist.id,
        compositionId: compositionIds[i],
        position: i,
        durationSecondsOverride: pageSeconds,
        transitionOverride: null,
        advance: null,
      });
      await this.playlistItemRepo.save(item);
    }

    this.logger.log(
      'Assembled deck "' +
        deckName +
        '" (' +
        String(pages.length) +
        ' pages) → playlist ' +
        savedPlaylist.id +
        ' in org ' +
        organizationId,
    );
    return { playlistId: savedPlaylist.id, pageCount: pages.length };
  }

  /**
   * Author the source DOCUMENT's thumbnail from the deck's page-1 render, so
   * the DOCUMENT row no longer lands READY without one. Downscaled to the
   * standard min(source, 640)px never-upscale JPEG spec (same as the image
   * pipeline), keyed per BLOB when the source is blob-backed (every entry
   * linking the same deck bytes shares one thumbnail object) else entry-keyed,
   * and persisted writeDerived-style: onto `media_contents` AND every linked
   * `media_assets` row, org-scoped.
   *
   * BEST-EFFORT: any failure logs a warn and leaves the source thumbnail-less
   * (the web UI falls back to its document type icon) — it never fails the
   * conversion, which already produced a perfectly usable playlist.
   */
  async writeSourceThumbnail(
    orgId: string,
    source: MediaAsset,
    page1: Buffer,
  ): Promise<void> {
    try {
      const thumb = await sharp(page1)
        .resize({ width: MEDIA_THUMBNAIL_TARGET_WIDTH, withoutEnlargement: true })
        .jpeg({ quality: MEDIA_THUMBNAIL_JPEG_QUALITY, progressive: true })
        .toBuffer();
      const thumbKey = source.contentId
        ? thumbnailKeyForContentId(source.contentId)
        : thumbnailKeyForMediaId(source.id);
      const put = await this.storage.putObject(
        thumbKey,
        thumb,
        'image/jpeg',
        thumb.length,
      );
      if (source.contentId) {
        await this.mediaContentRepo.update(
          { id: source.contentId, organizationId: orgId },
          { thumbnailUrl: put.url },
        );
        await this.mediaRepo.update(
          { contentId: source.contentId, organizationId: orgId },
          { thumbnailUrl: put.url },
        );
      } else {
        await this.mediaRepo.update(
          { id: source.id, organizationId: orgId },
          { thumbnailUrl: put.url },
        );
      }
      this.logger.log(
        'Authored page-1 thumbnail for office source ' + source.id +
          ' (' + thumbKey + ') in org ' + orgId,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Could not author office source thumbnail for ' + source.id + ': ' +
          err.message,
      );
    }
  }

  /** Flip the source DOCUMENT to READY + link its generated playlist. */
  async finalizeSource(
    orgId: string,
    mediaId: string,
    playlistId: string,
  ): Promise<void> {
    await this.mediaRepo.update(
      { id: mediaId, organizationId: orgId },
      { status: MediaAssetStatus.READY, derivedPlaylistId: playlistId },
    );
    this.publishStatus(orgId, mediaId, 'ready');
  }

  /** Mark the source DOCUMENT failed without throwing. */
  async markFailed(orgId: string, mediaId: string, reason: string): Promise<void> {
    try {
      await this.mediaRepo.update(
        { id: mediaId, organizationId: orgId },
        { status: MediaAssetStatus.FAILED },
      );
      this.publishStatus(orgId, mediaId, 'failed');
      this.logger.warn(
        'Office conversion failed for media ' + mediaId + ': ' + reason,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Could not mark office source ' + mediaId + ' failed: ' + err.message,
      );
    }
  }
}
