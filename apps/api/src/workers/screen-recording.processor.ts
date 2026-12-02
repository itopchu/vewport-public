import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import ffmpeg from 'fluent-ffmpeg';
import puppeteer, {
  type Browser,
  type CDPSession,
  type Page,
} from 'puppeteer-core';
import type { EnvConfig } from '../config/app.config';
import { MEDIA_STORAGE } from './storage/media-storage.token';
import type { MediaStorage } from './storage/media-storage.interface';
import { PreviewRecordingsService } from '../modules/preview-recordings/preview-recordings.service';
import {
  SCREEN_RECORDING_QUEUE,
  type ScreenRecordingJobData,
} from './screen-recording.constants';
import { IDLE_TUNED_WORKER_OPTIONS } from './worker-tuning.constants';

/**
 * Screen-capture recordings (SA-16 / ST-11) — the headless screen-recorder
 * CONSUMER.
 *
 * The player renders a screen's resolved content to the DOM (not a `<canvas>`),
 * so a screen cannot self-record via `canvas.captureStream()` the way the
 * designer does. Capture is therefore server-side: this worker launches a
 * headless Chromium at the screen's kiosk URL, records the live page, and PUTs
 * the result into the SAME `live_preview_recordings` storage slot the designer
 * recordings use — so the reused thumbnail + HLS + retention + share pipeline
 * runs unchanged once `finalize()` is called.
 *
 * Per job:
 *   1. Launch headless Chromium (puppeteer-core → chrome-headless-shell), with
 *      the viewport set to the screen's resolution so the capture matches the
 *      real display.
 *   2. Seed the short-lived RECORDER grant into the player's localStorage under
 *      the URL-scoped token key BEFORE the page boots, so the existing player
 *      boot path authenticates as the screen without a paired device (the
 *      ScreenTokenGuard accepts the `recv1.` grant on the content path).
 *   3. Record for `durationMs` via CDP `Page.startScreencast` → JPEG frames →
 *      fluent-ffmpeg → a VP8 `.webm` on disk.
 *   4. Upload the `.webm` to the recording row's `storage_key` (the slot
 *      `createPending` reserved) and call `finalize()`.
 *   5. On failure: mark the recording `failed`, clean temp files, and re-throw
 *      so BullMQ honours the queue's (single-attempt) retry policy.
 *
 * Graceful degradation: when Chromium or ffmpeg is missing (a dev box without
 * the recorder image) the launch/spawn rejects, we mark the recording failed,
 * and log a single warning instead of escalating — mirroring the
 * livestream-snapshot worker's `ffmpeg-missing` no-op posture.
 *
 * Tenant isolation: the recording row is resolved + finalized exclusively
 * through `PreviewRecordingsService`, every method of which is scoped by
 * `orgId`. The worker never reads a cross-org row.
 *
 * Registered ONLY when `RECORDER_WORKER_ENABLED=true` (the dedicated `recorder`
 * compose service); the api process leaves it off because it has no Chromium.
 * See WorkersModule.
 */
@Processor(SCREEN_RECORDING_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class ScreenRecordingProcessor extends WorkerHost {
  private readonly logger = new Logger(ScreenRecordingProcessor.name);

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    private readonly recordings: PreviewRecordingsService,
  ) {
    super();
  }

  /**
   * Build the kiosk URL the WORKER should navigate to: this process's own
   * `PLAYER_URL` + the job's slug + recorder token. The producer's baked URL
   * is only used for its slug — its origin reflects the API's network view,
   * not the recorder's (see captureToWebm).
   */
  private rebaseOntoLocalPlayer(
    slug: string,
    recorderToken: string,
    fallbackPlayerUrl: string,
  ): string {
    // Prefer the recorder's own PLAYER_URL (its network view of the player);
    // fall back to the producer's baked URL origin if it isn't configured.
    const configured = this.config.get('PLAYER_URL', { infer: true });
    const base = (configured ?? originOf(fallbackPlayerUrl)).replace(/\/+$/, '');
    const url = new URL(base + '/' + encodeURIComponent(slug));
    url.searchParams.set('recorderToken', recorderToken);
    // DEV: hand the in-network API/WS origins to the player. The player's
    // build-time VITE_API_URL points at localhost, which is the recorder
    // container (not the API) inside Docker; the player honours these only in
    // a dev build (see apps/player env.ts). Inert in prod — the configured
    // API_URL there is the public origin and the player ignores the params.
    const apiUrl = this.config.get('API_URL', { infer: true });
    if (apiUrl) {
      const base = apiUrl.replace(/\/+$/, '');
      // The player's VITE_API_URL carries the `/v1` global prefix, so the
      // override must too (the player composes apiUrl + '/screens/…'); the
      // WS URL carries no prefix.
      url.searchParams.set('recorderApi', base + '/v1');
      url.searchParams.set('recorderWs', base.replace(/^http/, 'ws'));
    }
    return url.toString();
  }

  async process(
    job: Job<ScreenRecordingJobData>,
  ): Promise<{ recorded: boolean; reason?: string }> {
    const { recordingId, orgId, screenId, durationMs, width, height } =
      job.data;
    this.logger.log(
      'Processing screen-recording job ' +
        String(job.id) +
        ' for screen ' +
        screenId +
        ' (recording ' +
        recordingId +
        ', org ' +
        orgId +
        ', ' +
        String(durationMs) +
        'ms, ' +
        String(width) +
        'x' +
        String(height) +
        ')',
    );

    // Resolve the row up front (org-scoped) so we have its storage key and can
    // fail fast if the recording was deleted between enqueue and dequeue.
    const recording = await this.recordings.findById(orgId, recordingId);
    if (!recording.storageKey) {
      await this.failQuietly(
        orgId,
        recordingId,
        'recording has no storage key — cannot upload capture',
      );
      return { recorded: false, reason: 'no-storage-key' };
    }
    const storageKey = recording.storageKey;

    let workDir: string | null = null;
    try {
      workDir = await mkdtemp(join(tmpdir(), 'sc-screen-rec-'));
      const outPath = join(workDir, 'capture.webm');

      await this.captureToWebm(job.data, outPath);

      const fileStat = await stat(outPath);
      if (fileStat.size === 0) {
        await this.failQuietly(
          orgId,
          recordingId,
          'capture produced a 0-byte file',
        );
        return { recorded: false, reason: 'empty-capture' };
      }

      // Upload the encoded webm directly into the reserved slot. This is the
      // server-side equivalent of the browser PUTting to the presigned URL —
      // the worker has the storage handle, so a direct putObject is simpler
      // and avoids re-presigning. The HLS worker uploads the same way.
      const buffer = await readFile(outPath);
      await this.storage.putObject(
        storageKey,
        buffer,
        'video/webm',
        buffer.length,
      );
      this.logger.log(
        'Uploaded screen capture for recording ' +
          recordingId +
          ' (' +
          String(buffer.length) +
          ' bytes) to ' +
          storageKey,
      );

      // Flip the row to ready + enqueue the reused thumbnail/HLS pipeline.
      await this.recordings.finalize(orgId, recordingId, {
        durationMs,
        sizeBytes: buffer.length,
        mimeType: 'video/webm',
      });
      this.logger.log(
        'Finalized screen recording ' +
          recordingId +
          ' for screen ' +
          screenId,
      );

      return { recorded: true };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      // A missing Chromium / ffmpeg binary in a non-recorder environment
      // should not spam the log as an error — mark failed + warn once, like
      // the livestream-snapshot worker's ffmpeg-missing path.
      if (isMissingBinary(err)) {
        this.logger.warn(
          'Chromium/ffmpeg unavailable — screen-recorder worker cannot capture (' +
            err.message +
            ')',
        );
        await this.failQuietly(orgId, recordingId, 'recorder binary missing');
        return { recorded: false, reason: 'binary-missing' };
      }
      this.logger.error(
        'Screen recording failed for recording ' +
          recordingId +
          ' (screen ' +
          screenId +
          '): ' +
          err.message,
        err.stack,
      );
      await this.failQuietly(orgId, recordingId, err.message);
      // Re-throw so BullMQ records the failure against the job (the queue is
      // single-attempt, so this does not loop).
      throw err;
    } finally {
      if (workDir) {
        await rm(workDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
    }
  }

  /**
   * Launch headless Chromium at the screen's kiosk URL, seed the recorder
   * grant, and screencast the live page into a `.webm` at `outPath`. Throws on
   * any browser / ffmpeg failure (the caller maps it to a failed recording).
   */
  private async captureToWebm(
    data: ScreenRecordingJobData,
    outPath: string,
  ): Promise<void> {
    const { playerUrl, recorderToken, durationMs, width, height } = data;
    const slug = recorderSlugFromUrl(playerUrl);
    // The job's URL was baked by the API from ITS OWN PLAYER_URL — a
    // host-facing origin the recorder container may not be able to reach
    // (dev: api bakes http://localhost:4402, but in-network the player is
    // http://player:4402). Re-base onto THIS worker's PLAYER_URL, keeping the
    // job's slug + token. In prod both processes share the same public
    // player origin, so this is a no-op there.
    const navUrl = this.rebaseOntoLocalPlayer(slug, recorderToken, playerUrl);
    const executablePath = this.config.get('RECORDER_CHROMIUM_PATH', {
      infer: true,
    });
    const framerate = this.config.get('RECORDER_FRAMERATE', { infer: true });

    let browser: Browser | null = null;
    try {
      browser = await puppeteer.launch({
        executablePath,
        headless: true,
        // `--no-sandbox` is required inside the container (no user namespaces);
        // the rest hardens a headless render in a constrained cgroup.
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--hide-scrollbars',
          '--mute-audio',
          '--autoplay-policy=no-user-gesture-required',
          '--window-size=' + String(width) + ',' + String(height),
        ],
        defaultViewport: { width, height },
      });

      const page = await browser.newPage();
      await page.setViewport({ width, height });

      // Diagnostics: surface the player's own console errors and any failed
      // requests in the recorder log. A capture that comes back blank is
      // almost always the player failing to reach the API or render — without
      // this the worker only sees a (valid) black frame and can't say why.
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          this.logger.warn('[player console] ' + msg.text());
        }
      });
      page.on('requestfailed', (req) => {
        this.logger.warn(
          '[player request failed] ' +
            req.url() +
            ' — ' +
            (req.failure()?.errorText ?? 'unknown'),
        );
      });

      // Seed the recorder grant into the player's URL-scoped localStorage token
      // bucket BEFORE any page script runs, so the existing player boot
      // (`resolveInitialToken`) authenticates as the screen instead of showing
      // the pairing screen. The player keys its token by the kiosk URL path
      // (`vewport.player.<slug>.token`); we mirror that exact key.
      const tokenKey = 'vewport.player.' + slug + '.token';
      // The callback body executes in the BROWSER, not Node, so the api's
      // server-only tsconfig (no DOM lib) has no `window`. Reach the page's
      // localStorage through `globalThis` with a narrow local type so the file
      // stays free of `any` and DOM-lib coupling.
      await page.evaluateOnNewDocument(
        (key: string, token: string): void => {
          const store = (
            globalThis as {
              localStorage?: { setItem(k: string, v: string): void };
            }
          ).localStorage;
          try {
            store?.setItem(key, token);
          } catch {
            // localStorage blocked — the page will fail to authenticate and
            // the capture will be of the pairing screen, which the caller
            // treats as a (logged) failed recording.
          }
        },
        tokenKey,
        recorderToken,
      );

      await page.goto(navUrl, {
        waitUntil: 'networkidle2',
        timeout: 30_000,
      });

      // Give the player a beat to resolve config + render the first frame
      // before we start the screencast, so the capture doesn't open on a blank
      // canvas. Short relative to the minimum supported capture window.
      await delay(1_500);

      await this.screencast(page, outPath, durationMs, framerate);
    } finally {
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
  }

  /**
   * Drive a CDP `Page.startScreencast` for `durationMs`, piping each acked JPEG
   * frame into a single fluent-ffmpeg pipeline that encodes a VP8 `.webm`.
   * Resolves once ffmpeg has flushed the output file.
   */
  private async screencast(
    page: Page,
    outPath: string,
    durationMs: number,
    framerate: number,
  ): Promise<void> {
    const client: CDPSession = await page.createCDPSession();
    const frameStream = new PassThrough();

    // fluent-ffmpeg consumes the JPEG image stream at a fixed input rate and
    // emits a constant-framerate webm. VP8 (libvpx) is broadly playable and is
    // exactly the codec the designer-recording pipeline already serves.
    const ffmpegDone = new Promise<void>((resolve, reject) => {
      ffmpeg(frameStream)
        .inputFormat('image2pipe')
        .inputOptions(['-framerate', String(framerate)])
        .videoCodec('libvpx')
        .outputOptions([
          '-pix_fmt',
          'yuv420p',
          '-b:v',
          '1M',
          '-deadline',
          'realtime',
          '-cpu-used',
          '5',
          '-an',
        ])
        .format('webm')
        .on('end', () => resolve())
        .on('error', (err: Error) => reject(err))
        .save(outPath);
    });

    // CDP emits a screencast frame only when the page PAINTS — static signage
    // (the common case: a design with no animation) paints once and then goes
    // silent, which would yield a one-frame, 0.1-second "video". So the CDP
    // handler only LATCHES the newest frame; the fixed-rate pacer below
    // writes the latched frame into ffmpeg every tick, repeating the last
    // paint until something changes. duration × framerate frames, always.
    let latest: Buffer | null = null;
    let cdpFrames = 0;
    client.on('Page.screencastFrame', (frame: ScreencastFrame): void => {
      cdpFrames += 1;
      latest = Buffer.from(frame.data, 'base64');
      // Ack so Chromium keeps emitting frames; a missing ack stalls the cast.
      client
        .send('Page.screencastFrameAck', { sessionId: frame.sessionId })
        .catch(() => undefined);
    });

    await client.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 80,
      everyNthFrame: 1,
    });

    const tickMs = 1000 / framerate;
    const totalFrames = Math.max(1, Math.round((durationMs / 1000) * framerate));
    // Hard deadline: if the page NEVER paints (latest stays null) the pacer
    // can't make progress — bail out after the duration plus a grace window
    // and let the empty-capture check downstream mark the recording failed.
    const deadline = Date.now() + durationMs + 30_000;
    let written = 0;
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (latest) {
          frameStream.write(latest);
          written += 1;
        }
        if (written >= totalFrames || Date.now() > deadline) {
          clearInterval(timer);
          resolve();
        }
      }, tickMs);
    });

    await client.send('Page.stopScreencast').catch(() => undefined);
    // Close the input so ffmpeg drains the buffered frames and finalizes the
    // webm. Detach the CDP session afterwards (best-effort).
    frameStream.end();
    await client.detach().catch(() => undefined);

    await ffmpegDone;
    this.logger.log(
      'Screencast wrote ' +
        String(written) +
        ' frames (' +
        String(cdpFrames) +
        ' CDP paints) over ' +
        String(durationMs) +
        'ms',
    );
  }

  /**
   * Mark a recording failed without letting a secondary failure (e.g. the row
   * was already deleted) mask the primary error. Never throws.
   */
  private async failQuietly(
    orgId: string,
    recordingId: string,
    reason: string,
  ): Promise<void> {
    try {
      await this.recordings.markFailed(orgId, recordingId, reason);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Could not mark recording ' +
          recordingId +
          ' failed (' +
          reason +
          '): ' +
          err.message,
      );
    }
  }
}

/**
 * Subset of the CDP `Page.screencastFrame` event payload we consume. Typed
 * locally so the processor stays free of `any` while puppeteer-core types the
 * event listener loosely.
 */
interface ScreencastFrame {
  data: string;
  sessionId: number;
}

/**
 * The player's localStorage token bucket is keyed by the kiosk URL's slug
 * segments. The recorder URL is `<PLAYER_URL>/<slug>?recorderToken=…`, so the
 * slug is the last path segment. Returns the URL-encoded-decoded slug used to
 * build the storage key.
 */
function recorderSlugFromUrl(playerUrl: string): string {
  try {
    const url = new URL(playerUrl);
    const segments = url.pathname.split('/').filter((s) => s.length > 0);
    const last = segments[segments.length - 1];
    return last ? decodeURIComponent(last) : '__nourl__';
  } catch {
    return '__nourl__';
  }
}

/** The scheme+host of a URL (no path/query), or the input unchanged if unparseable. */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/** True when the error looks like a missing Chromium / ffmpeg binary. */
function isMissingBinary(err: Error): boolean {
  return /ENOENT|spawn ffmpeg|spawn .*chrom|Could not find (Chrome|browser)|executablePath/i.test(
    err.message,
  );
}

/** Promise-based delay. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
