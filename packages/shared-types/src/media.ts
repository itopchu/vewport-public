import { MediaType, type ImportSource, type StreamProtocol } from './enums';
import type { EmbedProvider } from './embed';

/** Public sort keys accepted by the media collection endpoint. */
export const MEDIA_SORT_FIELDS = [
  'name',
  'type',
  'size',
  'createdAt',
  'updatedAt',
] as const;

export type MediaSortField = (typeof MEDIA_SORT_FIELDS)[number];

/** Durable direct-upload state; no storage keys, copy receipts or credentials. */
export const MEDIA_UPLOAD_PHASES = ['pending-upload', 'verification-unconfirmed', 'verified-copy', 'processing', 'ready', 'failed', 'legacy-content'] as const;
export type MediaUploadPhase = (typeof MEDIA_UPLOAD_PHASES)[number];
export interface MediaUploadStatus {
  mediaId: string;
  phase: MediaUploadPhase;
  /** A checkpoint is eligible for bounded readback; this does not promise that storage is healthy. */
  canRecover: boolean;
}

export enum MediaAssetStatus {
  /**
   * Track B (Session 6.3) — row created for a presigned S3 PUT but the
   * browser has not yet called `POST /v1/media/:id/finalize`. A sweep
   * service deletes rows stuck here longer than 24h.
   */
  PENDING_UPLOAD = 'pending_upload',
  PROCESSING = 'processing',
  READY = 'ready',
  FAILED = 'failed',
}

// ────────────────────────────────────────────────────────────
// Track A (Session 6.3) — HLS bitrate ladder
// ────────────────────────────────────────────────────────────

/**
 * Lifecycle of the FFmpeg HLS-ladder transcode, independent of the top-level
 * `MediaAssetStatus` (which only reflects thumbnail + metadata extraction).
 *
 *  - `pending`    — row created, worker has not yet started the ladder
 *  - `processing` — worker is authoring renditions
 *  - `succeeded`  — master.m3u8 available at `hlsManifestKey`
 *  - `failed`     — ladder failed; raw file is still served as a fallback
 *  - `skipped`    — source too small / not a video; no ladder authored
 */
export type TranscodeStatus =
  | 'pending'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'skipped';

/**
 * Metadata about a single rendition in the HLS bitrate ladder.
 * Keys are stored relative to the storage bucket root.
 */
export interface MediaRendition {
  height: number;
  width: number;
  bitrateKbps: number;
  codec: string;
  playlistKey: string;
  segmentCount: number;
  durationSeconds: number;
  /**
   * Stabilization 3.3 — key of the pre-authored TOKEN-mode twin of this
   * rendition's playlist (`…/playlist-token.m3u8`): the same playlist with
   * every segment URI already rewritten to a stable `/m/<token>/<key>`
   * media-gateway URL, written by the media worker at transcode time when
   * `MEDIA_DELIVERY=token`. Present on ALL renditions ⇔ an edge-cacheable
   * `master-token.m3u8` also exists and players may be pointed straight at
   * it (no live API rewrite). Absent on assets transcoded before this
   * shipped, in presign mode, or when token authoring failed — those fall
   * back to the live manifest-rewrite path.
   */
  tokenPlaylistKey?: string;
}

// ────────────────────────────────────────────────────────────
// Track B (Session 6.7) — Server-side image optimizer
// ────────────────────────────────────────────────────────────

/**
 * The discrete widths the optimizer produces variants for. Source images
 * smaller than the smallest target (480) are not optimized at all; widths
 * larger than the source's natural width are skipped (no upscaling).
 */
export const OPTIMIZED_IMAGE_WIDTHS = [480, 768, 1280, 1920] as const;

export type OptimizedImageWidth = (typeof OPTIMIZED_IMAGE_WIDTHS)[number];

/**
 * Manifest of optimized variants the worker authored for an image asset.
 *
 *   - The `webp` and `avif` sub-records map a target width (px) to the
 *     object-storage **key** of the variant, NOT to a public URL.
 *     Player / renderer consumers resolve keys → URLs via the same
 *     mechanism used for the original (CDN base or signed GET).
 *   - Both sub-records are optional and may be sparse: a width slot
 *     present in `webp` may legitimately be absent from `avif` if the
 *     avif transcode failed for that one rung. The `<picture>` source
 *     emitter must tolerate either map being empty.
 *   - Stored as JSONB on `media_assets.optimized_variants`. NULL on rows
 *     that pre-date the optimizer or whose source is too small / not an
 *     image — callers must treat `optimizedVariants === undefined` as
 *     "no variants, fall back to the original `url`".
 */
export interface OptimizedImageVariants {
  webp?: Partial<Record<OptimizedImageWidth, string>>;
  avif?: Partial<Record<OptimizedImageWidth, string>>;
}

export interface MediaAsset {
  id: string;
  organizationId: string;
  fileName: string;
  originalName: string;
  mediaType: MediaType;
  mimeType: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  url: string;
  thumbnailUrl: string | null;
  /**
   * Object-storage key for the asset's bytes. NULL for EMBED assets, which
   * have no bucket object (the bytes live on the third-party host framed by
   * an iframe).
   */
  storageKey: string | null;
  /**
   * SHA-256 of the uploaded bytes (used for per-org dedupe). NULL for EMBED
   * assets — there are no bytes to hash.
   */
  checksumSha256: string | null;
  /**
   * For EMBED assets: the operator-supplied external URL (the YouTube /
   * Vimeo / webpage URL). NULL for all uploaded (bucket-backed) assets.
   */
  externalUrl: string | null;
  /**
   * For EMBED assets: which provider the external URL was detected as.
   * NULL for all uploaded (bucket-backed) assets.
   */
  embedProvider: EmbedProvider | null;
  /**
   * For STREAM assets: the transport protocol of the external stream
   * (`hls` / `file` in v1). NULL on every non-stream row. The associated
   * authenticated connection (if any) is a separate `stream_connections`
   * row and is NEVER inlined here (its secret must not ride on a media
   * list payload).
   */
  streamProtocol: StreamProtocol | null;
  tags: string[];
  status: MediaAssetStatus;
  uploadedByUserId: string;
  /**
   * Platform-moderation takedown stamp (Workstream E), or null. When set,
   * the asset is skipped by player content resolution and refused by
   * publish/assign paths; the dashboard badges it "Disabled by Vewport"
   * with {@link disabledReason}. Only platform staff can set/clear it.
   * Optional for back-compat with payloads/fixtures minted before the
   * column existed; the server always populates it now.
   */
  disabledAt?: string | null;
  /** Operator-facing reason recorded with the takedown, or null. */
  disabledReason?: string | null;
  createdAt: string;
  updatedAt: string;
  // Track A — HLS ladder metadata. Non-video / skipped sources carry
  // `renditions: []`, `hlsManifestKey: null`, `transcodeStatus: 'skipped'`.
  renditions: MediaRendition[];
  hlsManifestKey: string | null;
  transcodeStatus: TranscodeStatus;
  // Track B (Session 6.7) — server-side image optimizer manifest. Sparse:
  // `undefined` when the asset is not an image, when the source's natural
  // width is below 480, or when the asset pre-dates the optimizer.
  optimizedVariants?: OptimizedImageVariants;
  // ── P1 content-source bridges (migration 1720500000000) ──
  /**
   * P1b — for EMBED assets only: iframe-reload cadence (seconds). Drives the
   * renderer's periodic reload so a published Slides deck / Power BI report
   * picks up edits on screen. NULL ⇒ no reload (auto-advance only).
   */
  embedRefreshSeconds: number | null;
  /**
   * P1 — provenance of an imported asset (`canva` / `office`). NULL for a
   * normal upload / embed / stream. Used with {@link importRef} to find +
   * overwrite the same asset on re-import.
   */
  importSource: ImportSource | null;
  /**
   * P1 — the source-side id this asset was imported from: a Canva design id
   * (CANVA), or `<sourceMediaId>:<pageIndex>` for an office page (OFFICE).
   * NULL for non-imported assets.
   */
  importRef: string | null;
  /**
   * P1b — for an uploaded `.pptx`/`.pdf` source DOCUMENT: the id of the
   * Playlist the office-convert worker generated (one composition per
   * slide/page). NULL until conversion completes / on non-document rows.
   */
  derivedPlaylistId: string | null;
  // ── Media folders + content-addressed storage (RFC §5.2) ──
  /**
   * The folder this file-entry lives in, or NULL for the org root. A file is
   * in exactly one folder; `(org, folderId, fileName)` is unique. Optional
   * for back-compat with payloads/fixtures minted before the column existed.
   */
  folderId?: string | null;
  /**
   * The content blob ({@link MediaContent}) this file-entry soft-links to.
   * NULL for EMBED / STREAM entries (no bytes). Many entries may share one
   * blob — that is the content-dedup soft-link. Optional for back-compat.
   */
  contentId?: string | null;
}

/**
 * Lifecycle of a content blob (`media_contents`) — the content-addressed
 * inode that stores the bytes once per `(org, checksum)`. Mirrors the subset
 * of {@link MediaAssetStatus} that a blob can be in:
 *
 *  - `processing` — object stored, derived artifacts (thumbnail / HLS ladder /
 *    optimized variants) not yet authored by the media worker.
 *  - `ready`      — derived artifacts complete (or skipped for the source kind).
 *  - `failed`     — processing failed; the raw object is still served as-is.
 *
 * A blob is never `pending_upload`: that state belongs to the file-entry while
 * the browser is mid-PUT; only once the bytes are verified is a blob minted.
 */
export type MediaContentStatus = 'processing' | 'ready' | 'failed';

/**
 * Content-addressed storage blob (the "inode"). Created by the
 * media-folders + content-addressed-storage RFC (§5.3). The single stored
 * object for a set of bytes; many file-entries ({@link MediaAsset}) may
 * soft-link to one blob. Unique per `(organizationId, checksumSha256)`.
 *
 * Owns every byte-derived artifact: the stored object, its mime/size/dims,
 * the generated thumbnail, the HLS ladder, and the optimized webp/avif
 * variants. The file-entry keeps a SYNCED denormalized copy of these fields
 * on the hot read path (signer / player) — the blob is the canonical store.
 *
 * NULL on a {@link MediaAsset} (`contentId === null`) for EMBED / STREAM
 * entries, which have no bytes.
 */
export interface MediaContent {
  id: string;
  organizationId: string;
  /** SHA-256 of the stored bytes. `UQ(organizationId, checksumSha256)`. */
  checksumSha256: string;
  /** The single stored object key for these bytes. */
  storageKey: string;
  mimeType: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  /** Derived-artifact thumbnail URL (authored once per blob). */
  thumbnailUrl: string | null;
  /** HLS bitrate ladder (authored once per blob; `[]` for non-video). */
  renditions: MediaRendition[];
  /** Master HLS manifest key, or null. */
  hlsManifestKey: string | null;
  /** FFmpeg transcode lifecycle, independent of {@link status}. */
  transcodeStatus: TranscodeStatus;
  /** Server-side webp/avif optimizer manifest (sparse), or null. */
  optimizedVariants: OptimizedImageVariants | null;
  /** Processing lifecycle of the blob's derived artifacts. */
  status: MediaContentStatus;
  createdAt: string;
  updatedAt: string;
}

/**
 * Media folder (the "tree"). Created by the media-folders RFC (§5.1). A file
 * is a named node in exactly one folder; `(organizationId, parentId, name)`
 * is unique. `parentId === null` is the org root. The CRUD surface lands in
 * Phase 2 — Phase 1 only persists the table so the migration is complete.
 */
export interface MediaFolder {
  id: string;
  organizationId: string;
  /** Self-reference; NULL ⇒ a root-level folder. */
  parentId: string | null;
  name: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * A folder enriched with its child subtree. Roots are the folders whose
 * `parentId === null`; each node nests its direct children under `children`.
 * The file-manager UI builds its sidebar tree from this. The server no longer
 * assembles this shape — `GET /v1/media/folders` returns the FLAT
 * `MediaFolder[]` and the web client assembles the tree itself from each
 * folder's `parentId`.
 */
export interface MediaFolderTreeNode extends MediaFolder {
  children: MediaFolderTreeNode[];
}

/**
 * @deprecated The flat `MediaFolder[]` is now the `GET /v1/media/folders` wire
 * contract (the envelope `data` is the flat array). The server no longer
 * assembles a server-side `tree` the web client discarded; the client nests its
 * own tree from `parentId` via `MediaFolderTreeNode`. Retained only so a client
 * that historically read `{ data, tree }` still type-checks during the
 * transition — new code should consume the flat `MediaFolder[]` directly.
 */
export interface MediaFolderListResponse {
  data: MediaFolder[];
  tree: MediaFolderTreeNode[];
}

/**
 * Body for `PATCH /v1/media/:id/move` — relocate a file-entry into a folder.
 * `folderId === null` moves it to the org root. On a name collision at the
 * destination the server auto-suffixes (`logo.png` → `logo (2).png`); it never
 * blocks or overwrites.
 */
export interface MoveMediaRequest {
  folderId: string | null;
}

/**
 * Per-category byte breakdown of an org's storage usage. `media` is the
 * uploaded library object bytes; the remaining categories are the serialized
 * byte-size of the structural documents (design canvas/animation JSON,
 * composition placements, playlist + video-wall config, recording files).
 * Because designs/compositions only reference media by id, their structural
 * bytes deliberately EXCLUDE the referenced library assets — those are
 * counted once under `media`, never double-charged.
 */
export interface StorageUsageBreakdown {
  media: number;
  designs: number;
  compositions: number;
  playlists: number;
  videoWalls: number;
  recordings: number;
}

export interface StorageUsage {
  usedBytes: number;
  limitBytes: number;
  percentUsed: number;
  /**
   * Present on the usage endpoint so the UI can show what is consuming
   * storage. Omitted by lightweight internal callers that only need the
   * total. The six categories sum to `usedBytes`.
   */
  breakdown?: StorageUsageBreakdown;
}

export interface PaginatedMediaAssets {
  data: MediaAsset[];
  meta: {
    nextCursor: string | null;
    hasMore: boolean;
    pageSize: number;
  };
}

export interface MediaQuotaExceededPayload {
  usedBytes: number;
  limitBytes: number;
  requestedBytes: number;
}

export const MEDIA_ERROR_CODES = {
  STORAGE_QUOTA_EXCEEDED: 'STORAGE_QUOTA_EXCEEDED',
  MEDIA_INVALID_MIME: 'MEDIA_INVALID_MIME',
  // ADR 179 — a FONT upload whose leading bytes match no known font container
  // signature (woff2/woff/ttf/otf). Fonts are validated by magic bytes, never
  // transcoded, so a mismatch is rejected outright.
  MEDIA_INVALID_FONT: 'MEDIA_INVALID_FONT',
  MEDIA_FILE_TOO_LARGE: 'MEDIA_FILE_TOO_LARGE',
  UNSUPPORTED_MIME_TYPE: 'UNSUPPORTED_MIME_TYPE',
  ALREADY_FINALIZED: 'ALREADY_FINALIZED',
  UPLOAD_NOT_FOUND: 'UPLOAD_NOT_FOUND',
} as const;

export type MediaErrorCode = (typeof MEDIA_ERROR_CODES)[keyof typeof MEDIA_ERROR_CODES];

// ────────────────────────────────────────────────────────────
// Track B (Session 6.3) — Presigned S3 direct-upload contract
// ────────────────────────────────────────────────────────────

/**
 * Body sent to `POST /v1/media/presigned-upload`. The browser calls this
 * endpoint when a selected file is ≥ 200 MB (the multipart upload path's
 * hard cap) — the API returns a short-lived S3 presigned PUT URL and the
 * browser uploads the bytes directly to the bucket.
 */
export interface PresignedUploadRequest {
  filename: string;
  size: number;
  mimeType: string;
}

/**
 * Response from `POST /v1/media/presigned-upload`. The browser must:
 *
 *   1. `PUT` the file to `uploadUrl` with header `Content-Type: contentType`
 *      from this response and the exact requested size (the browser sets
 *      Content-Length). The server may normalize the request's MIME type.
 *   2. Call `POST /v1/media/:mediaId/finalize` to have the server verify
 *      via `HeadObject` + flip the row to `processing` + enqueue the
 *      worker job.
 *
 * `expiresAt` is ISO-8601 UTC so the client can show a countdown or
 * auto-refresh if the user delays.
 */
export interface PresignedUploadResponse {
  uploadUrl: string;
  /** Canonical value signed by the server; send this exact Content-Type. */
  contentType: string;
  mediaId: string;
  objectKey: string;
  expiresAt: string;
  maxBytes: number;
}
