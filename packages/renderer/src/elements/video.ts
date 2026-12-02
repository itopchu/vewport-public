import { applyBox, resolveBox } from '../box';
import { autoplayBlockedError } from '../types';
import type { FabricObjectBase, RenderOptions } from '../types';

interface VideoConfig {
  src: string;
  hlsManifestUrl: string | undefined;
  autoplay: boolean;
  loop: boolean;
  muted: boolean;
  volume?: number;
  /** Still-frame poster painted until the first frame decodes. */
  posterUrl?: string;
}

/**
 * Per-element cleanup map. When a video node switches source (or is
 * disposed) we have to tear down the underlying `hls.js` instance —
 * otherwise it leaks a MediaSource + its SegmentLoader and keeps buffering
 * forever. Keyed by the HTMLVideoElement itself so there's no stale-id risk.
 */
const hlsDisposers = new WeakMap<HTMLVideoElement, () => void>();
const mountedSources = new WeakMap<HTMLVideoElement, string>();

interface VideoConfigInput {
  src?: unknown;
  hlsManifestUrl?: unknown;
  autoplay?: unknown;
  loop?: unknown;
  muted?: unknown;
  volume?: unknown;
  posterUrl?: unknown;
}

function extractVideoConfig(obj: FabricObjectBase): VideoConfig | null {
  const raw = obj.data?.videoConfig as VideoConfigInput | undefined;
  if (!raw || typeof raw.src !== 'string') {
    return null;
  }
  return {
    src: raw.src,
    hlsManifestUrl:
      typeof raw.hlsManifestUrl === 'string' && raw.hlsManifestUrl.length > 0
        ? raw.hlsManifestUrl
        : undefined,
    autoplay: raw.autoplay !== false,
    loop: raw.loop !== false,
    muted: raw.muted !== false,
    volume: typeof raw.volume === 'number' ? raw.volume : undefined,
    posterUrl:
      typeof raw.posterUrl === 'string' && raw.posterUrl.length > 0
        ? raw.posterUrl
        : undefined,
  };
}

/**
 * The slice of hls.js we depend on. hls.js is a dynamic, optional import
 * (kept out of the static graph so an offline build still compiles), so
 * we hand-type only the surface we touch rather than pull its types.
 */
interface HlsErrorData {
  type: string;
  details?: string;
  fatal: boolean;
}
interface HlsInstance {
  loadSource: (url: string) => void;
  attachMedia: (el: HTMLVideoElement) => void;
  startLoad: (startPosition?: number) => void;
  recoverMediaError: () => void;
  on: (event: string, cb: (event: string, data: HlsErrorData) => void) => void;
  destroy: () => void;
}
/**
 * Minimal shape of the hls.js XHR loader context we touch in `xhrSetup`.
 * hls.js calls `xhrSetup(xhr, url)` before sending each request, letting us
 * set auth headers + credential mode on the underlying XMLHttpRequest.
 */
interface HlsKioskConfig {
  enableWorker: boolean;
  backBufferLength: number;
  maxBufferLength: number;
  maxMaxBufferLength: number;
  liveSyncDurationCount: number;
  liveMaxLatencyDurationCount: number;
  fragLoadingMaxRetry: number;
  manifestLoadingMaxRetry: number;
  levelLoadingMaxRetry: number;
  /**
   * Cap the selected rendition to the player element's displayed size, so a
   * tile/zone (or a sub-4K panel) never pulls the 4K rung it can't show —
   * bandwidth multiplies across a wall, making per-viewport capping the
   * highest-leverage saving.
   */
  capLevelToPlayerSize?: boolean;
  /** Per-request hook to inject auth headers / credential mode. */
  xhrSetup?: (xhr: XMLHttpRequest, url: string) => void;
}

/**
 * Auth applied to a stream's HTTP fetches, mirroring
 * `ResolvedStreamAuth` from `@vewport/shared-types` (kept structurally
 * local so the renderer stays dependency-light). When `mode === 'headers'`,
 * each header is set via `xhr.setRequestHeader` and `withCredentials`
 * toggles the XHR credential mode.
 */
export type StreamSourceAuth =
  | { mode: 'none' }
  | { mode: 'signedUrl'; expiresAt: string }
  | { mode: 'headers'; headers: Record<string, string>; withCredentials: boolean };
interface HlsStatic {
  new (config?: Partial<HlsKioskConfig>): HlsInstance;
  isSupported: () => boolean;
  Events: { ERROR: string; FRAG_BUFFERED: string };
  ErrorTypes: { NETWORK_ERROR: string; MEDIA_ERROR: string };
}

/**
 * hls.js defaults are tuned for a seekable VOD player in a browser tab,
 * not a screen that plays the same stream for weeks unattended. The
 * defaults retain every played segment (`backBufferLength`), pre-buffer
 * generously, and can drift arbitrarily far behind a live edge. On a
 * 24/7 kiosk that is steady memory growth and ever-growing latency.
 */
const KIOSK_HLS_CONFIG: HlsKioskConfig = {
  enableWorker: true,
  // Signage never seeks backward — retaining played segments is pure
  // memory growth on a screen that runs for weeks. Drop them at once.
  backBufferLength: 0,
  // Bound the forward buffer; the default lets it grow large.
  maxBufferLength: 20,
  maxMaxBufferLength: 60,
  // Live program streams: stay near the edge. If the device stalls
  // (CPU spike) and falls behind, jump forward rather than accumulate
  // unbounded latency.
  liveSyncDurationCount: 3,
  liveMaxLatencyDurationCount: 10,
  // Be generous with transient-failure retries before the ERROR handler
  // has to declare the stream fatal — a blip at 3am must self-heal.
  fragLoadingMaxRetry: 6,
  manifestLoadingMaxRetry: 6,
  levelLoadingMaxRetry: 6,
  // Never fetch a rendition larger than the element actually displays — a
  // cropped wall tile or a 1080p panel shouldn't pull the 4K rung. Bandwidth
  // multiplies across screens, so this is the cheapest real saving.
  capLevelToPlayerSize: true,
};

// Recovery budget for *fatal* hls.js errors. A budget is consumed only by
// a sustained outage: a single successfully buffered fragment resets it
// (see FRAG_BUFFERED), so repeated brief blips never exhaust it. Network
// retries back off exponentially (1s → 30s cap) so a dead origin isn't
// hammered; once exhausted the mount FALLS BACK to progressive raw-src
// playback (the mp4 the prefetcher deliberately warms into the SW media
// cache as the offline safety net) instead of freezing on a black frame —
// an asset error is surfaced only if that fallback errors too.
const MAX_NETWORK_RETRIES = 6;
const MAX_MEDIA_RECOVERIES = 3;
const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

/**
 * Attaches a source to `video`. Returns a cleanup function that the caller
 * must invoke when the source changes or the element is disposed.
 *
 * Resolution order:
 *   1. No `hlsManifestUrl` → set `video.src = rawSrc` (legacy path).
 *   2. `hlsManifestUrl` + hls.js supported → dynamic import, kiosk-tuned
 *      config, loadSource, attachMedia, with fatal-error recovery. Once the
 *      fatal-error budget is exhausted, the hls.js instance is disposed and
 *      the element drops to the progressive arm — the raw mp4
 *      may sit warm in the SW media cache (the prefetcher's offline safety
 *      net), so an offline screen keeps playing instead of going black.
 *      At most ONE such fallback per mount — a dead raw src never loops
 *      back into another mount attempt.
 *   3. Native-only HLS → direct source, then one raw fallback on error.
 *   4. Unsupported HLS → raw mp4 with terminal error reporting.
 *
 * `onFatal` (optional) is invoked only when the stream is fatally
 * unrecoverable after the retry budget AND the progressive raw-src fallback
 * then errors too — the caller surfaces this as an asset error so a truly
 * dead asset doesn't sit as a frozen frame on a screen nobody is watching.
 * A fatal stream whose raw fallback plays is NOT a failure: the screen is
 * still showing the content.
 */
export async function mountVideoSource(
  video: HTMLVideoElement,
  hlsManifestUrl: string | undefined,
  rawSrc: string,
  onFatal?: (err: Error) => void,
  auth?: StreamSourceAuth,
): Promise<() => void> {
  // When auth carries request headers, hls.js can apply them per-request via
  // `xhrSetup`. A progressive `<video>.src` (native HLS or raw mp4) CANNOT
  // attach custom headers cross-origin from the renderer, so for those paths
  // the auth must already be folded into the URL (the signedUrl arm) —
  // header-mode auth only takes effect on the hls.js path below.
  const headerAuth =
    auth && auth.mode === 'headers' ? auth : null;
  if (!hlsManifestUrl) {
    video.src = rawSrc;
    return (): void => {
      /* no-op */
    };
  }
  const canPlayNativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';
  // Prefer the bounded hls.js path when MSE is available. Chromium can also
  // advertise native HLS as "maybe"; that alone must not bypass this path.
  try {
    const mod = (await import('hls.js')) as { default: HlsStatic };
    const Hls = mod.default;
    if (Hls.isSupported()) {
      const config: HlsKioskConfig = headerAuth
        ? {
            ...KIOSK_HLS_CONFIG,
            xhrSetup: (xhr: XMLHttpRequest): void => {
              for (const [name, value] of Object.entries(headerAuth.headers)) {
                try {
                  xhr.setRequestHeader(name, value);
                } catch {
                  // A forbidden header name (browser-controlled) is ignored —
                  // the request still proceeds without it.
                }
              }
              if (headerAuth.withCredentials) {
                xhr.withCredentials = true;
              }
            },
          }
        : KIOSK_HLS_CONFIG;
      const hls = new Hls(config);
      let networkRetries = 0;
      let mediaRecoveries = 0;
      let backoffTimer: ReturnType<typeof setTimeout> | null = null;
      const clearBackoff = (): void => {
        if (backoffTimer !== null) {
          clearTimeout(backoffTimer);
          backoffTimer = null;
        }
      };

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        // A fragment played end-to-end → the stream is healthy. Refund
        // the budgets so only a *sustained* outage can exhaust them.
        networkRetries = 0;
        mediaRecoveries = 0;
      });

      // RAW-SRC FALLBACK on fatal-budget exhaustion. The adaptive stream is
      // declared dead, but the raw progressive mp4 may still play — the
      // prefetcher deliberately warms it into the SW media cache as the
      // offline safety net, so an offline screen must drop to it rather
      // than emit a failure and sit black. `onFatal` fires only if THAT
      // fallback errors too (one-shot listener, removed by the disposer so
      // a teardown's `removeAttribute('src')` + `load()` can't fire it).
      let fellBack = false;
      let fallbackReason = '';
      const onFallbackError = (): void => {
        onFatal?.(
          new Error('hls fatal and raw fallback failed: ' + fallbackReason),
        );
      };
      const fallbackToRaw = (reason: string): void => {
        if (fellBack) return; // at most one fallback per mount — never loop
        fellBack = true;
        fallbackReason = reason;
        clearBackoff();
        try {
          hls.destroy();
        } catch {
          // ignore — destroy() only throws on double-free, which is harmless.
        }
        video.addEventListener('error', onFallbackError, { once: true });
        video.src = rawSrc;
        try {
          video.load();
        } catch {
          // jsdom / headless envs: load() may be absent. Safe to ignore.
        }
        // Resume playback best-effort: the consumer's autoplay attempt ran at
        // mount time (against the hls source), so the swapped-in progressive
        // source needs its own kick. Autoplay-policy handling (muted retry)
        // already happened on the original attempt.
        let resumed: Promise<void> | undefined;
        try {
          resumed = video.play();
        } catch {
          // jsdom / headless envs: play() may be unimplemented.
        }
        if (resumed && typeof resumed.catch === 'function') {
          resumed.catch(() => {
            // Autoplay rejection — the element keeps its poster/first frame;
            // a rejected resume is not a load failure.
          });
        }
      };

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal || fellBack) return; // non-fatal: hls.js self-heals; post-fallback: hls is gone
        const detail = data.details ?? 'unknown';
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (networkRetries >= MAX_NETWORK_RETRIES) {
            fallbackToRaw('network unrecoverable (' + detail + ')');
            return;
          }
          networkRetries += 1;
          const delay = Math.min(
            BASE_BACKOFF_MS * 2 ** (networkRetries - 1),
            MAX_BACKOFF_MS,
          );
          clearBackoff();
          backoffTimer = setTimeout(() => {
            backoffTimer = null;
            try {
              hls.startLoad();
            } catch {
              // destroyed mid-backoff — nothing left to resume.
            }
          }, delay);
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          if (mediaRecoveries >= MAX_MEDIA_RECOVERIES) {
            fallbackToRaw('media unrecoverable (' + detail + ')');
            return;
          }
          mediaRecoveries += 1;
          try {
            hls.recoverMediaError();
          } catch {
            fallbackToRaw('recoverMediaError threw (' + detail + ')');
          }
        } else {
          fallbackToRaw('fatal ' + data.type + ' (' + detail + ')');
        }
      });

      hls.loadSource(hlsManifestUrl);
      hls.attachMedia(video);
      return (): void => {
        clearBackoff();
        // Clear the one-shot fallback listener BEFORE the consumer's video
        // teardown (`removeAttribute('src')` + `load()`) can fire 'error'.
        video.removeEventListener('error', onFallbackError);
        try {
          hls.destroy();
        } catch {
          // ignore — destroy() only throws on double-free, which is harmless.
        }
      };
    }
  } catch {
    // Dynamic import failed (e.g. offline build) — try native, then raw.
  }
  // Native-only browsers retain HLS. One native failure tries the progressive
  // source; only its subsequent failure is terminal. Keep one owned listener
  // so the original error cannot also count as a raw-source error.
  let fellBack = !canPlayNativeHls || headerAuth !== null;
  let terminal = false;
  const onError = (): void => {
    if (terminal) return;
    if (!fellBack) {
      fellBack = true;
      video.src = rawSrc;
      try { video.load(); } catch { /* Some embedded runtimes omit load(). */ }
      try {
        const resumed = video.play();
        if (resumed && typeof resumed.catch === 'function') void resumed.catch(() => undefined);
      } catch { /* Autoplay rejection is not a source failure. */ }
      return;
    }
    terminal = true;
    video.removeEventListener('error', onError);
    onFatal?.(new Error('HLS unavailable and raw fallback failed'));
  };
  video.addEventListener('error', onError);
  video.src = fellBack ? rawSrc : hlsManifestUrl;
  return (): void => { terminal = true; video.removeEventListener('error', onError); };
}

/**
 * Renders a video element. Authoring stores videos as a `fabric.Rect` proxy
 * with the real props on `data.videoConfig` — we read that and emit a
 * full `<video>` tag bound to the same bounding box.
 *
 * - `playsInline` is required so iOS Safari doesn't kick us into the
 *   native fullscreen player.
 * - `muted=true` by default because every browser blocks unmuted autoplay
 *   without a prior user gesture. If the designer explicitly sets
 *   `muted=false` we attempt an unmuted play and fall back on rejection.
 * - When `videoConfig.hlsManifestUrl` is present we load it via hls.js
 *   (or native HLS on Safari) so players get adaptive bitrate streaming.
 *   Falls back to `rawSrc` when the manifest field is absent or when
 *   hls.js is unsupported.
 */
export function renderVideoElement(
  obj: FabricObjectBase,
  opts: RenderOptions,
): HTMLElement {
  const video = document.createElement('video');
  video.dataset.rendererType = 'video';
  video.playsInline = true;
  video.preload = 'auto';
  video.controls = false;
  video.style.objectFit = 'cover';
  video.style.backgroundColor = '#000';
  video.style.pointerEvents = 'none';
  patchVideoElement(video, obj, opts);
  return video;
}

export function patchVideoElement(
  el: HTMLElement,
  obj: FabricObjectBase,
  opts: RenderOptions,
): void {
  const box = resolveBox(obj);
  applyBox(el, box);

  const video = el as HTMLVideoElement;
  const cfg = extractVideoConfig(obj);
  if (!cfg) {
    if (opts.debug) {
      video.style.outline = '2px dashed #f59e0b';
    }
    return;
  }

  video.loop = cfg.loop;
  video.autoplay = cfg.autoplay;
  if (cfg.volume !== undefined) {
    video.volume = Math.max(0, Math.min(1, cfg.volume));
  }

  // Poster: a still frame shown until the first video frame decodes (and what
  // the designer/preview surface displays instead of a black box). Absent ⇒
  // clear any previously-set poster so a re-patch to a poster-less config
  // doesn't leave a stale still.
  if (cfg.posterUrl !== undefined) {
    video.poster = cfg.posterUrl;
  } else if (video.poster) {
    video.removeAttribute('poster');
  }

  const desiredMuted = cfg.muted;
  // Default path: honor the muted flag directly.
  video.muted = desiredMuted;
  video.defaultMuted = desiredMuted;

  // Reconcile source. We track what's mounted so repeated patches with the
  // same source don't re-mount (and thus don't thrash hls.js).
  const sourceFingerprint = (cfg.hlsManifestUrl ?? '') + '|' + cfg.src;
  const previousFingerprint = mountedSources.get(video);
  if (previousFingerprint !== sourceFingerprint) {
    // Tear down any previous hls.js instance before swapping source.
    const prevDispose = hlsDisposers.get(video);
    if (prevDispose) {
      prevDispose();
      hlsDisposers.delete(video);
    }
    video.onerror = cfg.hlsManifestUrl ? null : (): void => {
      opts.onAssetError?.(obj.data?.id ?? '', new Error('video load failed: ' + cfg.src));
    };
    // Fire-and-forget: mountVideoSource is async (dynamic import), but the
    // outer render pipeline is synchronous. Catch errors so no unhandled
    // rejection escapes.
    void mountVideoSource(video, cfg.hlsManifestUrl, cfg.src, (err) => {
      // hls.js exhausted its fatal-error budget AND the progressive raw-src
      // fallback (performed inside mountVideoSource) errored too. Surface it
      // like any other asset failure so the player can fall through to its
      // offline / next-item handling instead of leaving a frozen frame on an
      // unattended screen. A fatal stream whose raw fallback plays never
      // reaches this — the element keeps showing the content.
      opts.onAssetError?.(obj.data?.id ?? '', err);
    })
      .then((dispose) => {
        hlsDisposers.set(video, dispose);
        mountedSources.set(video, sourceFingerprint);
        try {
          video.load();
        } catch {
          // jsdom / headless envs: load() may be absent. Safe to ignore.
        }
      })
      .catch((err: unknown) => {
        const e = err instanceof Error ? err : new Error(String(err));
        opts.onAssetError?.(obj.data?.id ?? '', e);
      });
  }

  if (cfg.autoplay) {
    const attempt = video.play();
    if (attempt && typeof attempt.catch === 'function') {
      attempt.catch(() => {
        // Unmuted autoplay is almost always blocked without a gesture.
        // Fall back to muted playback so *something* renders.
        if (!video.muted) {
          video.muted = true;
          video.play().catch(() => {
            // Marked, NOT a plain Error: the poster frame is on screen and the
            // asset is fine — it is merely paused. Consumers that degrade
            // content on asset failure must not treat this as a dead slot.
            opts.onAssetError?.(obj.data?.id ?? '', autoplayBlockedError(cfg.src));
          });
        }
      });
    }
  }
}

export function disposeVideoElement(el: HTMLElement): void {
  const video = el as HTMLVideoElement;
  const dispose = hlsDisposers.get(video);
  if (dispose) {
    dispose();
    hlsDisposers.delete(video);
  }
  mountedSources.delete(video);
  try {
    video.pause();
  } catch {
    // ignore
  }
  video.removeAttribute('src');
  try {
    video.load();
  } catch {
    // ignore
  }
}
