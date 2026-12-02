import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MediaAssetStatus, MediaType } from '@vewport/shared-types';
import type {
  EmbedProvider,
  ImportSource,
  MediaAsset as MediaAssetDTO,
  MediaRendition,
  OptimizedImageVariants,
  StreamProtocol,
  TranscodeStatus,
} from '@vewport/shared-types';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { SignedMediaUrls } from '../services/media-url-signer.service';

export class MediaRenditionResponseDto implements MediaRendition {
  @ApiProperty({ type: Number }) height!: number;
  @ApiProperty({ type: Number }) width!: number;
  @ApiProperty({ type: Number }) bitrateKbps!: number;
  @ApiProperty() codec!: string;
  @ApiProperty() playlistKey!: string;
  @ApiProperty({ type: Number }) segmentCount!: number;
  @ApiProperty({ type: Number }) durationSeconds!: number;
}

export class MediaAssetResponseDto implements MediaAssetDTO {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() fileName!: string;
  @ApiProperty() originalName!: string;
  @ApiProperty({ enum: MediaType }) mediaType!: MediaType;
  @ApiProperty() mimeType!: string;
  @ApiProperty({ type: Number }) fileSize!: number;
  @ApiPropertyOptional({ type: Number, nullable: true }) width!: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) height!: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) duration!: number | null;
  @ApiProperty() url!: string;
  @ApiPropertyOptional({ nullable: true }) thumbnailUrl!: string | null;
  @ApiPropertyOptional({ nullable: true }) storageKey!: string | null;
  @ApiPropertyOptional({ nullable: true }) checksumSha256!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'External embed URL (EMBED assets only; NULL otherwise).',
  })
  externalUrl!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    enum: ['youtube', 'vimeo', 'gslides', 'powerbi', 'generic'],
    description: 'Detected embed provider (EMBED assets only; NULL otherwise).',
  })
  embedProvider!: EmbedProvider | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'EMBED iframe-reload cadence in seconds (Slides/Power BI dashboards; NULL ⇒ no reload).',
  })
  embedRefreshSeconds!: number | null;
  @ApiPropertyOptional({
    nullable: true,
    enum: ['canva', 'office'],
    description: 'Import provenance (imported assets only; NULL otherwise).',
  })
  importSource!: ImportSource | null;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Source-side id this asset was imported from (Canva design id / office page ref).',
  })
  importRef!: string | null;
  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'For a .pptx/.pdf source DOCUMENT: the generated per-page Playlist id.',
  })
  derivedPlaylistId!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Stream transport protocol (STREAM assets only; NULL otherwise).',
  })
  streamProtocol!: StreamProtocol | null;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ enum: MediaAssetStatus }) status!: MediaAssetStatus;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Platform-moderation takedown stamp (ISO 8601), or null. While set the asset is skipped by playback and refused by publish paths; the dashboard shows "Disabled by Vewport".',
  })
  disabledAt!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Moderation reason shown to the owning operator, or null.',
  })
  disabledReason!: string | null;
  @ApiProperty({ format: 'uuid' }) uploadedByUserId!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
  @ApiProperty({ type: [MediaRenditionResponseDto] })
  renditions!: MediaRendition[];
  @ApiPropertyOptional({ nullable: true }) hlsManifestKey!: string | null;
  @ApiProperty({
    enum: ['pending', 'processing', 'succeeded', 'failed', 'skipped'],
  })
  transcodeStatus!: TranscodeStatus;
  @ApiPropertyOptional({
    description: 'Server-side image optimizer variants (webp/avif by width).',
  })
  optimizedVariants?: OptimizedImageVariants;
}

/**
 * Serialise a `MediaAsset` row into the public DTO. When `signed` is
 * supplied, every URL field on the response is replaced with the
 * matching short-lived presigned URL; otherwise the persisted (and now
 * private-bucket-bound) URL strings are returned verbatim, which only
 * makes sense in test code and in the few endpoints that intentionally
 * skip signing (e.g. an upload response, where the storage key is the
 * authoritative ref and the URL is informational).
 */
export function toMediaAssetResponse(
  asset: MediaAsset,
  signed?: SignedMediaUrls,
): MediaAssetDTO {
  const renditions = signed
    ? signed.renditions.map(({ playlistUrl: _ignored, ...rest }) => rest)
    : Array.isArray(asset.renditions)
    ? asset.renditions
    : [];

  // EMBED + STREAM assets have no bucket object — `url` is the external URL,
  // never a signed bucket key. A signed `url` is empty for them (signKey
  // short-circuits a NULL storageKey), so prefer the external URL directly.
  // NOTE: even for an authenticated STREAM, this list/detail `url` is just
  // the stored externalUrl — NO secret and NO signed URL ride here. The
  // player gets the (optionally signed) URL + headers only through the
  // composition resolver path.
  const isExternal =
    asset.mediaType === MediaType.EMBED || asset.mediaType === MediaType.STREAM;
  const url = isExternal
    ? asset.externalUrl ?? asset.url
    : signed
      ? signed.url
      : asset.url;

  return {
    id: asset.id,
    organizationId: asset.organizationId,
    fileName: asset.fileName,
    originalName: asset.originalName,
    mediaType: asset.mediaType,
    mimeType: asset.mimeType,
    fileSize: Number(asset.fileSize),
    width: asset.width,
    height: asset.height,
    duration: asset.duration,
    url,
    thumbnailUrl: signed ? signed.thumbnailUrl : asset.thumbnailUrl,
    storageKey: asset.storageKey,
    checksumSha256: asset.checksumSha256,
    externalUrl: asset.externalUrl ?? null,
    embedProvider: asset.embedProvider ?? null,
    embedRefreshSeconds: asset.embedRefreshSeconds ?? null,
    importSource: asset.importSource ?? null,
    importRef: asset.importRef ?? null,
    derivedPlaylistId: asset.derivedPlaylistId ?? null,
    streamProtocol: asset.streamProtocol ?? null,
    tags: asset.tags ?? [],
    status: asset.status,
    disabledAt: asset.disabledAt ? asset.disabledAt.toISOString() : null,
    disabledReason: asset.disabledReason ?? null,
    uploadedByUserId: asset.uploadedByUserId ?? '',
    createdAt: asset.createdAt instanceof Date ? asset.createdAt.toISOString() : String(asset.createdAt),
    updatedAt: asset.updatedAt instanceof Date ? asset.updatedAt.toISOString() : String(asset.updatedAt),
    // Track A — HLS ladder metadata. `renditions` is backed by a jsonb column
    // with a `[]` default; `transcodeStatus` defaults to `'pending'` at the
    // DB layer. Coerce to safe shapes here so legacy rows (pre-migration)
    // never surface `undefined` to API consumers.
    renditions,
    hlsManifestKey: asset.hlsManifestKey ?? null,
    transcodeStatus: asset.transcodeStatus ?? 'pending',
    optimizedVariants: signed
      ? signed.optimizedVariants
      : asset.optimizedVariants ?? undefined,
  };
}

/**
 * Response of `GET /v1/media/:id/url` — the explicit signed-URL refresh.
 * Carries every preview-tier URL the dashboard may have painted (main
 * object, thumbnail, optimized webp/avif variants) so one refresh
 * round-trip renews them all; omitting variants here silently degraded a
 * variant-rendering view to the full-resolution original after the 1h TTL.
 */
export class SignedMediaUrlsResponseDto {
  @ApiProperty({ description: 'Fresh short-lived signed GET URL for the main object.' })
  url!: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Fresh signed thumbnail URL, or null when the asset has no thumbnail.',
  })
  thumbnailUrl!: string | null;

  @ApiPropertyOptional({
    description:
      'Server-side optimizer manifest with every variant key resolved to a fresh signed URL ' +
      '(webp/avif maps keyed by target width). Absent when the asset has no variants.',
  })
  optimizedVariants?: OptimizedImageVariants;

  @ApiProperty({
    type: Number,
    description: 'Unix-millis timestamp at which the signed URLs expire.',
  })
  expiresAt!: number;
}

export class StorageUsageResponseDto {
  @ApiProperty({ type: Number }) usedBytes!: number;
  @ApiProperty({ type: Number }) limitBytes!: number;
  @ApiProperty({ type: Number }) percentUsed!: number;
}

export class PaginatedMediaResponseDto {
  @ApiProperty({ type: [MediaAssetResponseDto] })
  data!: MediaAssetDTO[];

  @ApiProperty({
    type: 'object',
    properties: {
      nextCursor: { type: 'string', nullable: true },
      hasMore: { type: 'boolean' },
      pageSize: { type: 'number' },
    },
  })
  meta!: { nextCursor: string | null; hasMore: boolean; pageSize: number };
}
