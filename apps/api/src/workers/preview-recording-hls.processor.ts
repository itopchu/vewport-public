import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { randomUUID } from 'crypto';
import ffmpeg from 'fluent-ffmpeg';
import { createReadStream, promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Repository } from 'typeorm';
import type { PreviewRecordingTranscodeStatus } from '@vewport/shared-types';
import { PreviewRecording } from '../modules/preview-recordings/entities/preview-recording.entity';
import { MEDIA_STORAGE } from './storage/media-storage.token';
import type { MediaStorage } from './storage/media-storage.interface';
import {
  PREVIEW_RECORDING_HLS_LADDER,
  PREVIEW_RECORDING_HLS_QUEUE,
  previewRecordingHlsMasterKey,
  previewRecordingHlsPrefix,
  type PreviewRecordingHlsJobData,
  type PreviewRecordingHlsRung,
} from './preview-recording-hls.constants';
import { IDLE_TUNED_WORKER_OPTIONS } from './worker-tuning.constants';

/**
 * Session 8.1 Track A — HLS ladder transcoder for live-preview recordings.
 *
 * Pipeline:
 *   1. Resolve the recording row, scoped by `id + organizationId`. A
 *      missing row raises `NotFoundException` — the producer-side
 *      enqueue should never have happened.
 *   2. Mark `transcode_status='processing'` so the api can short-
 *      circuit the manifest endpoint with a 409 while the worker runs.
 *   3. Download the webm to a uuid-seeded temp file (concurrent jobs
 *      on the same worker MUST NOT collide on a temp path).
 *   4. For each LADDER rung whose height ≤ source height (we never
 *      up-scale), run ffmpeg into a per-rung temp dir, upload every
 *      `.ts` segment + the child `playlist.m3u8` to S3 under
 *      `recordings/<orgId>/<recordingId>/hls/<NNNp>/`.
 *   5. Author + upload `master.m3u8` referencing each variant manifest.
 *   6. Patch the row: `hls_manifest_key=<master>` +
 *      `transcode_status='succeeded'`.
 *
 * On any failure: stamp `transcode_status='failed'` and re-throw so
 * BullMQ retries (queue is registered with `attempts: 2`). The temp
 * dir is always cleaned up in `finally`, regardless of which step
 * raised.
 *
 * Tenant isolation: every repo query carries `organizationId`. The
 * worker NEVER reads cross-org rows.
 */
@Processor(PREVIEW_RECORDING_HLS_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class PreviewRecordingHlsProcessor extends WorkerHost {
  private readonly logger = new Logger(PreviewRecordingHlsProcessor.name);

  constructor(
    @InjectRepository(PreviewRecording)
    private readonly repo: Repository<PreviewRecording>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
  ) {
    super();
  }

  async process(job: Job<PreviewRecordingHlsJobData>): Promise<void> {
    const { recordingId, organizationId, storageKey } = job.data;
    this.logger.log(
      'Starting HLS transcode for recording ' + recordingId +
        ' (org ' + organizationId + ', source ' + storageKey + ', attempt ' +
        String(job.attemptsMade + 1) + ')',
    );

    // Step 1 — resolve the row. A missing row at this point is an
    // invariant violation: the producer (finalize) writes the row
    // before enqueueing. Throw NotFoundException so the failure is
    // recorded against the job and BullMQ surfaces it cleanly.
    const row = await this.repo.findOne({
      where: { id: recordingId, organizationId },
    });
    if (!row) {
      this.logger.warn(
        'Recording ' + recordingId + ' not found in org ' + organizationId +
          '; aborting transcode',
      );
      throw new NotFoundException(
        'Recording ' + recordingId + ' not found',
      );
    }
    if (row.storageKey !== storageKey) {
      this.logger.warn(
        'Recording ' + recordingId + ' storageKey changed since enqueue ' +
          '(was ' + storageKey + ', is now ' + String(row.storageKey) +
          '); aborting transcode',
      );
      throw new Error(
        'storageKey mismatch for recording ' + recordingId,
      );
    }

    // Step 2 — mark processing so the api can 409 readers during the run.
    await this.markStatus(recordingId, organizationId, 'processing');

    const uniq = randomUUID();
    const workDir = join(tmpdir(), 'sc-rec-hls-' + uniq);
    const tmpVideo = join(workDir, 'source.webm');
    let collected = 0;

    try {
      await fs.mkdir(workDir, { recursive: true });

      // Step 3 — download webm to disk. ffmpeg prefers a real file path
      // over piping through stdin; the disk round-trip is cheap relative
      // to the encode + upload.
      this.logger.log(
        'HLS transcode ' + recordingId + ': downloading source ' + storageKey,
      );
      const sourceBuffer = await this.storage.getObject(storageKey);
      await fs.writeFile(tmpVideo, sourceBuffer);

      // Step 4 — probe to gate against up-scaling. A 480p webm should
      // produce {480p}, not {1080p, 720p, 480p}. The ladder is
      // pre-sorted highest-first; filter out rungs taller than source.
      const probe = await probeVideoDimensions(tmpVideo);
      this.logger.log(
        'HLS transcode ' + recordingId + ': probe ' +
          String(probe.width) + 'x' + String(probe.height) +
          ' duration=' + String(probe.duration) +
          ' audio=' + String(probe.hasAudio),
      );

      const activeRungs = PREVIEW_RECORDING_HLS_LADDER.filter(
        (r) => r.h <= Math.max(1, probe.height),
      );
      if (activeRungs.length === 0) {
        // Source is too small for even the lowest rung — emit a single
        // forced 480p rung so the master manifest still references one
        // variant. Up-scaling is acceptable here because the alternative
        // is no HLS at all.
        activeRungs.push(PREVIEW_RECORDING_HLS_LADDER[PREVIEW_RECORDING_HLS_LADDER.length - 1]);
      }

      const variantManifestKeys: Array<{
        rung: PreviewRecordingHlsRung;
        playlistKey: string;
        scaledWidth: number;
      }> = [];

      // Step 5 — author each rung sequentially. Parallel ffmpeg would
      // saturate CPU + disk on a small worker; sequential keeps the
      // transcode predictable.
      for (const rung of activeRungs) {
        const result = await this.authorRung(
          recordingId,
          organizationId,
          tmpVideo,
          workDir,
          rung,
          probe,
        );
        variantManifestKeys.push(result);
        collected += 1;
      }

      // Step 6 — author + upload master.m3u8 referencing each variant.
      const masterText = buildMasterManifest(
        variantManifestKeys,
        probe.hasAudio,
      );
      const masterKey = previewRecordingHlsMasterKey(
        organizationId,
        recordingId,
      );
      await this.storage.putObjectStream(
        masterKey,
        masterText,
        'application/vnd.apple.mpegurl',
      );
      this.logger.log(
        'HLS transcode ' + recordingId + ': uploaded master.m3u8 -> ' + masterKey,
      );

      // Step 7 — patch the row.
      await this.repo.update(
        { id: recordingId, organizationId },
        {
          hlsManifestKey: masterKey,
          transcodeStatus: 'succeeded' as PreviewRecordingTranscodeStatus,
        },
      );
      this.logger.log(
        'HLS transcode succeeded for ' + recordingId + ' (' +
          String(collected) + ' rungs)',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'HLS transcode failed for ' + recordingId + ' after ' +
          String(collected) + ' rendition(s): ' + err.message,
        err.stack,
      );
      // Best-effort flip to `failed`. If THIS update raises, swallow —
      // we'll re-throw the original error below regardless. Re-throw is
      // critical so BullMQ honours the retry policy in the constants
      // module.
      try {
        await this.markStatus(recordingId, organizationId, 'failed');
      } catch (patchError: unknown) {
        const patchErr =
          patchError instanceof Error
            ? patchError
            : new Error(String(patchError));
        this.logger.warn(
          'HLS transcode ' + recordingId +
            ': failed to stamp transcode_status=failed: ' + patchErr.message,
        );
      }
      throw err;
    } finally {
      await cleanupDir(workDir).catch((cleanupErr: unknown) => {
        const err =
          cleanupErr instanceof Error
            ? cleanupErr
            : new Error(String(cleanupErr));
        this.logger.warn(
          'HLS transcode ' + recordingId +
            ': workdir cleanup failed for ' + workDir + ': ' + err.message,
        );
      });
    }
  }

  /**
   * Authors a single HLS rung: runs ffmpeg into a per-rung temp dir,
   * uploads every `.ts` segment + the child `playlist.m3u8`, returns
   * the rung metadata for the master manifest.
   */
  private async authorRung(
    recordingId: string,
    orgId: string,
    sourcePath: string,
    workDir: string,
    rung: PreviewRecordingHlsRung,
    probe: VideoProbe,
  ): Promise<{
    rung: PreviewRecordingHlsRung;
    playlistKey: string;
    scaledWidth: number;
  }> {
    const rungDir = join(workDir, String(rung.h) + 'p');
    await fs.mkdir(rungDir, { recursive: true });

    this.logger.log(
      'HLS transcode ' + recordingId + ': authoring rung ' + String(rung.h) + 'p',
    );
    await runFfmpegRung(sourcePath, rungDir, rung, probe.hasAudio);

    const files = await fs.readdir(rungDir);
    const segmentFiles = files.filter((f) => f.endsWith('.ts')).sort();
    const playlistFile = files.find((f) => f === 'playlist.m3u8');
    if (!playlistFile) {
      throw new Error(
        'ffmpeg did not emit playlist.m3u8 for rung ' + String(rung.h) + 'p',
      );
    }

    const keyPrefix =
      previewRecordingHlsPrefix(orgId, recordingId) + String(rung.h) + 'p/';

    // Upload segments first — a consumer reading the playlist before
    // the segments arrive would 404 otherwise.
    for (const segment of segmentFiles) {
      await this.storage.putObjectStream(
        keyPrefix + segment,
        createReadStream(join(rungDir, segment)),
        'video/mp2t',
      );
    }
    const playlistKey = keyPrefix + playlistFile;
    await this.storage.putObjectStream(
      playlistKey,
      createReadStream(join(rungDir, playlistFile)),
      'application/vnd.apple.mpegurl',
    );

    // Width is the source width scaled to the rung's height (preserving
    // aspect). Round to an even int so downstream metadata stays valid;
    // fall back to a square when the probe couldn't read dims.
    const scaledWidth =
      probe.width > 0 && probe.height > 0
        ? Math.max(2, Math.round((rung.h * probe.width) / probe.height / 2) * 2)
        : rung.h;

    this.logger.log(
      'HLS transcode ' + recordingId + ': uploaded rung ' + String(rung.h) +
        'p (' + String(segmentFiles.length) + ' segments)',
    );

    return { rung, playlistKey, scaledWidth };
  }

  private async markStatus(
    recordingId: string,
    organizationId: string,
    status: PreviewRecordingTranscodeStatus,
  ): Promise<void> {
    await this.repo.update(
      { id: recordingId, organizationId },
      { transcodeStatus: status },
    );
  }
}

// ────────────────────────────────────────────────────────────────────
// Module-level helpers (declared outside the class so tests can mock
// `fluent-ffmpeg` at the module boundary, exactly like the existing
// `media.processor.ts` and `preview-recording-thumbnail.processor.ts`).
// ────────────────────────────────────────────────────────────────────

interface VideoProbe {
  width: number;
  height: number;
  duration: number;
  hasAudio: boolean;
}

/** ffprobe → width/height/duration/audio-presence. */
function probeVideoDimensions(path: string): Promise<VideoProbe> {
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
      resolve({
        width,
        height,
        duration,
        hasAudio: audioStream !== undefined,
      });
    });
  });
}

/**
 * Runs `ffmpeg` on the source into `tmpDir`, emitting `playlist.m3u8`
 * + a fan of `segment-NNNNN.ts` files. Audio is AAC-128 when present;
 * otherwise the rung is muted. Mirrors the codec / preset / GOP /
 * keyframe-interval settings used by `media.processor.ts` so a single
 * CDN cache config can serve both pipelines identically.
 */
function runFfmpegRung(
  sourcePath: string,
  tmpDir: string,
  rung: PreviewRecordingHlsRung,
  hasAudio: boolean,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cmd = ffmpeg(sourcePath)
      .videoCodec('libx264')
      .videoFilter('scale=-2:' + String(rung.h))
      .addOptions([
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

/**
 * Authors the master manifest. Public for tests so the spec can assert
 * the `#EXT-X-STREAM-INF` line count + the relative variant paths.
 */
export function buildMasterManifest(
  variants: ReadonlyArray<{
    rung: PreviewRecordingHlsRung;
    playlistKey: string;
    scaledWidth: number;
  }>,
  hasAudio: boolean,
): string {
  const lines: string[] = ['#EXTM3U', '#EXT-X-VERSION:3'];
  for (const v of variants) {
    const codecs = hasAudio ? v.rung.codec + ',mp4a.40.2' : v.rung.codec;
    lines.push(
      '#EXT-X-STREAM-INF:BANDWIDTH=' +
        String(v.rung.bps) +
        ',RESOLUTION=' +
        String(v.scaledWidth) +
        'x' +
        String(v.rung.h) +
        ',CODECS="' +
        codecs +
        '"',
    );
    // Relative path inside the master.m3u8 directory.
    lines.push(String(v.rung.h) + 'p/playlist.m3u8');
  }
  return lines.join('\n') + '\n';
}

async function cleanupDir(dir: string): Promise<void> {
  // fs.rm with recursive+force handles the "dir already gone" race.
  await fs.rm(dir, { recursive: true, force: true });
}
