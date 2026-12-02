import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { disposeVideoElement, mountVideoSource, renderVideoElement } from '../elements/video';
import { video as videoFixture } from './fixtures';

/**
 * renderer HLS mount + recovery tests.
 *
 * Resolution paths:
 *   1. Supported MSE → hls.js, even with a native capability hint.
 *   2. Native-only HLS → direct `video.src` with one raw-source fallback.
 *   3. No `hlsManifestUrl` → fallback to raw MP4 src.
 *
 * Plus the 24/7 hardening (perf/robustness pass): a kiosk-tuned config is
 * passed to the hls.js constructor, and fatal hls.js errors are recovered
 * (network → backed-off `startLoad`, media → `recoverMediaError`) with a
 * budget that a single buffered fragment refunds. Once a *sustained* outage
 * exhausts the budget, the mount DISPOSES hls.js and falls back to the raw
 * progressive src (the SW-cached mp4 — the offline safety net), at most once
 * per mount; `onFatal` fires only when that fallback also errors.
 */

interface HlsErrorData {
  type: string;
  details?: string;
  fatal: boolean;
}
type HlsHandler = (event: string, data: HlsErrorData) => void;

interface FakeHlsInstance {
  loadSource: ReturnType<typeof vi.fn>;
  attachMedia: ReturnType<typeof vi.fn>;
  startLoad: ReturnType<typeof vi.fn>;
  recoverMediaError: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  config: unknown;
  emit: (event: string, data?: HlsErrorData) => void;
}

const EVENTS = { ERROR: 'hlsError', FRAG_BUFFERED: 'hlsFragBuffered' };
const ERROR_TYPES = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };

// Slightly more than the 30s backoff cap so each loop iteration's
// scheduled retry definitely fires before the next error is emitted.
const MAX_BACKOFF_PLUS = 31_000;

const hlsInstances: FakeHlsInstance[] = [];
let hlsSupported = true;

vi.mock('hls.js', () => {
  class Hls {
    static isSupported(): boolean {
      return hlsSupported;
    }
    static Events = EVENTS;
    static ErrorTypes = ERROR_TYPES;
    loadSource = vi.fn();
    attachMedia = vi.fn();
    startLoad = vi.fn();
    recoverMediaError = vi.fn();
    destroy = vi.fn();
    config: unknown;
    private handlers = new Map<string, HlsHandler[]>();
    constructor(config?: unknown) {
      this.config = config;
      hlsInstances.push(this as unknown as FakeHlsInstance);
    }
    on(event: string, cb: HlsHandler): void {
      const list = this.handlers.get(event) ?? [];
      list.push(cb);
      this.handlers.set(event, list);
    }
    emit(event: string, data?: HlsErrorData): void {
      for (const cb of this.handlers.get(event) ?? []) {
        cb(event, data as HlsErrorData);
      }
    }
  }
  return { default: Hls };
});

const MANIFEST = 'https://cdn.example/asset-1/master.m3u8';
const RAW = 'https://cdn.example/asset-1/raw.mp4';
const netErr = (fatal = true): HlsErrorData => ({
  type: ERROR_TYPES.NETWORK_ERROR,
  details: 'fragLoadError',
  fatal,
});
const mediaErr = (): HlsErrorData => ({
  type: ERROR_TYPES.MEDIA_ERROR,
  details: 'bufferStalledError',
  fatal: true,
});

describe('mountVideoSource — HLS mount', () => {
  let video: HTMLVideoElement;

  beforeEach(() => {
    hlsInstances.length = 0;
    hlsSupported = true;
    video = document.createElement('video');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('native-only HLS sets video.src directly when MSE is unavailable', async () => {
    hlsSupported = false;
    vi.spyOn(video, 'canPlayType').mockReturnValue('probably');
    const cleanup = await mountVideoSource(video, MANIFEST, RAW);
    expect(video.src).toContain('master.m3u8');
    expect(hlsInstances.length).toBe(0);
    cleanup();
  });

  it('prefers supported MSE even when a browser advertises native HLS as maybe', async () => {
    vi.spyOn(video, 'canPlayType').mockReturnValue('maybe');
    const cleanup = await mountVideoSource(video, MANIFEST, RAW);
    expect(hlsInstances).toHaveLength(1);
    expect(hlsInstances[0]?.loadSource).toHaveBeenCalledWith(MANIFEST);
    cleanup();
  });

  it('the design-video caller defers element errors until the HLS raw fallback also fails', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const object = videoFixture({ id: 'design-hls', src: RAW });
    object.data = { ...object.data, videoConfig: { src: RAW, hlsManifestUrl: MANIFEST } };
    const failed = vi.fn(), element = renderVideoElement(object, { onAssetError: failed }) as HTMLVideoElement;
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(hlsInstances).toHaveLength(1);
    element.dispatchEvent(new Event('error')); expect(failed).not.toHaveBeenCalled();
    hlsInstances[0]?.emit(EVENTS.ERROR, { type: 'unrecoverable', fatal: true });
    expect(element.src).toBe(RAW); expect(failed).not.toHaveBeenCalled();
    element.dispatchEvent(new Event('error')); element.dispatchEvent(new Event('error'));
    expect(failed).toHaveBeenCalledTimes(1); disposeVideoElement(element);
  });

  it('native failure tries raw playback before reporting one terminal failure', async () => {
    hlsSupported = false;
    vi.spyOn(video, 'canPlayType').mockReturnValue('probably');
    vi.spyOn(video, 'load').mockImplementation(() => undefined);
    vi.spyOn(video, 'play').mockResolvedValue(undefined);
    const fatal = vi.fn(), cleanup = await mountVideoSource(video, MANIFEST, RAW, fatal);
    video.dispatchEvent(new Event('error'));
    expect(video.src).toBe(RAW); expect(fatal).not.toHaveBeenCalled();
    video.dispatchEvent(new Event('error')); video.dispatchEvent(new Event('error'));
    expect(fatal).toHaveBeenCalledTimes(1); cleanup();
  });

  it('native disposal removes its source-error listener', async () => {
    hlsSupported = false; vi.spyOn(video, 'canPlayType').mockReturnValue('probably');
    const fatal = vi.fn(), cleanup = await mountVideoSource(video, MANIFEST, RAW, fatal);
    cleanup(); video.dispatchEvent(new Event('error'));
    expect(video.src).toBe(MANIFEST); expect(fatal).not.toHaveBeenCalled();
  });

  it('unsupported HLS still reports a terminal raw-source error only once', async () => {
    hlsSupported = false; vi.spyOn(video, 'canPlayType').mockReturnValue('');
    const fatal = vi.fn(), cleanup = await mountVideoSource(video, MANIFEST, RAW, fatal);
    video.dispatchEvent(new Event('error')); video.dispatchEvent(new Event('error'));
    expect(video.src).toBe(RAW); expect(fatal).toHaveBeenCalledTimes(1); cleanup();
  });

  it('non-Safari loads via hls.js with a kiosk-tuned config', async () => {
    vi.spyOn(video, 'canPlayType').mockReturnValue('');
    const cleanup = await mountVideoSource(video, MANIFEST, RAW);
    expect(hlsInstances.length).toBe(1);
    const inst = hlsInstances[0]!;
    expect(inst.loadSource).toHaveBeenCalledWith(MANIFEST);
    expect(inst.attachMedia).toHaveBeenCalledWith(video);
    // Kiosk hardening: no back-buffer growth, worker on, bounded buffer.
    expect(inst.config).toMatchObject({
      backBufferLength: 0,
      enableWorker: true,
      maxBufferLength: 20,
      liveSyncDurationCount: 3,
    });
    cleanup();
    expect(inst.destroy).toHaveBeenCalledTimes(1);
  });

  it('no hlsManifestUrl falls back to raw src', async () => {
    vi.spyOn(video, 'canPlayType').mockReturnValue('');
    const cleanup = await mountVideoSource(video, undefined, RAW);
    expect(video.src).toContain('raw.mp4');
    expect(hlsInstances.length).toBe(0);
    cleanup();
  });
});

describe('mountVideoSource — HLS fatal-error recovery', () => {
  let video: HTMLVideoElement;

  beforeEach(() => {
    vi.useFakeTimers();
    hlsInstances.length = 0;
    video = document.createElement('video');
    vi.spyOn(video, 'canPlayType').mockReturnValue('');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ignores non-fatal errors (hls.js self-heals those)', async () => {
    const onFatal = vi.fn();
    await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    inst.emit(EVENTS.ERROR, netErr(false));
    vi.advanceTimersByTime(60_000);
    expect(inst.startLoad).not.toHaveBeenCalled();
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('recovers a fatal network error with exponential backoff', async () => {
    const onFatal = vi.fn();
    await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;

    inst.emit(EVENTS.ERROR, netErr());
    expect(inst.startLoad).not.toHaveBeenCalled(); // deferred by backoff
    vi.advanceTimersByTime(999);
    expect(inst.startLoad).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); // 1000ms → first retry
    expect(inst.startLoad).toHaveBeenCalledTimes(1);

    inst.emit(EVENTS.ERROR, netErr());
    vi.advanceTimersByTime(1999);
    expect(inst.startLoad).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1); // 2000ms → second retry (exponential)
    expect(inst.startLoad).toHaveBeenCalledTimes(2);
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('falls back to the raw src once the network budget is exhausted (no failure emitted)', async () => {
    const onFatal = vi.fn();
    await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    // 6 retries allowed; the 7th fatal network error gives up on hls…
    for (let i = 0; i < 6; i += 1) {
      inst.emit(EVENTS.ERROR, netErr());
      vi.advanceTimersByTime(MAX_BACKOFF_PLUS);
    }
    expect(inst.startLoad).toHaveBeenCalledTimes(6);
    expect(video.src).not.toContain('raw.mp4');
    inst.emit(EVENTS.ERROR, netErr());
    // …and drops to progressive playback: hls.js disposed, raw src mounted,
    // and NO failure emitted — the SW-cached mp4 may play fine offline.
    expect(inst.destroy).toHaveBeenCalledTimes(1);
    expect(video.src).toContain('raw.mp4');
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('a buffered fragment refunds the budget (only sustained outages give up)', async () => {
    const onFatal = vi.fn();
    await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    for (let i = 0; i < 6; i += 1) {
      inst.emit(EVENTS.ERROR, netErr());
      vi.advanceTimersByTime(MAX_BACKOFF_PLUS);
    }
    // Stream recovered at least one fragment → budget resets.
    inst.emit(EVENTS.FRAG_BUFFERED);
    inst.emit(EVENTS.ERROR, netErr());
    vi.advanceTimersByTime(MAX_BACKOFF_PLUS);
    expect(onFatal).not.toHaveBeenCalled();
    expect(inst.startLoad).toHaveBeenCalledTimes(7);
  });

  it('recovers a fatal media error, then falls back to raw after the budget', async () => {
    const onFatal = vi.fn();
    await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    inst.emit(EVENTS.ERROR, mediaErr());
    inst.emit(EVENTS.ERROR, mediaErr());
    inst.emit(EVENTS.ERROR, mediaErr());
    expect(inst.recoverMediaError).toHaveBeenCalledTimes(3);
    expect(video.src).not.toContain('raw.mp4');
    inst.emit(EVENTS.ERROR, mediaErr());
    expect(inst.destroy).toHaveBeenCalledTimes(1);
    expect(video.src).toContain('raw.mp4');
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('falls back to raw immediately on an unknown fatal error type', async () => {
    const onFatal = vi.fn();
    await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    inst.emit(EVENTS.ERROR, {
      type: 'otherError',
      details: 'keySystemError',
      fatal: true,
    });
    expect(inst.destroy).toHaveBeenCalledTimes(1);
    expect(video.src).toContain('raw.mp4');
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('emits onFatal only when the raw fallback ALSO errors', async () => {
    const onFatal = vi.fn();
    await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    inst.emit(EVENTS.ERROR, {
      type: 'otherError',
      details: 'keySystemError',
      fatal: true,
    });
    expect(video.src).toContain('raw.mp4');
    expect(onFatal).not.toHaveBeenCalled();
    // The progressive fallback itself fails to load (asset truly dead).
    video.dispatchEvent(new Event('error'));
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(onFatal.mock.calls[0]![0]).toBeInstanceOf(Error);
    expect((onFatal.mock.calls[0]![0] as Error).message).toContain(
      'raw fallback failed',
    );
    expect((onFatal.mock.calls[0]![0] as Error).message).toContain(
      'fatal otherError',
    );
    // One-shot: a second element error never double-emits.
    video.dispatchEvent(new Event('error'));
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it('performs at most one fallback per mount (later fatal errors are inert)', async () => {
    const onFatal = vi.fn();
    await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    inst.emit(EVENTS.ERROR, {
      type: 'otherError',
      details: 'keySystemError',
      fatal: true,
    });
    expect(inst.destroy).toHaveBeenCalledTimes(1);
    expect(video.src).toContain('raw.mp4');
    // Further fatal errors after the fallback change nothing: no second
    // destroy, no retry timers, no failure emission.
    inst.emit(EVENTS.ERROR, netErr());
    inst.emit(EVENTS.ERROR, mediaErr());
    vi.advanceTimersByTime(60_000);
    expect(inst.destroy).toHaveBeenCalledTimes(1);
    expect(inst.startLoad).not.toHaveBeenCalled();
    expect(inst.recoverMediaError).not.toHaveBeenCalled();
    expect(video.src).toContain('raw.mp4');
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('the disposer clears the fallback error listener (no post-teardown onFatal)', async () => {
    const onFatal = vi.fn();
    const cleanup = await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    inst.emit(EVENTS.ERROR, {
      type: 'otherError',
      details: 'keySystemError',
      fatal: true,
    });
    expect(video.src).toContain('raw.mp4');
    cleanup();
    // A consumer teardown (removeAttribute('src') + load()) can fire 'error'
    // on the element — after cleanup that must never surface as a failure.
    video.dispatchEvent(new Event('error'));
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('a pending backoff retry is cancelled by dispose (no post-teardown startLoad)', async () => {
    const onFatal = vi.fn();
    const cleanup = await mountVideoSource(video, MANIFEST, RAW, onFatal);
    const inst = hlsInstances[0]!;
    inst.emit(EVENTS.ERROR, netErr()); // schedules a 1s backoff
    cleanup(); // tears down before the timer fires
    vi.advanceTimersByTime(60_000);
    expect(inst.startLoad).not.toHaveBeenCalled();
    expect(inst.destroy).toHaveBeenCalledTimes(1);
  });
});
