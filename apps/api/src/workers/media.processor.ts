import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { spawnSync } from 'child_process';
import ffmpeg from 'fluent-ffmpeg';
import { createReadStream, promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { Repository } from 'typeorm';
import type { EnvConfig } from '../config/app.config';
import { MediaAsset } from '../modules/media/entities/media-asset.entity';
import { MediaContent } from '../modules/media/entities/media-content.entity';
import {
  hlsMasterKeyForContentId,
  hlsRungPrefixForContentId,
  hlsTokenManifestKey,
  optimizedKeyForContentId,
  thumbnailKeyForContentId,
  thumbnailKeyForMediaId,
} from '../modules/media/media-keys';
import {
  tokenizeMasterManifest,
  tokenizeVariantPlaylist,
} from '../modules/media/hls-token-manifests';
import { MediaTokenService } from '../modules/media/services/media-token.service';
import { detectFontFormat } from '../modules/media/font-magic';
import { sanitizeSvg } from './util/sanitize-svg';
import {
  MediaAssetStatus,
  OPTIMIZED_IMAGE_WIDTHS,
  type MediaRendition,
  type OptimizedImageVariants,
  type OptimizedImageWidth,
  type TranscodeStatus,
} from '@vewport/shared-types';
import {
  MEDIA_QUEUE,
  MEDIA_THUMBNAIL_JPEG_QUALITY,
  MEDIA_THUMBNAIL_TARGET_WIDTH,
  MEDIA_VIDEO_FRAME_TIMESTAMP,
  type MediaJobData,
} from './media.constants';
import { IDLE_TUNED_WORKER_OPTIONS } from './worker-tuning.constants';
import { MEDIA_STORAGE } from './storage/media-storage.token';
import type { MediaStorage } from './storage/media-storage.interface';
import type { Redis } from 'ioredis';
import {
  MEDIA_STATUS_CHANNEL,
  REDIS_CLIENT,
  type MediaStatusMessage,
} from '../redis/redis.constants';

/**
 * HLS bitrate ladder. Each rung is only authored when the source is at least
 * that tall; an 720p source produces {720p, 480p, 360p}, not {4K,1080p,...}.
 * Codec strings follow the RFC 6381 format required by `#EXT-X-STREAM-INF`.
 */
const LADDER: ReadonlyArray<LadderRung> = [
  { h: 2160, bps: 12_000_000, codec: 'avc1.640028' }, // High profile — 4K
  { h: 1080, bps: 5_000_000, codec: 'avc1.640028' },  // High profile — 1080p
  { h: 720, bps: 2_500_000, codec: 'avc1.4d401f' },  // Main profile — 720p
  { h: 480, bps: 1_200_000, codec: 'avc1.42e01e' },  // Baseline — 480p
  { h: 360, bps: 600_000, codec: 'avc1.42e01e' },    // Baseline — 360p
] as const;

interface LadderRung {
  readonly h: number;
  readonly bps: number;
  readonly codec: string;
}

interface VideoProbe {
  width: number;
  height: number;
  duration: number;
  hasAudio: boolean;
  videoCodec: string;
}

/**
 * One authored ladder rung: the rendition metadata that gets persisted, plus
 * the raw playlist text FFmpeg emitted — kept in memory so the token-manifest
 * pass (Stabilization 3.3) can rewrite it without a storage round-trip.
 */
interface AuthoredRung {
  rendition: MediaRendition;
  playlistText: string;
}

interface ThumbProbe {
  width: number | null;
  height: number | null;
  duration: number | null;
}

/**
 * Public for tests so the video-ladder spec can assert upload call shape
 * (one master.m3u8, one playlist.m3u8 + N segments per rung).
 */
export function buildMasterManifest(
  renditions: ReadonlyArray<MediaRendition>,
  hasAudio: boolean,
): string {
  const lines: string[] = ['#EXTM3U', '#EXT-X-VERSION:3'];
  for (const r of renditions) {
    const codecs = hasAudio ? r.codec + ',mp4a.40.2' : r.codec;
    lines.push(
      '#EXT-X-STREAM-INF:BANDWIDTH=' +
        String(r.bitrateKbps * 1000) +
        ',RESOLUTION=' +
        String(r.width) +
        'x' +
        String(r.height) +
        ',CODECS="' +
        codecs +
        '"',
    );
    lines.push(String(r.height) + 'p/playlist.m3u8');
  }
  return lines.join('\n') + '\n';
}

@Processor(MEDIA_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class MediaProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(MediaProcessor.name);

  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(MediaContent)
    private readonly mediaContentRepo: Repository<MediaContent>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
    // Stabilization 3.3 — token-mode edge manifests. The service owns the
    // `/m/<token>/<key>` formula (shared with the media-gateway); the worker
    // only asks it for URLs, never duplicates the crypto.
    private readonly mediaToken: MediaTokenService,
    // Phase 4.3 transcode guardrails: TRANSCODE_THREADS caps every sustained
    // HLS-rung encode. Appended LAST so the hand-rolled positional-arg specs
    // keep their construction order (same convention as MediaService).
    private readonly config: ConfigService<EnvConfig, true>,
  ) {
    super();
  }

  /**
   * Tell live dashboards the asset flipped state so the media grid updates
   * without polling. Via Redis pub/sub (DashboardGateway subscribes) —
   * best-effort, never fails the pipeline.
   */
  private publishStatus(
    organizationId: string,
    mediaId: string,
    status: MediaStatusMessage['status'],
  ): void {
    const message: MediaStatusMessage = { orgId: organizationId, mediaId, status };
    this.redis
      .publish(MEDIA_STATUS_CHANNEL, JSON.stringify(message))
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'media:status publish failed for ' + mediaId + ': ' + err.message,
        );
      });
  }

  /**
   * Startup probe — logs whether FFmpeg is available on PATH. Not fatal:
   * image + PDF thumbnail pipelines still work without it. Video transcode
   * jobs will set `transcode_status='failed'` if FFmpeg is missing.
   */
  onModuleInit(): void {
    try {
      const result = spawnSync('ffmpeg', ['-version'], {
        windowsHide: true,
        timeout: 5_000,
        maxBuffer: 64 * 1024,
      });
      if (result.status !== 0) {
        this.logger.warn(
          'FFmpeg not found on PATH — video transcode will fail. See DEPLOYMENT.md §Prerequisites.',
        );
        return;
      }
      const firstLine = result.stdout.toString().split('\n')[0] ?? '';
      this.logger.log('Media processor ready — ' + firstLine);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'FFmpeg probe crashed (' + err.message + ') — video transcode will fail.',
      );
    }
  }

  async process(job: Job<MediaJobData>): Promise<{ status: MediaAssetStatus }> {
    const { mediaId, organizationId, mimeType, storageKey, contentId } = job.data;
    this.logger.log(
      'Processing media job ' + String(job.id) + ' for ' + mediaId + ' (' + mimeType +
        (contentId ? ', blob ' + contentId : '') + ')',
    );

    const asset = await this.mediaRepo.findOne({
      where: { id: mediaId, organizationId },
    });
    if (!asset) {
      this.logger.warn('MediaAsset ' + mediaId + ' not found; dropping job');
      return { status: MediaAssetStatus.FAILED };
    }
    // Content-addressed storage: a job carries the blob id so derived artifacts
    // are keyed + persisted PER BLOB, then synced to every linked entry. The
    // contentId on the job is authoritative; fall back to the entry's own
    // contentId, then to legacy entry-keyed behaviour (no blob at all).
    const blobId = contentId ?? asset.contentId ?? null;

    // A stale job cannot redirect writes to another blob. Immutable imports
    // were fully decoded before commit and own no asynchronous derived files.
    if (contentId && asset.contentId !== contentId) {
      this.logger.warn('Dropped stale media job for asset ' + asset.id);
      return { status: asset.status };
    }
    if (blobId) {
      try {
        const blob = await this.mediaContentRepo.findOne({ where: { id: blobId, organizationId } });
        if (!blob) throw new Error('Media blob is unavailable in this organization');
        if (blob.isImmutable) {
          this.logger.warn('Refused worker rewrite of immutable media ' + asset.id);
          return { status: asset.status };
        }
      } catch (error: unknown) {
        const failure = new Error('Media authority read unavailable; no processing started');
        this.logger.error(failure.message, failure.stack);
        throw failure;
      }
    }

    try {
      if (mimeType.startsWith('video/')) {
        await this.processVideo(asset, storageKey, blobId);
      } else if (mimeType.startsWith('image/')) {
        await this.processImage(asset, storageKey, blobId);
      } else if (mimeType.startsWith('audio/')) {
        await this.processAudio(asset, storageKey, blobId);
      } else if (mimeType.startsWith('font/')) {
        await this.processFont(asset, storageKey, blobId);
      } else {
        this.logger.warn(
          'Unsupported mime ' + mimeType + ' for media ' + mediaId + '; marking ready without thumbnail',
        );
        await this.writeDerived(asset, blobId, {
          status: MediaAssetStatus.READY,
          transcodeStatus: 'skipped',
        });
      }
      this.publishStatus(organizationId, mediaId, 'ready');
      return { status: MediaAssetStatus.READY };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Media processing failed for ' + mediaId + ': ' + err.message,
        err.stack,
      );
      await this.writeDerived(asset, blobId, { status: MediaAssetStatus.FAILED });
      this.publishStatus(organizationId, mediaId, 'failed');
      // Don't rethrow — BullMQ handled retries upstream; surfacing would loop forever.
      return { status: MediaAssetStatus.FAILED };
    }
  }

  /**
   * Persist a derived-artifact patch (thumbnail / dims / ladder / variants /
   * status) for an asset's processing result.
   *
   *  - **blob-backed** (blobId set): write the canonical fields onto the
   *    `media_contents` row, then SYNC the same denormalized fields onto EVERY
   *    `media_assets` entry that links the blob — so all hard-links read the
   *    same thumbnail/ladder/variants. `media_contents.status` mirrors the
   *    entry's READY/FAILED/PROCESSING.
   *  - **legacy** (blobId null): write straight onto the single entry, exactly
   *    as the pre-RFC processor did.
   *
   * The patch uses the MediaAsset field names; the content row shares the same
   * column names for the byte-derived fields, so the same object maps to both.
   */
  private async writeDerived(
    asset: MediaAsset,
    blobId: string | null,
    patch: Partial<
      Pick<
        MediaAsset,
        | 'thumbnailUrl'
        | 'width'
        | 'height'
        | 'duration'
        | 'status'
        | 'transcodeStatus'
        | 'renditions'
        | 'hlsManifestKey'
        | 'optimizedVariants'
      >
    >,
  ): Promise<void> {
    if (blobId) {
      // Map the entry-shaped status to the blob's MediaContentStatus. Typed to
      // the byte-derived columns only (NOT Partial<MediaContent>, which carries
      // the `organization` relation that TypeORM's update() type rejects).
      const contentPatch: Partial<
        Pick<
          MediaContent,
          | 'thumbnailUrl'
          | 'width'
          | 'height'
          | 'duration'
          | 'transcodeStatus'
          | 'renditions'
          | 'hlsManifestKey'
          | 'optimizedVariants'
          | 'status'
        >
      > = {};
      if (patch.thumbnailUrl !== undefined) contentPatch.thumbnailUrl = patch.thumbnailUrl;
      if (patch.width !== undefined) contentPatch.width = patch.width;
      if (patch.height !== undefined) contentPatch.height = patch.height;
      if (patch.duration !== undefined) contentPatch.duration = patch.duration;
      if (patch.transcodeStatus !== undefined)
        contentPatch.transcodeStatus = patch.transcodeStatus;
      if (patch.renditions !== undefined) contentPatch.renditions = patch.renditions;
      if (patch.hlsManifestKey !== undefined)
        contentPatch.hlsManifestKey = patch.hlsManifestKey;
      if (patch.optimizedVariants !== undefined)
        contentPatch.optimizedVariants = patch.optimizedVariants;
      if (patch.status !== undefined) {
        contentPatch.status =
          patch.status === MediaAssetStatus.READY
            ? 'ready'
            : patch.status === MediaAssetStatus.FAILED
              ? 'failed'
              : 'processing';
      }
      if (Object.keys(contentPatch).length > 0) {
        await this.mediaContentRepo.update(
          { id: blobId, organizationId: asset.organizationId },
          contentPatch,
        );
      }
      // Sync the denormalized copy onto every entry that links this blob.
      await this.mediaRepo.update(
        { contentId: blobId, organizationId: asset.organizationId },
        patch,
      );
      return;
    }
    // Legacy: single-entry write.
    await this.mediaRepo.update(
      { id: asset.id, organizationId: asset.organizationId },
      patch,
    );
  }

  /** Thumbnail key for this job: per-blob when blob-backed, else entry-keyed. */
  private thumbnailKeyFor(asset: MediaAsset, blobId: string | null): string {
    return blobId ? thumbnailKeyForContentId(blobId) : thumbnailKeyForMediaId(asset.id);
  }

  /** Optimized-variant key: per-blob when blob-backed, else entry-keyed. */
  private optimizedKeyForJob(
    asset: MediaAsset,
    blobId: string | null,
    width: OptimizedImageWidth,
    format: 'webp' | 'avif',
  ): string {
    return blobId
      ? optimizedKeyForContentId(blobId, width, format)
      : this.optimizedKeyFor(asset.id, width, format);
  }

  /**
   * ADR 179 — validate an uploaded font container by its magic bytes and mark
   * it READY with NO thumbnail. Fonts are a parsed binary attack surface we do
   * NOT transcode: the ONLY processing is the signature gate. This arm exists
   * primarily for the PRESIGNED direct-to-S3 upload path (where the API never
   * buffered the bytes, so `MediaService.create` could not validate them
   * synchronously); the multipart path already 400s a bad container at upload.
   *
   * A signature mismatch throws — the caller's catch marks the asset FAILED
   * (and does NOT re-enqueue), so a hostile / corrupt payload never lands READY.
   */
  private async processFont(
    asset: MediaAsset,
    storageKey: string,
    blobId: string | null,
  ): Promise<void> {
    const buffer = await this.storage.getObject(storageKey);
    const detected = detectFontFormat(buffer);
    if (!detected) {
      throw new Error(
        'Font ' + asset.id + ' (' + asset.mimeType +
          ') has no valid woff2/woff/ttf/otf container signature — rejecting',
      );
    }
    await this.writeDerived(asset, blobId, {
      status: MediaAssetStatus.READY,
      transcodeStatus: 'skipped',
    });
    this.logger.log('Font ' + asset.id + ' validated (' + detected + ') — ready');
  }

  /**
   * AUDIO arm — an audio asset always lands READY; when the container embeds
   * cover art (ID3 APIC / MP4 covr / FLAC picture — ffprobe surfaces all of
   * them as a video stream inside an audio file) a real thumbnail is authored
   * from it at the standard min(source, 640)px never-upscale spec. Files with
   * NO embedded art stay thumbnail-less — the web UI renders its music-note
   * type icon; we never fabricate artwork.
   *
   * Everything ffmpeg-dependent is BEST-EFFORT and degrades exactly like the
   * video transcode path when FFmpeg is absent (see the onModuleInit probe —
   * dev api containers may not ship it): probe/extract failures log a warn and
   * the asset is still marked READY without a thumbnail. Duration is persisted
   * when the probe yields one.
   */
  private async processAudio(
    asset: MediaAsset,
    storageKey: string,
    blobId: string | null,
  ): Promise<void> {
    const inputBuffer = await this.storage.getObject(storageKey);
    const ext = this.audioExtFromMime(asset.mimeType);
    const tmpAudio = join(tmpdir(), 'vewport-audio-' + asset.id + '.' + ext);
    await fs.writeFile(tmpAudio, inputBuffer);

    const patch: Partial<
      Pick<MediaAsset, 'thumbnailUrl' | 'duration' | 'status' | 'transcodeStatus'>
    > = {
      status: MediaAssetStatus.READY,
      transcodeStatus: 'skipped',
    };
    try {
      const probe = await probeAudio(tmpAudio);
      if (probe.duration !== null && probe.duration > 0) {
        patch.duration = probe.duration;
      }
      if (probe.hasCoverArt) {
        const coverFile = 'vewport-audio-cover-' + asset.id + '.png';
        const coverPath = join(tmpdir(), coverFile);
        await extractCoverArt(tmpAudio, coverPath);
        const coverBuffer = await fs.readFile(coverPath);
        await fs.unlink(coverPath).catch(() => undefined);
        // Same thumbnail spec as the image pipeline: min(source, 640)px wide,
        // never upscaled, progressive JPEG.
        const thumb = await sharp(coverBuffer)
          .resize({ width: MEDIA_THUMBNAIL_TARGET_WIDTH, withoutEnlargement: true })
          .jpeg({ quality: MEDIA_THUMBNAIL_JPEG_QUALITY, progressive: true })
          .toBuffer();
        const thumbKey = this.thumbnailKeyFor(asset, blobId);
        const put = await this.storage.putObject(
          thumbKey,
          thumb,
          'image/jpeg',
          thumb.length,
        );
        patch.thumbnailUrl = put.url;
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Audio probe/cover-art extraction unavailable for ' + asset.id + ' (' +
          err.message + '); marking ready without thumbnail',
      );
    } finally {
      await fs.unlink(tmpAudio).catch(() => undefined);
    }

    await this.writeDerived(asset, blobId, patch);
    this.logger.log(
      'Audio ' + asset.id + ' ready' +
        (patch.thumbnailUrl !== undefined
          ? ' with cover-art thumbnail'
          : ' (no embedded cover art)'),
    );
  }

  /**
   * Temp-file extension for an audio job — ffmpeg demuxes by content, the
   * extension only helps format detection for extension-sensitive demuxers.
   */
  private audioExtFromMime(mime: string): string {
    const map: Record<string, string> = {
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/ogg': 'ogg',
      'audio/aac': 'aac',
      'audio/mp4': 'm4a',
      'audio/x-m4a': 'm4a',
      'audio/webm': 'weba',
    };
    return map[mime] ?? 'bin';
  }

  private async processImage(
    asset: MediaAsset,
    storageKey: string,
    blobId: string | null,
  ): Promise<void> {
    let inputBuffer = await this.storage.getObject(storageKey);

    // SVG hardening: strip active content (script / on* handlers / foreignObject
    // / javascript: URIs / DOCTYPE+ENTITY) from the stored original BEFORE it can
    // be served, then thumbnail from the cleaned bytes. Overwrites the object in
    // place so the served SVG is inert.
    if (asset.mimeType === 'image/svg+xml') {
      const cleaned = sanitizeSvg(inputBuffer);
      if (!cleaned.equals(inputBuffer)) {
        await this.storage.putObject(
          storageKey,
          cleaned,
          'image/svg+xml',
          cleaned.length,
        );
        this.logger.warn(
          'Sanitised active content from SVG ' + asset.id + ' before serving',
        );
        inputBuffer = cleaned;
      }
    }

    const pipeline = sharp(inputBuffer).rotate();
    const meta = await pipeline.metadata();
    // Thumbnail spec: min(source, 640)px wide — `withoutEnlargement` is the
    // never-upscale gate, so a sub-480 source gets a thumbnail at its own
    // width, never a blurrier blown-up 640. Animated sources (GIF/WebP)
    // thumbnail as their FIRST FRAME (sharp's default single-page read) —
    // a static thumb is honest for a grid.
    const thumb = await pipeline
      .resize({ width: MEDIA_THUMBNAIL_TARGET_WIDTH, withoutEnlargement: true })
      .jpeg({ quality: MEDIA_THUMBNAIL_JPEG_QUALITY, progressive: true })
      .toBuffer();

    const thumbKey = this.thumbnailKeyFor(asset, blobId);
    const put = await this.storage.putObject(thumbKey, thumb, 'image/jpeg', thumb.length);

    await this.writeDerived(asset, blobId, {
      thumbnailUrl: put.url,
      width: meta.width ?? null,
      height: meta.height ?? null,
      status: MediaAssetStatus.READY,
      transcodeStatus: 'skipped',
    });

    // Track B (Session 6.7) — author webp + avif variants at fixed widths so
    // players on small panels stop downloading 4K-natural-resolution photos.
    // Failures here are intentionally non-fatal: the asset is already READY
    // and the renderer falls back cleanly to the original `<img>` URL.
    try {
      await this.optimizeImage(asset, inputBuffer, meta, blobId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Image optimization failed for ' + asset.id + ' (' + err.message +
          '); original served as-is',
      );
    }
  }

  /**
   * Track B (Session 6.7) — emits a sparse manifest of webp + avif variants
   * for the source image at the four fixed widths in `OPTIMIZED_IMAGE_WIDTHS`.
   *
   * Skips entirely when:
   *   - the asset's mime type is not an image (defensive — the caller already
   *     gates on this, but the method is exported-shaped for future callers),
   *   - the source is an SVG: the vector original is small and scales
   *     perfectly at every rung, so raster variants only pessimize (the
   *     sanitize + raster-thumbnail steps in `processImage` still run),
   *   - the source is ANIMATED (sharp metadata `pages > 1` — GIF / animated
   *     WebP / APNG): sharp resizes the FIRST FRAME only, so a variant would
   *     silently freeze the animation on screen. The static first-frame
   *     thumbnail stays (honest for a grid); playback uses the original,
   *   - the source's natural width is < 480 px (the smallest target — never
   *     up-scale; a 320 px source served at 480 would be blurrier than the
   *     original).
   *
   * Per-format failures are isolated: if avif fails for a given width, the
   * corresponding webp variant is still recorded. Only a fully-empty
   * manifest is dropped without persisting.
   */
  private async optimizeImage(
    asset: MediaAsset,
    sourceBuffer: Buffer,
    meta: { width?: number | undefined; pages?: number | undefined },
    blobId: string | null,
  ): Promise<void> {
    if (!asset.mimeType.startsWith('image/')) {
      this.logger.debug(
        'optimizeImage: skipping non-image asset ' + asset.id +
          ' (mime=' + asset.mimeType + ')',
      );
      return;
    }
    if (asset.mimeType === 'image/svg+xml') {
      this.logger.debug(
        'optimizeImage: skipping SVG asset ' + asset.id +
          ' — vector originals need no raster variants',
      );
      return;
    }
    const pages = meta.pages ?? 1;
    if (pages > 1) {
      this.logger.debug(
        'optimizeImage: skipping animated asset ' + asset.id +
          ' (pages=' + String(pages) + ') — first-frame variants would freeze playback',
      );
      return;
    }
    const naturalWidth = meta.width ?? 0;
    if (naturalWidth < OPTIMIZED_IMAGE_WIDTHS[0]) {
      this.logger.debug(
        'optimizeImage: skipping small asset ' + asset.id +
          ' (naturalWidth=' + String(naturalWidth) + ')',
      );
      return;
    }

    const targets = OPTIMIZED_IMAGE_WIDTHS.filter((w) => w <= naturalWidth);
    const webp: Partial<Record<OptimizedImageWidth, string>> = {};
    const avif: Partial<Record<OptimizedImageWidth, string>> = {};
    let variantCount = 0;

    for (const width of targets) {
      const webpKey = this.optimizedKeyForJob(asset, blobId, width, 'webp');
      try {
        const webpBuffer = await sharp(sourceBuffer)
          .resize({ width, withoutEnlargement: true })
          .webp({ quality: 80 })
          .toBuffer();
        await this.storage.putObject(webpKey, webpBuffer, 'image/webp', webpBuffer.length);
        webp[width] = webpKey;
        variantCount++;
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'optimizeImage: webp ' + String(width) + 'w failed for ' + asset.id +
            ': ' + err.message,
        );
      }

      const avifKey = this.optimizedKeyForJob(asset, blobId, width, 'avif');
      try {
        const avifBuffer = await sharp(sourceBuffer)
          .resize({ width, withoutEnlargement: true })
          .avif({ quality: 60 })
          .toBuffer();
        await this.storage.putObject(avifKey, avifBuffer, 'image/avif', avifBuffer.length);
        avif[width] = avifKey;
        variantCount++;
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'optimizeImage: avif ' + String(width) + 'w failed for ' + asset.id +
            ': ' + err.message,
        );
      }
    }

    if (variantCount === 0) {
      this.logger.warn(
        'optimizeImage: every variant failed for ' + asset.id +
          '; not persisting an empty manifest',
      );
      return;
    }

    const variants: OptimizedImageVariants = {};
    if (Object.keys(webp).length > 0) variants.webp = webp;
    if (Object.keys(avif).length > 0) variants.avif = avif;

    await this.writeDerived(asset, blobId, { optimizedVariants: variants });
    this.logger.log(
      'Optimized image media ' + asset.id + ' (' + String(variantCount) + ' variants)',
    );
  }

  /** Object-storage key for a single optimized variant. Stable, addressable. */
  private optimizedKeyFor(
    mediaId: string,
    width: OptimizedImageWidth,
    format: 'webp' | 'avif',
  ): string {
    return 'optimized/' + mediaId + '/' + String(width) + 'w.' + format;
  }

  /**
   * Track A (Session 6.3) — end-to-end video pipeline:
   *   1. Mark transcode_status='processing'
   *   2. ffprobe source to get dims + duration + audio presence
   *   3. Author thumbnail (single-frame sharp-compatible JPEG) — kept from
   *      6.2 so downstream consumers still see a `thumbnailUrl` quickly.
   *   4. Gate: if `height < 360` or `duration <= 0`, mark `skipped` and keep
   *      raw file as the only playable source.
   *   5. For each active ladder rung, run FFmpeg → upload segments + playlist
   *   6. Write master.m3u8, persist renditions[] + hlsManifestKey.
   *   7. Mark transcode_status='succeeded' on completion, or 'failed' on
   *      any rung failure (partial renditions stay uploaded — raw file is
   *      still served as a fallback via `asset.url`).
   */
  private async processVideo(
    asset: MediaAsset,
    storageKey: string,
    blobId: string | null,
  ): Promise<void> {
    // Step 1 — mark processing.
    await this.writeDerived(asset, blobId, { transcodeStatus: 'processing' });

    const inputBuffer = await this.storage.getObject(storageKey);
    const ext = this.extFromMime(asset.mimeType) ?? 'mp4';
    const tmpVideo = join(tmpdir(), 'vewport-media-' + asset.id + '.' + ext);
    await fs.writeFile(tmpVideo, inputBuffer);

    const collected: MediaRendition[] = [];
    const authored: AuthoredRung[] = [];

    try {
      // Step 2 — probe.
      const probe = await probeVideoFull(tmpVideo);
      // Step 3 — thumbnail.
      const thumbFile = 'vewport-media-' + asset.id + '.jpg';
      const thumbDir = tmpdir();
      await extractFrame(tmpVideo, thumbDir, thumbFile);
      const thumbPath = join(thumbDir, thumbFile);
      const thumbBuffer = await fs.readFile(thumbPath);
      const thumbKey = this.thumbnailKeyFor(asset, blobId);
      const thumbPut = await this.storage.putObject(
        thumbKey,
        thumbBuffer,
        'image/jpeg',
        thumbBuffer.length,
      );
      await fs.unlink(thumbPath).catch(() => undefined);

      await this.writeDerived(asset, blobId, {
        thumbnailUrl: thumbPut.url,
        width: probe.width,
        height: probe.height,
        duration: probe.duration,
      });

      // Step 4 — skip gate.
      if (probe.height < 360 || probe.duration <= 0) {
        this.logger.warn(
          'Skipping HLS ladder for ' + asset.id +
            ' (height=' + String(probe.height) + ', duration=' + String(probe.duration) + ')',
        );
        await this.writeDerived(asset, blobId, {
          status: MediaAssetStatus.READY,
          transcodeStatus: 'skipped',
        });
        return;
      }

      // HLS artifacts are keyed by the BLOB when blob-backed (authored once per
      // content), else by the entry id (legacy).
      const hlsScopeId = blobId ?? asset.id;

      // Phase 4.3 — bound every rung encode to TRANSCODE_THREADS cores so one
      // transcode can never saturate the single prod VM and starve the
      // api/Postgres/WS latency. Rungs already run sequentially per job.
      const transcodeThreads = this.config.get('TRANSCODE_THREADS', {
        infer: true,
      });

      // Step 5 — author each active rung.
      const activeRungs = LADDER.filter((r) => r.h <= probe.height);
      for (const rung of activeRungs) {
        const authoredRung = await this.authorRung(
          hlsScopeId,
          blobId,
          tmpVideo,
          rung,
          probe,
          transcodeThreads,
        );
        authored.push(authoredRung);
        collected.push(authoredRung.rendition);
      }

      // Step 6 — master manifest.
      const masterText = buildMasterManifest(collected, probe.hasAudio);
      const masterKey = blobId
        ? hlsMasterKeyForContentId(blobId)
        : 'transcoded/' + asset.id + '/master.m3u8';
      await this.storage.putObjectStream(masterKey, masterText, 'application/vnd.apple.mpegurl');

      // Step 6.5 — Stabilization 3.3: in token mode, ALSO author the
      // edge-cacheable token twins (`master-token.m3u8` + per-rung
      // `playlist-token.m3u8`) with every child URI pre-rewritten to a
      // stable `/m/<token>/<key>` gateway URL, so players never need the
      // live API-rewrite path for this asset. Non-fatal: on failure the
      // renditions are persisted WITHOUT the `tokenPlaylistKey` marker and
      // the delivery seam falls back to the live rewrite.
      const renditionsToPersist = this.mediaToken.isEnabled()
        ? await this.authorTokenManifests(asset.id, masterKey, masterText, authored)
        : collected;

      // Step 7 — persist success.
      await this.writeDerived(asset, blobId, {
        renditions: renditionsToPersist,
        hlsManifestKey: masterKey,
        transcodeStatus: 'succeeded',
        status: MediaAssetStatus.READY,
      });
      this.logger.log(
        'HLS ladder succeeded for ' + asset.id + ' (' +
          String(collected.length) + ' renditions)',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'HLS ladder failed for ' + asset.id + ' after ' + String(collected.length) +
          ' rendition(s): ' + err.message,
        err.stack,
      );
      // Mark failed but keep any partial renditions already uploaded; raw file
      // (`asset.url`) is still the fallback playback source.
      await this.writeDerived(asset, blobId, {
        renditions: collected,
        transcodeStatus: 'failed' as TranscodeStatus,
        status: MediaAssetStatus.READY,
      });
      // Deliberately do NOT rethrow — the job handled its failure. Re-throwing
      // would trigger BullMQ retries and loop forever on pathological inputs.
    } finally {
      await fs.unlink(tmpVideo).catch(() => undefined);
    }
  }

  /**
   * Authors a single HLS rung: runs FFmpeg into a temp directory, uploads
   * every `.ts` segment + the child `playlist.m3u8`, returns the rendition
   * metadata for the master manifest.
   */
  private async authorRung(
    scopeId: string,
    blobId: string | null,
    sourcePath: string,
    rung: LadderRung,
    probe: VideoProbe,
    threads: number,
  ): Promise<AuthoredRung> {
    const rungDir = join(tmpdir(), 'sc-transcode-' + scopeId + '-' + String(rung.h) + 'p');
    await fs.mkdir(rungDir, { recursive: true });
    try {
      await runFfmpegRung(sourcePath, rungDir, rung, probe.hasAudio, threads);

      // Walk files written by ffmpeg.
      const files = await fs.readdir(rungDir);
      const segmentFiles = files.filter((f) => f.endsWith('.ts')).sort();
      const playlistFile = files.find((f) => f === 'playlist.m3u8');
      if (!playlistFile) {
        throw new Error('FFmpeg did not emit playlist.m3u8 for ' + String(rung.h) + 'p');
      }

      // Per-blob prefix when blob-backed (segments shared across hard-links),
      // else the legacy entry-id prefix.
      const keyPrefix = blobId
        ? hlsRungPrefixForContentId(blobId, rung.h)
        : 'transcoded/' + scopeId + '/' + String(rung.h) + 'p/';

      // Upload segments first — consumers reading the playlist before the
      // segments arrive would 404 otherwise.
      for (const segment of segmentFiles) {
        await this.storage.putObjectStream(
          keyPrefix + segment,
          createReadStream(join(rungDir, segment)),
          'video/mp2t',
        );
      }
      // Playlists are tiny (KBs) — read into memory so the token-manifest
      // pass (Step 6.5) can rewrite the text without a storage round-trip,
      // and upload the same string.
      const playlistText = await fs.readFile(join(rungDir, playlistFile), 'utf-8');
      await this.storage.putObjectStream(
        keyPrefix + playlistFile,
        playlistText,
        'application/vnd.apple.mpegurl',
      );

      // Width is the source width scaled to the rung's height (preserving
      // aspect). Round to an even int so downstream metadata stays valid.
      const scaledWidth = probe.width > 0 && probe.height > 0
        ? Math.max(2, Math.round((rung.h * probe.width) / probe.height / 2) * 2)
        : rung.h; // square fallback

      return {
        rendition: {
          height: rung.h,
          width: scaledWidth,
          bitrateKbps: Math.round(rung.bps / 1000),
          codec: rung.codec,
          playlistKey: keyPrefix + playlistFile,
          segmentCount: segmentFiles.length,
          durationSeconds: probe.duration,
        },
        playlistText,
      };
    } finally {
      await cleanupDir(rungDir).catch((cleanupErr: unknown) => {
        const err = cleanupErr instanceof Error ? cleanupErr : new Error(String(cleanupErr));
        this.logger.warn('Rung cleanup failed for ' + rungDir + ': ' + err.message);
      });
    }
  }

  /**
   * Stabilization 3.3 — author the TOKEN-mode twins of the HLS manifests
   * (`playlist-token.m3u8` per rung, then `master-token.m3u8`) with every
   * child URI pre-rewritten to a stable `/m/<token>/<key>` media-gateway URL
   * via {@link MediaTokenService.tokenUrl}. Token URLs are a pure function of
   * `(key, secret)`, so the twins are deterministic and safe to edge-cache
   * immutably alongside the segments.
   *
   * Upload order matters: variant twins BEFORE the master twin, so a player
   * that fetches the master can always resolve its variants. Keys derive from
   * the raw keys via {@link hlsTokenManifestKey} (no migration, collision-safe
   * — see its doc).
   *
   * ALL-OR-NOTHING marker contract: only when every twin uploaded does the
   * returned rendition list carry `tokenPlaylistKey` (the delivery seam's
   * cheap "token manifests exist" detector). Any failure logs a warn and
   * returns the renditions UNMARKED — the asset stays fully playable through
   * the live manifest-rewrite fallback, and any partially-uploaded twins are
   * unreachable (and reaped with the blob by the GC sweep's derived-key
   * cleanup).
   */
  private async authorTokenManifests(
    assetId: string,
    masterKey: string,
    masterText: string,
    authored: ReadonlyArray<AuthoredRung>,
  ): Promise<MediaRendition[]> {
    const plain = authored.map((a) => a.rendition);
    const tokenUrlFor = (key: string): string => this.mediaToken.tokenUrl(key);
    try {
      for (const { rendition, playlistText } of authored) {
        const twinKey = hlsTokenManifestKey(rendition.playlistKey);
        const twinText = tokenizeVariantPlaylist(
          playlistText,
          rendition.playlistKey,
          tokenUrlFor,
        );
        await this.storage.putObjectStream(
          twinKey,
          twinText,
          'application/vnd.apple.mpegurl',
        );
      }
      const masterTwinKey = hlsTokenManifestKey(masterKey);
      const masterTwinText = tokenizeMasterManifest(masterText, masterKey, tokenUrlFor);
      await this.storage.putObjectStream(
        masterTwinKey,
        masterTwinText,
        'application/vnd.apple.mpegurl',
      );
      this.logger.log(
        'Token HLS manifests authored for ' + assetId + ' (' +
          String(authored.length) + ' rung twins + ' + masterTwinKey + ')',
      );
      return plain.map((rendition) => ({
        ...rendition,
        tokenPlaylistKey: hlsTokenManifestKey(rendition.playlistKey),
      }));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Token HLS manifest authoring failed for ' + assetId + ' (' + err.message +
          '); asset falls back to the live manifest-rewrite path',
      );
      return plain;
    }
  }

  private extFromMime(mime: string): string | null {
    const map: Record<string, string> = {
      'video/mp4': 'mp4',
      'video/webm': 'webm',
      'video/quicktime': 'mov',
    };
    return map[mime] ?? null;
  }
}

// ────────────────────────────────────────────────────────────
// ffmpeg helpers (module-level so tests can vi.mock fluent-ffmpeg)
// ────────────────────────────────────────────────────────────

function probeVideoFull(path: string): Promise<VideoProbe> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(path, (err, data) => {
      if (err) {
        reject(err);
        return;
      }
      const videoStream = data.streams.find((s) => s.codec_type === 'video');
      const audioStream = data.streams.find((s) => s.codec_type === 'audio');
      const width = videoStream?.width ?? 0;
      const height = videoStream?.height ?? 0;
      const duration =
        typeof data.format.duration === 'number'
          ? data.format.duration
          : videoStream?.duration
            ? Number(videoStream.duration)
            : 0;
      const videoCodec = typeof videoStream?.codec_name === 'string' ? videoStream.codec_name : '';
      resolve({
        width,
        height,
        duration,
        hasAudio: audioStream !== undefined,
        videoCodec,
      });
    });
  });
}

/**
 * Internal — ffprobe-lite kept from 6.2 for callers (none remain after Track
 * A lands, but exported for test-coverage parity should the signature be
 * needed again). Retained to avoid surprising the thumbnail-only flow.
 */
export function probeVideo(path: string): Promise<ThumbProbe> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(path, (err, data) => {
      if (err) {
        reject(err);
        return;
      }
      const stream = data.streams.find((s) => s.codec_type === 'video');
      const width = stream?.width ?? null;
      const height = stream?.height ?? null;
      const duration =
        typeof data.format.duration === 'number'
          ? data.format.duration
          : stream?.duration
            ? Number(stream.duration)
            : null;
      resolve({ width, height, duration });
    });
  });
}

interface AudioProbe {
  duration: number | null;
  /**
   * True when the container carries embedded cover art. ffprobe surfaces
   * ID3 APIC / MP4 `covr` / FLAC pictures as a `video` stream (mjpeg/png,
   * usually with `disposition.attached_pic=1`) inside the audio file — an
   * audio/* upload's only possible video stream IS its artwork.
   */
  hasCoverArt: boolean;
}

function probeAudio(path: string): Promise<AudioProbe> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(path, (err, data) => {
      if (err) {
        reject(err);
        return;
      }
      const videoStream = data.streams.find((s) => s.codec_type === 'video');
      const duration =
        typeof data.format.duration === 'number' ? data.format.duration : null;
      resolve({ duration, hasCoverArt: videoStream !== undefined });
    });
  });
}

/**
 * Decode the embedded cover art (the file's first/only video stream) to a
 * single PNG frame. Decoding (rather than `-c copy`) normalizes whatever
 * codec the art uses (mjpeg/png/bmp) into bytes sharp can always read.
 */
function extractCoverArt(audioPath: string, outPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(audioPath)
      .outputOptions(['-map 0:v:0', '-frames:v 1'])
      .on('end', () => resolve())
      .on('error', (err: Error) => reject(err))
      .save(outPath);
  });
}

function extractFrame(videoPath: string, dir: string, filename: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(videoPath)
      .on('end', () => resolve())
      .on('error', (err) => reject(err))
      .screenshots({
        timestamps: [MEDIA_VIDEO_FRAME_TIMESTAMP],
        filename,
        folder: dir,
        size: String(MEDIA_THUMBNAIL_TARGET_WIDTH) + 'x?',
      });
  });
}

/**
 * Runs `ffmpeg` on the source into `tmpDir`, emitting `playlist.m3u8` + a
 * fan of `segment-NNNNN.ts` files. Audio is AAC-128 when present; otherwise
 * the rung is muted. `threads` (TRANSCODE_THREADS) bounds the encode's core
 * usage — without it, one encode saturates every core of the prod VM.
 */
function runFfmpegRung(
  sourcePath: string,
  tmpDir: string,
  rung: LadderRung,
  hasAudio: boolean,
  threads: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cmd = ffmpeg(sourcePath)
      .videoCodec('libx264')
      .videoFilter('scale=-2:' + String(rung.h))
      .addOptions([
        '-threads ' + String(threads),
        '-preset medium',
        '-profile:v ' + profileFor(rung.codec),
        '-b:v ' + String(rung.bps),
        '-maxrate ' + String(Math.round(rung.bps * 1.07)),
        '-bufsize ' + String(Math.round(rung.bps * 1.5)),
        '-g 48',
        '-keyint_min 48',
        '-sc_threshold 0',
        '-hls_time 6',
        '-hls_playlist_type vod',
        '-hls_segment_filename ' + join(tmpDir, 'segment-%05d.ts'),
        '-f hls',
      ]);
    if (hasAudio) {
      cmd.audioCodec('aac').audioBitrate('128k');
    } else {
      cmd.noAudio();
    }
    cmd
      .on('end', () => resolve())
      .on('error', (err: Error) => reject(err))
      .save(join(tmpDir, 'playlist.m3u8'));
  });
}

function profileFor(codec: string): string {
  // RFC 6381 codec → x264 profile name. Inputs come from the LADDER table;
  // unknown codec strings fall back to `main`.
  if (codec.startsWith('avc1.6400')) return 'high';
  if (codec.startsWith('avc1.4d40')) return 'main';
  if (codec.startsWith('avc1.42e0')) return 'baseline';
  return 'main';
}

async function cleanupDir(dir: string): Promise<void> {
  // fs.rm with recursive+force handles the "dir already gone" race.
  await fs.rm(dir, { recursive: true, force: true });
}
