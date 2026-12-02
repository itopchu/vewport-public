/**
 * Session 7.3 Track A — server-side library for live-preview recordings.
 *
 * The designer captures a `<canvas>.captureStream()` MediaRecorder webm
 * blob locally (Session 7.2). 7.3 adds the persistence layer: a
 * presigned-S3 direct upload that lands the blob in object storage,
 * a metadata row that survives session resets, and a per-org plan
 * quota that caps storage growth.
 *
 * Wire format mirrors the API's `PreviewRecording` entity, sans the
 * TypeORM-only join columns. All timestamps are ISO 8601 strings on
 * the wire — the entity exposes `Date` instances internally.
 */

/**
 * Lifecycle states for a server-side preview recording row.
 *
 *  - `pending`        — row created, single-PUT presigned URL issued,
 *                        browser has not yet finished the PUT. The
 *                        legacy single-PUT path uses this state.
 *  - `uploading`      — reserved for streaming flows other than the
 *                        S3 multipart upload path. Currently unused.
 *  - `pending_upload` — Session 8.1 Track B — chunked / resumable upload
 *                        in flight. Row created by `multipart-init`;
 *                        each part is PUT to its own presigned URL; the
 *                        row stays here until `multipart-complete`
 *                        flips it to `processing` (or `multipart-abort`
 *                        deletes it).
 *  - `processing`     — Session 8.1 Track B — multipart upload finished
 *                        and post-processing workers (thumbnail, HLS)
 *                        are running. Distinct from `pending_upload`
 *                        so the UI can render "Uploading 32%" vs.
 *                        "Processing…".
 *  - `ready`          — finalize succeeded; bytes are in S3 + size/mime/
 *                        duration are authoritative AND every post-
 *                        processing worker has succeeded (or the
 *                        single-PUT path was used and there is no
 *                        post-processing).
 *  - `failed`         — fail() / abort was called. Row stays for audit;
 *                        storage key is freed by the retention sweep.
 */
export type PreviewRecordingStatus =
  | 'pending'
  | 'uploading'
  | 'pending_upload'
  | 'processing'
  | 'ready'
  | 'failed';

/**
 * Session 8.1 Track A — lifecycle of the HLS transcode pipeline that
 * runs after `finalize()` lands the webm in S3. Decoupled from
 * `PreviewRecordingStatus` so the recording is viewable (raw webm)
 * the moment it goes `'ready'`, while transcode progresses in the
 * background.
 *
 *  - `pending`     — enqueued, worker has not yet picked up the job.
 *  - `processing`  — worker is mid-transcode (probe + ladder + upload).
 *  - `succeeded`   — master.m3u8 + variant manifests + segments are
 *                    live at `hlsManifestKey`.
 *  - `failed`      — pipeline raised after retries exhausted; partial
 *                    uploads may exist but `hlsManifestKey` is invalid
 *                    and the api refuses to redirect to it.
 */
export type PreviewRecordingTranscodeStatus =
  | 'pending'
  | 'processing'
  | 'succeeded'
  | 'failed';

/**
 * Screen-capture (SA-16 / ST-11) — what PRODUCED a recording row.
 *
 *  - `designer_preview` — the legacy path: the designer self-records a
 *    `<canvas>.captureStream()` MediaRecorder blob and direct-uploads it.
 *    This is the default for every pre-existing row (the migration
 *    backfills it) and for the `createPending` flow when no source is given.
 *  - `screen_capture`   — a server-side headless render of a deployed
 *    screen's resolved player content, recorded by the recorder worker.
 *    These rows carry a non-null `screenId`.
 */
export type PreviewRecordingSource = 'designer_preview' | 'screen_capture';

export interface PreviewRecording {
  id: string;
  organizationId: string;
  designerUserId: string;
  name: string;
  targetScreenIds: ReadonlyArray<string>;
  /**
   * Screen-capture — what produced this row. `'designer_preview'` for the
   * legacy designer self-record path (the default); `'screen_capture'` for
   * a server-side headless render of a deployed screen.
   */
  source: PreviewRecordingSource;
  /**
   * Screen-capture — the recorded screen's id, or `null` for a
   * `designer_preview` row. The recorder worker renders THIS screen's
   * resolved player content; the trigger endpoint
   * (`POST /v1/screens/:id/recordings`) stamps it.
   */
  screenId: string | null;
  /** ISO timestamp captured on the designer when MediaRecorder started. */
  startedAt: string;
  /** ISO timestamp set by the API on `finalize`. Null until then. */
  endedAt: string | null;
  /** Wall-clock duration in ms reported by the designer at finalize time. */
  durationMs: number | null;
  /** Authoritative byte count reported by the browser at finalize time. */
  sizeBytes: number | null;
  /** MIME type of the uploaded blob (always a `video/*` value). */
  mimeType: string | null;
  /**
   * Bucket-relative storage key. Filled at create-pending time so the
   * presigned URL has a stable path; remains null only if create-pending
   * itself rolled back before the storage write.
   */
  storageKey: string | null;
  /**
   * Session 8.0 Track A — bucket-relative key of a JPEG thumbnail the
   * post-finalize worker extracts from the first I-frame of the webm.
   * NULL until the thumbnail job has succeeded; thumbnail extraction is
   * best-effort and never blocks the recording lifecycle. Consumers
   * fall back to a generic `<Video />` icon when null.
   */
  thumbnailStorageKey: string | null;
  /**
   * Session 8.1 Track A — bucket-relative key of the HLS master.m3u8
   * authored by the post-finalize transcode worker. NULL until the
   * ladder has been successfully authored. Consumers should branch on
   * `transcodeStatus === 'succeeded'` rather than truthiness, since a
   * failed run may leave partial uploads behind whose master key is
   * invalid.
   */
  hlsManifestKey: string | null;
  /**
   * Session 8.1 Track A — current state of the HLS transcode pipeline.
   * NULL when the row predates Track A (no transcode was ever enqueued
   * for it) so the api treats `null` and `'failed'` identically when
   * resolving `/manifest.m3u8`.
   */
  transcodeStatus: PreviewRecordingTranscodeStatus | null;
  status: PreviewRecordingStatus;
  createdAt: string;
  updatedAt: string;
  /**
   * Number of days the recording is retained before the per-plan
   * auto-deletion sweep evicts it. Derived from the owning org's plan
   * (`PREVIEW_RECORDING_RETENTION_*_DAYS` config). NULL only when the
   * api could not resolve the org's plan (it never should in practice).
   */
  retentionDays: number | null;
  /**
   * ISO-8601 timestamp at which the retention sweep will auto-delete
   * this recording — `createdAt` plus `retentionDays`. NULL when
   * `retentionDays` could not be resolved. Consumers surface this to
   * the user as an "Auto-deletes …" indicator so a recording is
   * downloaded before it is purged.
   */
  expiresAt: string | null;
}

/**
 * Request body for `POST /v1/preview-recordings`.
 *
 * After capture, the browser supplies the exact assembled size. The API
 * issues a presigned PUT URL for that length, valid for 15 minutes, then
 * the browser uploads the webm blob with a single PUT and calls
 * `POST /v1/preview-recordings/:id/finalize` (or `/fail`) to flip the
 * row to its terminal state.
 */
export interface CreatePendingPreviewRecordingDto {
  name: string;
  targetScreenIds: ReadonlyArray<string>;
  /** ISO timestamp — MediaRecorder start moment on the designer client. */
  startedAt: string;
  /** Exact byte size of the captured Blob, signed before object upload. */
  sizeBytes: number;
}

export interface FinalizePreviewRecordingDto {
  /** Authoritative size of the uploaded blob, in bytes. */
  sizeBytes: number;
  /** Wall-clock recording duration in ms. */
  durationMs: number;
  /** MIME type the browser produced (e.g. `'video/webm;codecs=vp9'`). */
  mimeType: string;
}

export interface FailPreviewRecordingDto {
  /** Operator-facing reason. Logged + persisted on the row's audit trail. */
  reason: string;
}

export interface PreviewRecordingPlaybackUrl {
  url: string;
  /** ISO timestamp at which the presigned URL expires. */
  expiresAt: string;
}

export interface CreatePendingPreviewRecordingResponse {
  id: string;
  presignedUploadUrl: string;
  storageKey: string;
}

/**
 * Session 8.1 Track B — chunked / resumable upload for live-preview
 * recordings.
 *
 * Why: a single-PUT presigned URL has no resume capability — recordings
 * ≥ 1 hour fail mid-upload on flaky connections and the user has to
 * start over. The multipart flow mirrors `media`'s phase-6.3 design:
 *
 *   1. `POST /v1/preview-recordings/multipart-init` — server inserts
 *      a `pending_upload` row, calls S3 `CreateMultipartUpload`, and
 *      returns one presigned PUT URL per part (caller specifies total
 *      bytes + part count).
 *   2. Browser PUTs each part in parallel (with retry / backoff),
 *      capturing the `ETag` response header from each.
 *   3. `POST /v1/preview-recordings/:id/multipart-complete` — body
 *      carries the `{ partNumber, etag }` list; server calls
 *      `CompleteMultipartUpload` and flips the row to `processing`,
 *      which triggers thumbnail (and HLS — Track A) workers.
 *   4. `POST /v1/preview-recordings/:id/multipart-abort` — releases
 *      the multipart upload + deletes the row (used on user cancel
 *      or after retry-exhaustion on the client).
 *
 * Threshold: the web uploader uses single-PUT for blobs below 200 MB
 * and multipart at-or-above. This keeps the round-trip overhead off
 * short demo recordings while letting hour-long captures resume.
 */

/** Body for `POST /v1/preview-recordings/multipart-init`. */
export interface InitMultipartRecordingDto {
  /** Total expected bytes of the assembled webm blob. Drives part count. */
  totalBytes: number;
  /**
   * Optional override for part size (bytes). Defaults to 8 MiB on the
   * server. S3 requires every part except the last to be ≥ 5 MiB.
   */
  partSize?: number;
  /** MIME type of the eventual upload (typically `'video/webm'`). */
  mimeType: string;
  /** Optional designer-side correlation IDs (logged + stored on the row). */
  screenId?: string;
  sessionId?: string;
}

/** Response shape for `multipart-init`. */
export interface InitMultipartRecordingResponse {
  /** Newly-created recording row id. The client passes this back on every subsequent call. */
  recordingId: string;
  /** S3 multipart upload id. Opaque to the client; passed back to complete/abort. */
  uploadId: string;
  /**
   * Presigned PUT URLs — one per part. Index `i` is part `i + 1` (S3 part
   * numbers are 1-based). Each URL is signed with the corresponding part's
   * `Content-Length`; the browser MUST PUT exactly that many bytes.
   */
  partUrls: string[];
  /** Bytes per part (last part may be smaller). */
  partSize: number;
}

/** A single completed part's `(partNumber, etag)` pair. */
export interface MultipartRecordingPart {
  partNumber: number;
  etag: string;
}

/** Body for `POST /v1/preview-recordings/:id/multipart-complete`. */
export interface CompleteMultipartRecordingDto {
  uploadId: string;
  parts: MultipartRecordingPart[];
}

/** Body for `POST /v1/preview-recordings/:id/multipart-abort`. */
export interface AbortMultipartRecordingDto {
  uploadId: string;
}

/**
 * Session 8.0 Track B — public share-token row for a recording.
 *
 * Minted by an EDITOR (or higher) via
 * `POST /v1/preview-recordings/:id/share-tokens`. Anyone holding the
 * matching `token` can resolve the recording via the public endpoint
 * `GET /v1/preview-recordings/share/:token` until `expiresAt` (or until
 * an EDITOR revokes the row).
 *
 * `createdByUserId` is opaque — the api never joins it back to `users`,
 * matching the no-FK Decision #124 we use for `designerUserId` on the
 * recording itself.
 */
export interface RecordingShareToken {
  id: string;
  recordingId: string;
  token: string;
  expiresAt: string;
  createdByUserId: string;
  viewCount: number;
  lastViewedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/**
 * Request body for `POST /v1/preview-recordings/:id/share-tokens`.
 *
 * `ttlSeconds` defaults to 7 days on the api when omitted; the api caps
 * it at 90 days. Out-of-range values are clamped, not rejected — the
 * api logs the clamp + persists the capped expiry.
 */
export interface CreateShareTokenDto {
  ttlSeconds?: number;
}

/**
 * Response shape for the create-token endpoint. `url` is the full
 * `<APP_URL>/share/<token>` link suitable for clipboard copy.
 */
export interface CreateShareTokenResponse {
  id: string;
  token: string;
  url: string;
  expiresAt: string;
}

/**
 * Response shape for the public `GET /v1/preview-recordings/share/:token`
 * endpoint. The recording sub-object is intentionally trimmed — we don't
 * leak `organizationId`, `designerUserId`, `storageKey`, etc. to anonymous
 * viewers.
 */
export interface PublicSharedRecording {
  recording: {
    id: string;
    name: string;
    durationMs: number | null;
    sizeBytes: number | null;
    mimeType: string | null;
  };
  playbackUrl: {
    url: string;
    expiresAt: string;
  };
}
