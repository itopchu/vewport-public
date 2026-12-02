export const MEDIA_QUEUE = 'media-process';

/** One canonical BullMQ identity for every producer of a blob's derived media. */
export function mediaProcessJobId(blobOrMediaId: string): string {
  return 'process-' + blobOrMediaId;
}

export interface MediaJobData {
  mediaId: string;
  organizationId: string;
  mimeType: string;
  storageKey: string;
  /**
   * Content-addressed storage (RFC §5.3): the blob this job processes. Derived
   * artifacts (thumbnail / HLS ladder / optimized variants) are authored once
   * per BLOB and keyed by this id; on completion the processor writes the
   * results onto the `media_contents` row AND syncs the denormalized copy onto
   * every linked `media_assets` entry. Optional for back-compat: a job enqueued
   * before this field existed (or for a contentless legacy row) falls back to
   * the entry-keyed thumbnail layout + per-entry write.
   */
  contentId?: string;
}

export const MEDIA_THUMBNAIL_TARGET_WIDTH = 640;
export const MEDIA_THUMBNAIL_JPEG_QUALITY = 72;
export const MEDIA_VIDEO_FRAME_TIMESTAMP = '1';
