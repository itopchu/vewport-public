/**
 * Session 8.0 Track A — BullMQ wiring for the live-preview recording
 * thumbnail extractor.
 *
 * The producer is `PreviewRecordingsService.finalize()`, which enqueues
 * a single `extract` job once the row flips to `'ready'`. The consumer
 * is `PreviewRecordingThumbnailProcessor` (see this folder), which
 * downloads the webm, asks ffmpeg for one I-frame, encodes JPEG, uploads
 * to `recordings/<orgId>/<id>.thumb.jpg`, and patches the row.
 *
 * Failures are non-fatal at every step — the recording is already viewable
 * without a thumbnail. The processor logs + swallows; the producer
 * catches queue-add failures so finalize never throws because of a
 * Redis hiccup.
 */
export const PREVIEW_RECORDING_THUMBNAIL_QUEUE = 'preview-recording-thumbnails';

/**
 * Wire-format payload sent on every `extract` job. The recording id is
 * the only authoritative key; `organizationId` is included so the worker
 * can scope the row update without an extra round-trip, and `storageKey`
 * is included verbatim so the worker need not re-fetch the row before
 * the (expensive) S3 download.
 */
export interface PreviewRecordingThumbnailJobData {
  recordingId: string;
  organizationId: string;
  /** Bucket-relative key of the source webm (e.g. `recordings/<orgId>/<id>.webm`). */
  storageKey: string;
}

/** Job name on the queue. Single name today; reserved for future variants. */
export const PREVIEW_RECORDING_THUMBNAIL_JOB_NAME = 'extract';

/**
 * JPEG quality the encoder hands to ffmpeg's `-q:v` flag. ffmpeg's scale
 * is inverted (1 = best, 31 = worst); 2 is "very high" — the thumbnail
 * is small enough that storage cost is negligible while still readable
 * inside the 40×40 list cell.
 */
export const PREVIEW_RECORDING_THUMBNAIL_FFMPEG_QUALITY = 2;
