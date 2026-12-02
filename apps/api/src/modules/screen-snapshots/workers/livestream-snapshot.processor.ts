import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import ffmpeg from 'fluent-ffmpeg';
import { Repository } from 'typeorm';
import { Screen } from '../../screens/entities/screen.entity';
import { MEDIA_STORAGE } from '../../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { ScreenSnapshotsService } from '../screen-snapshots.service';
import { SnapshotState } from '../dto/snapshot-state.enum';
import {
  LIVESTREAM_SNAPSHOT_LONG_EDGE,
  LIVESTREAM_SNAPSHOT_MAX_BYTES,
  LIVESTREAM_SNAPSHOT_QUEUE,
  type LivestreamSnapshotJobData,
} from './livestream-snapshot.constants';
import { IDLE_TUNED_WORKER_OPTIONS } from '../../../workers/worker-tuning.constants';

/**
 * Phase C — pull one low-resolution frame from the screen's HLS source
 * and upload it through the same storage slot Phase A established. The
 * player can't capture livestream content client-side (third-party HLS
 * is almost always CORS-tainted) so this worker provides parity for
 * livestream screens.
 *
 * Idempotent: hashes the JPEG bytes and skips the bucket PUT entirely
 * when the hash matches the last successful commit for that screen.
 *
 * Graceful when ffmpeg is missing: the spawn rejects with ENOENT, we
 * log a warning, and BullMQ marks the job failed without retrying past
 * the configured attempts. In dev (where ffmpeg may not be installed)
 * this just no-ops — production needs ffmpeg on PATH.
 */
@Processor(LIVESTREAM_SNAPSHOT_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class LivestreamSnapshotProcessor extends WorkerHost {
  private readonly logger = new Logger(LivestreamSnapshotProcessor.name);

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    private readonly snapshots: ScreenSnapshotsService,
  ) {
    super();
  }

  async process(job: Job<LivestreamSnapshotJobData>): Promise<{ committed: boolean; reason?: string }> {
    const { screenId, organizationId, hlsUrl } = job.data;
    this.logger.log(
      'Processing livestream-snapshot job ' + String(job.id) +
        ' for screen ' + screenId,
    );

    // Re-fetch — guards against the override URL changing between enqueue
    // and dequeue, and against a screen having been deleted in flight.
    // (Phase 7: the captured direct-URL field is emergency_override_url;
    // the legacy current_livestream_url column was dropped.)
    const screen = await this.screenRepo.findOne({
      where: { id: screenId, organizationId },
    });
    if (!screen) {
      return { committed: false, reason: 'screen-deleted' };
    }
    if (screen.emergencyOverrideUrl !== hlsUrl) {
      return { committed: false, reason: 'url-changed' };
    }

    // Phase D — iframe embeds (YouTube, Vimeo, a full webpage) cannot
    // be frame-extracted by ffmpeg. Detect those by extension and
    // commit the `unavailable_iframe` sentinel instead so the dashboard
    // can render an explicit "Preview unavailable for embedded content"
    // placeholder rather than letting ffmpeg fail in a loop.
    if (!isHlsUrl(hlsUrl)) {
      if (screen.snapshotState !== SnapshotState.UNAVAILABLE_IFRAME) {
        await this.screenRepo.update(
          { id: screen.id },
          {
            snapshotKey: null,
            snapshotContentHash: null,
            snapshotUpdatedAt: new Date(),
            snapshotState: SnapshotState.UNAVAILABLE_IFRAME,
          },
        );
        this.logger.log(
          'Livestream URL is an iframe embed for screen ' + screenId +
            ' — committed unavailable_iframe sentinel',
        );
      }
      return { committed: false, reason: 'iframe-embed' };
    }

    let workDir: string | null = null;
    try {
      workDir = await mkdtemp(join(tmpdir(), 'sc-livestream-snap-'));
      const outPath = join(workDir, 'frame.jpg');
      await extractFrame(hlsUrl, outPath);

      const buffer = await readFile(outPath);
      if (buffer.length === 0) {
        return { committed: false, reason: 'empty-frame' };
      }
      if (buffer.length > LIVESTREAM_SNAPSHOT_MAX_BYTES) {
        this.logger.warn(
          'Frame for screen ' + screenId +
            ' exceeded cap (' + String(buffer.length) + ' bytes); skipping',
        );
        return { committed: false, reason: 'oversize' };
      }
      const hash = createHash('sha256').update(buffer).digest('hex');
      if (screen.snapshotContentHash === hash) {
        return { committed: false, reason: 'dedup' };
      }

      const key = this.snapshots.snapshotKeyFor(screen);
      await this.storage.putObject(key, buffer, 'image/jpeg', buffer.length);

      await this.screenRepo.update(
        { id: screen.id },
        {
          snapshotKey: key,
          snapshotUpdatedAt: new Date(),
          snapshotContentHash: hash,
          snapshotState: SnapshotState.AVAILABLE,
        },
      );
      this.logger.log(
        'Livestream snapshot committed for screen ' + screenId +
          ' bytes=' + String(buffer.length),
      );
      return { committed: true };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      // ENOENT on ffmpeg spawn happens in dev where the binary isn't
      // installed. Don't escalate — let BullMQ exhaust attempts and move
      // on rather than spamming the log.
      if (/ENOENT|spawn ffmpeg/i.test(err.message)) {
        this.logger.warn('ffmpeg binary unavailable — livestream-snapshot worker noop');
        return { committed: false, reason: 'ffmpeg-missing' };
      }
      this.logger.warn(
        'Livestream snapshot failed for screen ' + screenId + ': ' + err.message,
      );
      throw error; // let BullMQ retry
    } finally {
      if (workDir) {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}

/**
 * True when the URL is plausibly an HLS playlist (or DASH manifest)
 * ffmpeg can pull. False for everything that needs to be rendered by
 * a browser (YouTube, Vimeo, arbitrary webpages).
 */
export function isHlsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.toLowerCase();
    if (path.endsWith('.m3u8') || path.endsWith('.mpd')) return true;
    // Common short URLs the dashboard might accept (e.g. CDN slugs that
    // proxy to .m3u8 without the extension). Treat them as HLS when the
    // path explicitly contains the marker.
    if (path.includes('/hls/') || path.includes('/manifest')) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Extract a single JPEG frame from an HLS stream into `outPath`. Exported
 * so tests can vi.mock fluent-ffmpeg at the module level.
 */
export function extractFrame(hlsUrl: string, outPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(hlsUrl)
      .inputOptions([
        // Seek into the stream a beat so we don't catch the I-frame
        // setup garbage at the very start.
        '-ss', '1',
      ])
      .outputOptions([
        '-vframes', '1',
        '-vf', 'scale=' + String(LIVESTREAM_SNAPSHOT_LONG_EDGE) + ':-2',
        '-q:v', '6',
      ])
      .on('end', () => resolve())
      .on('error', (err: Error) => reject(err))
      .save(outPath);
  });
}
