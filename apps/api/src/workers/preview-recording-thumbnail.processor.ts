import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { randomUUID } from 'crypto';
import ffmpeg from 'fluent-ffmpeg';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Repository } from 'typeorm';
import { PreviewRecording } from '../modules/preview-recordings/entities/preview-recording.entity';
import { MEDIA_STORAGE } from './storage/media-storage.token';
import type { MediaStorage } from './storage/media-storage.interface';
import {
  PREVIEW_RECORDING_THUMBNAIL_FFMPEG_QUALITY,
  PREVIEW_RECORDING_THUMBNAIL_QUEUE,
  type PreviewRecordingThumbnailJobData,
} from './preview-recording-thumbnail.constants';
import { IDLE_TUNED_WORKER_OPTIONS } from './worker-tuning.constants';

/**
 * Session 8.0 Track A — first-frame thumbnail extractor for live-preview
 * recordings.
 *
 * Pipeline (best-effort end-to-end):
 *   1. Resolve the recording row + verify the source webm key matches
 *      what the producer enqueued (defends against a stale job whose row
 *      was deleted/replaced between enqueue + dequeue).
 *   2. Download the webm to a unique temp file. The filename is uuid-
 *      seeded so concurrent jobs on the same worker never collide.
 *   3. `ffmpeg -i tmp.webm -vframes 1 -q:v 2 tmp.jpg` — single I-frame,
 *      high quality JPEG. ffmpeg seeks to the first decodable frame on
 *      its own; explicit `-ss` would force a re-decode for stream-copy
 *      sources and risks a black frame on short clips.
 *   4. Read the JPEG buffer + upload to `recordings/<orgId>/<id>.thumb.jpg`
 *      with `Content-Type: image/jpeg`.
 *   5. UPDATE the row's `thumbnail_storage_key`, scoped by `id + orgId`.
 *
 * Every step is wrapped in a try/catch that logs + swallows. The thumbnail
 * is best-effort: the recording is already viewable without it, so a
 * failure here MUST NOT cascade into the recording lifecycle. The job
 * resolves successfully on every path so BullMQ does not retry — retries
 * on a dead webm would loop forever and burn CPU on every worker tick.
 *
 * Temp files are always cleaned up in `finally`, regardless of which
 * step raised.
 */
@Processor(PREVIEW_RECORDING_THUMBNAIL_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class PreviewRecordingThumbnailProcessor extends WorkerHost {
  private readonly logger = new Logger(PreviewRecordingThumbnailProcessor.name);

  constructor(
    @InjectRepository(PreviewRecording)
    private readonly repo: Repository<PreviewRecording>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
  ) {
    super();
  }

  async process(job: Job<PreviewRecordingThumbnailJobData>): Promise<void> {
    const { recordingId, organizationId, storageKey } = job.data;
    this.logger.log(
      'Extracting thumbnail for recording ' + recordingId +
        ' (org ' + organizationId + ', source ' + storageKey + ')',
    );

    // Step 1 — verify the row still exists + the storage key matches.
    // A stale job whose row has been deleted is a no-op; a key mismatch
    // means the row was replaced and we'd be writing a thumbnail for a
    // different file. Both are non-errors — the thumbnail simply isn't
    // emitted.
    const row = await this.repo.findOne({
      where: { id: recordingId, organizationId },
    });
    if (!row) {
      this.logger.warn(
        'Recording ' + recordingId + ' not found in org ' + organizationId +
          '; dropping thumbnail job',
      );
      return;
    }
    if (row.storageKey !== storageKey) {
      this.logger.warn(
        'Recording ' + recordingId + ' storageKey changed since enqueue ' +
          '(was ' + storageKey + ', is now ' + String(row.storageKey) +
          '); dropping thumbnail job',
      );
      return;
    }

    const uniq = randomUUID();
    const tmpVideo = join(tmpdir(), 'sc-rec-thumb-' + uniq + '.webm');
    const tmpImage = join(tmpdir(), 'sc-rec-thumb-' + uniq + '.jpg');

    try {
      // Step 2 — download webm to disk. Sharp/ffmpeg both prefer a real
      // file path here over piping a Buffer through stdin; the disk
      // round-trip is cheap relative to the encode + upload.
      const sourceBuffer = await this.storage.getObject(storageKey);
      await fs.writeFile(tmpVideo, sourceBuffer);

      // Step 3 — single-frame extract. Failures are isolated: we log,
      // skip, and let `finally` clean the partial output.
      try {
        await runFfmpegExtractFrame(tmpVideo, tmpImage);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'ffmpeg thumbnail extraction failed for ' + recordingId + ': ' + err.message,
        );
        return;
      }

      // Defensive: confirm ffmpeg actually wrote bytes. A crash mid-encode
      // can leave a zero-byte file; uploading that would shrink the cell
      // to a broken-image icon.
      let imageBuffer: Buffer;
      try {
        imageBuffer = await fs.readFile(tmpImage);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'thumbnail file not readable for ' + recordingId + ': ' + err.message,
        );
        return;
      }
      if (imageBuffer.length === 0) {
        this.logger.warn(
          'thumbnail file is empty for ' + recordingId + '; not uploading',
        );
        return;
      }

      // Step 4 — upload JPEG to S3. Failures here are also isolated;
      // we log + leave the row's `thumbnail_storage_key` NULL.
      const thumbKey = thumbnailKeyFor(organizationId, recordingId);
      try {
        await this.storage.putObject(
          thumbKey,
          imageBuffer,
          'image/jpeg',
          imageBuffer.length,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'thumbnail upload failed for ' + recordingId + ' (' + thumbKey +
            '): ' + err.message,
        );
        return;
      }

      // Step 5 — patch the row. UPDATE is tenant-scoped via composite key.
      try {
        await this.repo.update(
          { id: recordingId, organizationId },
          { thumbnailStorageKey: thumbKey },
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'thumbnail row patch failed for ' + recordingId + ': ' + err.message,
        );
        return;
      }

      this.logger.log(
        'Thumbnail persisted for recording ' + recordingId + ' -> ' + thumbKey +
          ' (' + String(imageBuffer.length) + ' bytes)',
      );
    } catch (error: unknown) {
      // Catch-all for anything outside the per-step guards (e.g. the
      // initial S3 download). The job still resolves so BullMQ doesn't
      // retry — a dead webm would otherwise loop forever.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'thumbnail pipeline failed for ' + recordingId + ': ' + err.message,
      );
    } finally {
      await unlinkSafe(tmpVideo);
      await unlinkSafe(tmpImage);
    }
  }
}

// ────────────────────────────────────────────────────────────────────
// Module-level helpers (declared outside the class so tests can mock
// `fluent-ffmpeg` at the module boundary, exactly like the existing
// `media.processor.ts` harness).
// ────────────────────────────────────────────────────────────────────

/**
 * Single-frame extract: input → first I-frame → JPEG. The output path
 * encodes the format implicitly via its `.jpg` extension (ffmpeg's
 * default for that suffix is mjpeg).
 */
function runFfmpegExtractFrame(
  videoPath: string,
  outputPath: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    ffmpeg(videoPath)
      .outputOptions([
        '-vframes 1',
        '-q:v ' + String(PREVIEW_RECORDING_THUMBNAIL_FFMPEG_QUALITY),
      ])
      .on('end', () => resolve())
      .on('error', (err: Error) => reject(err))
      .save(outputPath);
  });
}

/** Object-storage key for a recording's thumbnail. Stable, addressable. */
function thumbnailKeyFor(orgId: string, recordingId: string): string {
  return 'recordings/' + orgId + '/' + recordingId + '.thumb.jpg';
}

/**
 * `fs.unlink` that swallows ENOENT + any other IO failure. The temp files
 * may legitimately not exist (ffmpeg crash before writing, prior cleanup
 * race) and the process should never crash on cleanup.
 */
async function unlinkSafe(path: string): Promise<void> {
  try {
    await fs.unlink(path);
  } catch {
    /* swallow — best-effort cleanup */
  }
}
