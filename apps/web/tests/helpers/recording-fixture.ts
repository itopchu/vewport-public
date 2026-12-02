import { promises as fs } from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from '@playwright/test';

/**
 * Phase 8.1 Track C — fixture helper that produces a real, ffmpeg-decodable
 * `.webm` byte buffer for the recordings E2E spec.
 *
 * Why this isn't a static binary checked into the repo: the post-finalize
 * thumbnail worker (Session 8.0 Track A) shells out to ffmpeg for the
 * first-frame JPEG. A hand-rolled WebM container with a synthetic frame
 * tends to fail one of ffmpeg's checks (timecode parity, codec private
 * data, cluster ordering) and silently leaves `thumbnail_storage_key`
 * NULL — which would mask a regression in the worker as a "fixture
 * unsuitable" failure. The reliable answer is to record an actual webm
 * via Chromium's fake-media-stream + `MediaRecorder` once, then reuse
 * the bytes across all four cases.
 *
 * The helper:
 *   1. Launches a one-shot Chromium with `--use-fake-device-for-media-stream`
 *      + `--use-fake-ui-for-media-stream` so `getUserMedia` resolves with
 *      a synthetic 320x240 video track instead of prompting / failing.
 *   2. Navigates `about:blank`, opens a `MediaRecorder` over the fake
 *      track, runs for `RECORDING_MS` ms, and harvests the chunks.
 *   3. Reads the resulting Blob in-page, transfers the bytes back as a
 *      base64 string, and decodes to a Node Buffer.
 *   4. Caches the bytes on disk at `apps/web/tests/fixtures/recording-sample.webm`
 *      so subsequent test runs skip the launch + recording loop entirely.
 *
 * The cached file is intentionally NOT committed (it's regenerated on
 * the first run and ~50–200 KB depending on the host's webm encoder).
 */

const RECORDING_MS = 1200;
const FIXTURE_RELATIVE_PATH = path.join(
  '..',
  'fixtures',
  'recording-sample.webm',
);

/** Resolve the absolute path of the cached webm fixture. */
function fixturePath(): string {
  return path.resolve(__dirname, FIXTURE_RELATIVE_PATH);
}

/**
 * Returns a real webm Buffer suitable for the recordings E2E. Uses an
 * on-disk cache to amortise the ~3s recording startup across runs; if
 * the cache is missing or empty, regenerates it via Chromium.
 */
export async function getRecordingFixture(): Promise<Buffer> {
  const target = fixturePath();
  try {
    const cached = await fs.readFile(target);
    if (cached.length > 1024) {
      return cached;
    }
  } catch {
    // miss — fall through to regeneration
  }

  const fresh = await generateWebmViaChromium();
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, fresh);
  return fresh;
}

/**
 * Launches a dedicated Chromium with fake-media flags, records a short
 * webm via MediaRecorder, and returns the bytes. Always closes the
 * browser before returning, even on error.
 */
async function generateWebmViaChromium(): Promise<Buffer> {
  let browser: Browser | null = null;
  try {
    // `navigator.mediaDevices` is undefined on `about:blank` (not a
     // secure context). The fake-media flags only matter once getUserMedia
     // is callable, so we pin the page to a known-secure origin:
     //   1. localhost is treated as secure by Chromium regardless of scheme.
     //   2. `data:text/html,...` is NOT secure, so it would re-trigger the
     //      same `mediaDevices === undefined` error.
     // Using the live web origin (4401) requires the stack to be up — but
     // Track C is already gated on `SC_LIVE_STACK=1`, so this is the
     // simplest reliable answer.
    const targetOrigin = (
      process.env['WEB_BASE_URL'] ?? 'http://localhost:4401'
    ).replace(/\/$/, '');
    browser = await chromium.launch({
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    // We don't need the page DOM — just a secure origin to host
    // getUserMedia. `domcontentloaded` is enough; bail if the navigation
    // takes longer than 5s (the stack is already validated by the smoke
    // wrapper, so this is a guard against pathological cases).
    await page.goto(targetOrigin, {
      waitUntil: 'domcontentloaded',
      timeout: 5_000,
    });

    const base64 = await page.evaluate(async (durationMs: number) => {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 320, height: 240 },
        audio: false,
      });

      const chunks: Blob[] = [];
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
        ? 'video/webm;codecs=vp8'
        : 'video/webm';
      const recorder = new MediaRecorder(stream, { mimeType });
      recorder.ondataavailable = (event: BlobEvent): void => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };
      recorder.start();
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, durationMs);
      });
      await new Promise<void>((resolve) => {
        recorder.onstop = (): void => resolve();
        recorder.stop();
      });
      stream.getTracks().forEach((track) => track.stop());

      const blob = new Blob(chunks, { type: mimeType });
      const buf = await blob.arrayBuffer();
      // Convert the ArrayBuffer to a base64 string so the value
      // crosses the page-evaluate boundary cleanly.
      let binary = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.byteLength; i += 1) {
        binary += String.fromCharCode(bytes[i] as number);
      }
      // eslint-disable-next-line no-undef
      return btoa(binary);
    }, RECORDING_MS);

    return Buffer.from(base64, 'base64');
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }
}
