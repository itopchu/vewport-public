import { MediaType, type PlacementFitMode } from '@vewport/shared-types';
import { mountVideoSource } from '../elements/video';
import {
  appendPictureSources,
  hasAnyVariant,
  pickVariantUrl,
} from '../elements/image-variants';
import type { RendererOptimizedVariants } from '../types';
import { noopLogger, type RendererLogger } from './types';

/**
 * Single-media facade for one composition placement whose content is a
 * media asset (image or video). Owns exactly one media `<img>`/`<video>`
 * element under a stable `mount`, swaps it on `apply()` with an optional
 * crossfade, is generation-guarded so a superseded async swap never commits,
 * and exposes `dispose()` + an `onFailure` hook.
 *
 * Moved verbatim from the player's engine into `@vewport/renderer` so both the
 * player and the dashboard preview share one media-placement implementation;
 * the only change from the player version is that the leveled logger is
 * injected (`log`) rather than imported, so the package pulls in no app env.
 */

export type MediaPlacementFailureListener = (error: unknown) => void;

export interface MediaPlacementRendererOptions {
  mount: HTMLElement;
  /** Invoked when the media element fires an `error` event. Optional. */
  onFailure?: MediaPlacementFailureListener;
  /** Crossfade duration (ms) when swapping one media element for another.
   *  `0` (default) hard-cuts — composition placements are static, so the
   *  crossfade only matters when the same placement's source is hot-swapped. */
  crossfadeMs?: number;
  /**
   * Invoked when a VIDEO placement fires `ended` (one end-to-end play).
   * Only wired when the video is NOT looping — a looping `<video>` re-plays
   * silently and never fires `ended`. Used by PLAYLIST ADVANCE CONDITIONS so
   * the runner can advance "when the video ends" / count replays. Optional;
   * an image / tile / missing-frame placement never invokes it. */
  onEnded?: () => void;
  /** Leveled logger; defaults to {@link noopLogger} (warn/error → console). */
  log?: RendererLogger;
}

/** The render-ready media payload for a single placement. */
export interface MediaPlacementSpec {
  /** Signed GET URL, or `null` when the asset is unresolvable. */
  url: string | null;
  mediaType: MediaType | null;
  mimeType: string | null;
  fitMode: PlacementFitMode;
  /** Placement opacity (0..1). Defaults to 1 when omitted. */
  opacity?: number;
  /**
   * Video sound: omitted ⇒ MUTED (signage default — digital signage plays
   * silent unless an operator opts in). Ignored for image media.
   */
  muted?: boolean;
  /** Video sound: playback volume 0..1; omitted ⇒ full. Ignored for images. */
  volume?: number;
  /**
   * VIDEO-only poster/first-frame: a signed still (the asset's thumbnail)
   * shown by `<video poster>` until the first frame decodes, so a video
   * placement never opens as a black box. Omitted ⇒ no poster (today's
   * behaviour). Ignored for image media.
   */
  poster?: string;
  /**
   * Force the video to NOT loop (PLAYLIST ADVANCE CONDITIONS). Default
   * (omitted / false) keeps today's behaviour: `<video>` loops, replaying
   * silently and never firing `ended`. When true, the video plays once
   * end-to-end and fires `ended` so the runner can advance / count replays.
   * Ignored for image media. */
  forceNoLoop?: boolean;
  /**
   * VIDEO-only adaptive stream: the HLS master-manifest URL of the asset's
   * transcoded rendition ladder. When present the video mounts through
   * {@link mountVideoSource} (hls.js with the kiosk-tuned config —
   * `capLevelToPlayerSize`, bounded buffers, fatal-error retry budgets — or
   * native HLS on Safari) so the placement streams at the panel's size
   * instead of decoding the raw upload at source bitrate. Omitted ⇒
   * progressive `video.src = url` exactly as before; `url` also remains
   * mountVideoSource's own internal fallback. Ignored for image media.
   */
  hlsUrl?: string;
  /**
   * Preview-tier program W2a — IMAGE-only server-resolved webp/avif variant
   * manifest with every URL already pre-signed (unlike `url`, which stays
   * raw and is signed by the player-payload walker). Present only for IMAGE
   * assets whose optimizer ran; absent ⇒ today's single-`url` behaviour,
   * byte-identical DOM (legacy assets, SVG, animated sources). Ignored for
   * video — the mediaType===VIDEO branch returns before this is consulted.
   */
  optimizedVariants?: RendererOptimizedVariants;
  /**
   * The placement's on-screen box width in CSS px (screen-space, i.e. after
   * the composition→screen scale the caller already applied). Required
   * alongside `optimizedVariants` to activate tiering — without a target
   * width there's nothing to pick the smallest-sufficient variant against,
   * so a spec that omits it falls back to `url` even when variants are
   * present. Lets a 71×40 playlist chip and a 4K kiosk placement that
   * reference the SAME MediaAsset fetch different bytes.
   */
  boxWidthPx?: number;
}

/** Clamp a volume into the audible 0..1 range; non-finite ⇒ full. */
function clampVolume(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1;
  return Math.max(0, Math.min(1, v));
}

/**
 * Map a {@link PlacementFitMode} to the CSS `object-fit` value used on an
 * `<img>`/`<video>`. `tile` has no `object-fit` analogue — the caller
 * renders it as a repeating background instead, so this returns `'fill'`
 * defensively (the tile branch never reaches an `<img>`/`<video>` build).
 */
export function fitModeToObjectFit(
  fitMode: PlacementFitMode,
): 'cover' | 'contain' | 'fill' {
  switch (fitMode) {
    case 'cover':
      return 'cover';
    case 'contain':
      return 'contain';
    case 'stretch':
      return 'fill';
    case 'tile':
      return 'fill';
    default:
      return 'contain';
  }
}

/**
 * The `devicePixelRatio` to size a tile-mode variant pick against, so a
 * hi-DPI kiosk panel doesn't get a blurry upscaled tier. Falls back to `1`
 * outside a browser context (SSR / node test harness without a `window`
 * polyfill) or when the browser reports a non-finite/zero value.
 */
function getDevicePixelRatio(): number {
  if (typeof window === 'undefined') return 1;
  const dpr = window.devicePixelRatio;
  return typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}

/**
 * Picks ONE best-fit tile variant URL — avif preferred (tighter compression
 * at equivalent quality, mirroring the `<picture>` path's format order),
 * falling back to webp when avif has no resolvable rung — via
 * {@link pickVariantUrl} against `boxWidthPx × devicePixelRatio`. This is the
 * `background-image: url(...)` tier every engine can render (unlike
 * `image-set()`, which some kiosk WebViews / headless tooling still don't
 * parse). Returns `null` when neither format has ANY resolvable URL.
 */
export function pickSingleTileUrl(
  variants: RendererOptimizedVariants,
  targetWidthPx: number,
): string | null {
  if (variants.avif && Object.keys(variants.avif).length > 0) {
    const avifUrl = pickVariantUrl(variants.avif, targetWidthPx);
    if (avifUrl) return avifUrl;
  }
  if (variants.webp && Object.keys(variants.webp).length > 0) {
    const webpUrl = pickVariantUrl(variants.webp, targetWidthPx);
    if (webpUrl) return webpUrl;
  }
  return null;
}

/**
 * Builds the `image-set()` CSS value for the `tile` fit mode, which has no
 * `<picture>`/srcset analogue (a repeating `background-image` is one flat
 * value, not a responsive image). Picks ONE best-fit URL per format via
 * {@link pickVariantUrl} against `boxWidthPx × devicePixelRatio`, then lets
 * `image-set()`'s `type()` descriptors negotiate avif vs webp browser
 * support — mirroring the `<picture>` path's avif-first preference. Returns
 * `null` when neither format has ANY resolvable URL (caller keeps whichever
 * plain `url()` tier — {@link pickSingleTileUrl} or the original — it already
 * applied).
 */
export function buildTileImageSet(
  variants: RendererOptimizedVariants,
  boxWidthPx: number,
): string | null {
  const targetWidthPx = boxWidthPx * getDevicePixelRatio();
  const entries: string[] = [];
  if (variants.avif && Object.keys(variants.avif).length > 0) {
    const avifUrl = pickVariantUrl(variants.avif, targetWidthPx);
    if (avifUrl) entries.push('url("' + avifUrl + '") type("image/avif")');
  }
  if (variants.webp && Object.keys(variants.webp).length > 0) {
    const webpUrl = pickVariantUrl(variants.webp, targetWidthPx);
    if (webpUrl) entries.push('url("' + webpUrl + '") type("image/webp")');
  }
  if (entries.length === 0) return null;
  return 'image-set(' + entries.join(', ') + ')';
}

/**
 * Builds the `<picture>` for a plain (non-tile) IMAGE placement whose spec
 * carries a resolvable variant manifest — mirrors `elements/image.ts`'s
 * `createPictureRoot` (same `appendPictureSources` helper, avif-before-webp
 * `<source>` order, `sizes` from the known box width) via the shared
 * `elements/image-variants` module, so the two `<picture>` builders can never
 * drift into two srcset dialects. The fallback `<img>` keeps the ORIGINAL
 * (full-resolution) `url` — browsers that ignore every `<source>` still get a
 * working asset.
 */
function buildPictureMedia(
  variants: RendererOptimizedVariants,
  boxWidthPx: number,
  fitMode: PlacementFitMode,
  url: string,
  ac: AbortController,
  onFailure: (error: Error) => void,
): HTMLPictureElement {
  const picture = document.createElement('picture');
  picture.dataset['scRole'] = 'placement-media';
  picture.style.display = 'block';
  picture.style.width = '100%';
  picture.style.height = '100%';
  appendPictureSources(picture, variants, boxWidthPx);

  const img = document.createElement('img');
  img.dataset['scRole'] = 'placement-media';
  img.alt = '';
  img.draggable = false;
  img.style.width = '100%';
  img.style.height = '100%';
  img.style.objectFit = fitModeToObjectFit(fitMode);
  img.addEventListener('error', () => {
    onFailure(new Error('placement image failed to load: ' + url));
  }, { signal: ac.signal });
  img.src = url;
  picture.appendChild(img);
  return picture;
}

export class MediaPlacementRenderer {
  private readonly mount: HTMLElement;
  private readonly onFailure: MediaPlacementFailureListener | null;
  private readonly crossfadeMs: number;
  private readonly onEnded: (() => void) | null;
  private readonly log: RendererLogger;
  private current: HTMLElement | null = null;
  private currentUrl: string | null = null;
  /** HLS manifest of the mounted element (part of the swap identity). */
  private currentHlsUrl: string | null = null;
  private disposed = false;
  /**
   * Re-entrancy guard. A swap may build a fresh element and (when
   * crossfading) await a transition; a newer `apply()` arriving mid-swap
   * supersedes it. Each `apply()` bumps the generation; a stale run tears
   * down only what it built and never commits.
   */
  private generation = 0;
  /**
   * Per-element AbortController for the listeners attached in
   * {@link buildMediaElement}. {@link detach} aborts it BEFORE pausing /
   * clearing the `<video>`, so the teardown's `removeAttribute('src')` +
   * `load()` can no longer fire the `error` listener (which emitted a spurious
   * "video failed to load" diagnostic on every swap), and listeners are removed
   * deterministically instead of lingering until the element is GC'd.
   */
  private readonly listenerControllers = new WeakMap<HTMLElement, AbortController>();
  /**
   * Per-`<video>` hls.js teardown returned by {@link mountVideoSource}.
   * {@link detach} MUST invoke it — otherwise the swap leaks a MediaSource
   * plus its SegmentLoader, which keeps buffering forever on a 24/7 screen.
   */
  private readonly hlsDisposers = new WeakMap<HTMLElement, () => void>();
  /**
   * Elements already torn down. `mountVideoSource` resolves asynchronously
   * (dynamic `import('hls.js')`); when the element was detached mid-flight
   * the late disposer is invoked immediately instead of being stored.
   */
  private readonly detachedElements = new WeakSet<HTMLElement>();

  constructor(options: MediaPlacementRendererOptions) {
    this.mount = options.mount;
    this.onFailure = options.onFailure ?? null;
    this.crossfadeMs = options.crossfadeMs ?? 0;
    this.onEnded = options.onEnded ?? null;
    this.log = options.log ?? noopLogger;
    this.mount.style.position = this.mount.style.position || 'relative';
  }

  /** Mount (or swap to) the given media spec. */
  apply(spec: MediaPlacementSpec): void {
    if (this.disposed) return;
    const gen = ++this.generation;

    // Same source already on screen — nothing to swap. The identity is the
    // (url, hlsUrl) pair: a placement whose transcode completes mid-session
    // keeps the same raw url but gains an hlsUrl, and that MUST re-mount.
    if (
      this.current &&
      this.currentUrl === spec.url &&
      spec.url !== null &&
      this.currentHlsUrl === (spec.hlsUrl ?? null)
    ) {
      return;
    }

    const incoming =
      spec.url === null ? this.buildMissingFrame() : this.buildMediaElement(spec);
    incoming.style.position = 'absolute';
    incoming.style.inset = '0';
    incoming.style.opacity =
      this.crossfadeMs > 0 && this.current ? '0' : String(spec.opacity ?? 1);
    this.mount.appendChild(incoming);

    if (this.crossfadeMs > 0 && this.current) {
      void this.crossfade(this.current, incoming, spec, gen);
      return;
    }

    // Hard cut: drop the previous element immediately.
    this.teardownCurrent();
    if (this.disposed || gen !== this.generation) {
      this.detach(incoming);
      return;
    }
    this.current = incoming;
    this.currentUrl = spec.url;
    this.currentHlsUrl = spec.hlsUrl ?? null;
  }

  private async crossfade(
    outgoing: HTMLElement,
    incoming: HTMLElement,
    spec: MediaPlacementSpec,
    gen: number,
  ): Promise<void> {
    const targetOpacity = String(spec.opacity ?? 1);
    const ms = this.crossfadeMs;
    incoming.style.transition = 'opacity ' + ms + 'ms ease';
    outgoing.style.transition = 'opacity ' + ms + 'ms ease';
    // Force a layout read so the transition runs from opacity 0.
    void incoming.offsetWidth;
    incoming.style.opacity = targetOpacity;
    outgoing.style.opacity = '0';

    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, ms);
    });

    if (this.disposed || gen !== this.generation) {
      // Superseded mid-fade: this run owns nothing — drop the element it
      // built and leave the latest run's state untouched.
      this.detach(incoming);
      return;
    }

    this.detach(outgoing);
    this.current = incoming;
    this.currentUrl = spec.url;
    this.currentHlsUrl = spec.hlsUrl ?? null;
  }

  /** Build the concrete `<img>`/`<video>`/tiled element for a resolved media. */
  buildMediaElement(spec: MediaPlacementSpec): HTMLElement {
    if (spec.url === null) {
      return this.buildMissingFrame();
    }
    const url = spec.url;
    // All listeners below are bound to this controller so detach() can remove
    // them in one shot (and before the <video> teardown can re-fire 'error').
    const ac = new AbortController();

    if (spec.mediaType === MediaType.VIDEO) {
      const video = document.createElement('video');
      video.dataset['scRole'] = 'placement-media';
      // Poster: a still frame shown until the first video frame decodes
      // (mirrors the design-element video path in elements/video.ts). Each
      // apply() builds a FRESH element, so absent ⇒ simply never set.
      if (spec.poster !== undefined && spec.poster.length > 0) {
        video.poster = spec.poster;
      }
      video.autoplay = true;
      // Sound from the resolved spec: muted defaults to true (signage plays
      // silent unless an operator opted in); volume defaults to full. This
      // replaces the previous hardcoded mute, so a placement that omits both
      // fields renders exactly as before.
      const desiredMuted = spec.muted ?? true;
      video.muted = desiredMuted;
      video.defaultMuted = desiredMuted;
      video.volume = clampVolume(spec.volume);
      // PLAYLIST ADVANCE CONDITIONS: an onEnd / replays / maxTimeOrReplays
      // item forces the loop OFF so the video plays end-to-end and fires
      // `ended`. The default (omitted / false) keeps today's looping
      // behaviour, where a looping `<video>` never fires `ended`.
      const noLoop = spec.forceNoLoop === true;
      video.loop = !noLoop;
      video.controls = false;
      video.playsInline = true;
      video.style.width = '100%';
      video.style.height = '100%';
      video.style.objectFit = fitModeToObjectFit(spec.fitMode);
      if (!spec.hlsUrl) {
        video.addEventListener('error', () => {
          this.emitFailure(new Error('placement video failed to load: ' + url));
        }, { signal: ac.signal });
      }
      // Only a non-looping video ever fires `ended`. Forwarding it lets the
      // runner advance / count replays; a looping video keeps today's
      // behaviour (no `ended`, the listener never fires). The listener is a
      // no-op when no onEnded handler was supplied.
      if (noLoop && this.onEnded) {
        const onEnded = this.onEnded;
        video.addEventListener('ended', () => {
          onEnded();
        }, { signal: ac.signal });
      }
      // Attach the source LAST, after listeners + playback flags are wired.
      // With an hlsUrl the source mounts through the shared mountVideoSource
      // (hls.js kiosk config / native HLS / raw-src fallback — the same path
      // design-element videos use); without one it is the progressive
      // `video.src = url` exactly as before. mountVideoSource resolves
      // asynchronously (dynamic import), so the autoplay attempt runs in its
      // `.then` — calling play() on a source-less element would reject with
      // NotSupportedError and log a spurious diagnostic.
      if (spec.hlsUrl !== undefined && spec.hlsUrl.length > 0) {
        void mountVideoSource(video, spec.hlsUrl, url, (err) => {
          // hls.js exhausted its fatal-error budget AND the progressive
          // raw-src fallback (performed inside mountVideoSource — the SW-
          // cached mp4 is the offline safety net) errored too — surface it
          // like any other placement media failure. A fatal stream whose raw
          // fallback plays never reaches this.
          this.emitFailure(err);
        })
          .then((dispose) => {
            if (this.detachedElements.has(video)) {
              // Swapped away before the async mount finished — tear the late
              // hls.js instance down immediately instead of leaking it.
              dispose();
              return;
            }
            this.hlsDisposers.set(video, dispose);
            this.attemptAutoplay(video);
          })
          .catch((error: unknown) => {
            this.emitFailure(
              error instanceof Error ? error : new Error(String(error)),
            );
          });
      } else {
        video.src = url;
        this.attemptAutoplay(video);
      }
      this.listenerControllers.set(video, ac);
      return video;
    }

    // Tile mode has no <img> object-fit analogue — render as a repeating
    // background so the asset tessellates across the placement rectangle.
    if (spec.fitMode === 'tile') {
      const tile = document.createElement('div');
      tile.dataset['scRole'] = 'placement-media';
      tile.style.width = '100%';
      tile.style.height = '100%';
      // Tier 1: the ORIGINAL full-resolution url — always-correct baseline.
      tile.style.backgroundImage = 'url("' + url + '")';
      tile.style.backgroundRepeat = 'repeat';
      tile.style.backgroundPosition = '0 0';
      if (
        spec.optimizedVariants &&
        hasAnyVariant(spec.optimizedVariants) &&
        typeof spec.boxWidthPx === 'number' &&
        spec.boxWidthPx > 0
      ) {
        const targetWidthPx = spec.boxWidthPx * getDevicePixelRatio();
        // Tier 2: a single smallest-sufficient variant as a plain `url()` —
        // every engine (including a headless/kiosk WebView that can't parse
        // `image-set()`) renders this, so tiering still benefits it instead
        // of silently falling through to the tier-1 original.
        const pickedUrl = pickSingleTileUrl(spec.optimizedVariants, targetWidthPx);
        if (pickedUrl) {
          tile.style.backgroundImage = 'url("' + pickedUrl + '")';
        }
        // Tier 3 (progressive enhancement): `image-set()` combining BOTH
        // formats so a supporting engine negotiates avif vs webp itself. An
        // engine that rejects the value keeps whichever tier it already had
        // (the CSSOM cascade-assignment pattern — same idiom as the CSS
        // `background-image: url(...); background-image: image-set(...);`
        // two-declaration fallback, done here via two JS assignments).
        const imageSet = buildTileImageSet(spec.optimizedVariants, spec.boxWidthPx);
        if (imageSet) {
          tile.style.backgroundImage = imageSet;
        }
      }
      // Preload to detect a broken asset (a background-image emits no error).
      // Always probes the ORIGINAL url — a missing/failed variant tier is a
      // preview-quality regression, not a "this asset is dead" signal.
      const probe = new Image();
      probe.addEventListener('error', () => {
        this.emitFailure(new Error('placement image failed to load: ' + url));
      }, { signal: ac.signal });
      probe.src = url;
      this.listenerControllers.set(tile, ac);
      return tile;
    }

    if (
      spec.optimizedVariants &&
      hasAnyVariant(spec.optimizedVariants) &&
      typeof spec.boxWidthPx === 'number' &&
      spec.boxWidthPx > 0
    ) {
      const picture = buildPictureMedia(
        spec.optimizedVariants,
        spec.boxWidthPx,
        spec.fitMode,
        url,
        ac,
        (error) => this.emitFailure(error),
      );
      this.listenerControllers.set(picture, ac);
      return picture;
    }

    const img = document.createElement('img');
    img.dataset['scRole'] = 'placement-media';
    img.src = url;
    img.alt = '';
    img.draggable = false;
    img.style.width = '100%';
    img.style.height = '100%';
    img.style.objectFit = fitModeToObjectFit(spec.fitMode);
    img.addEventListener('error', () => {
      this.emitFailure(new Error('placement image failed to load: ' + url));
    }, { signal: ac.signal });
    this.listenerControllers.set(img, ac);
    return img;
  }

  /**
   * Best-effort autoplay. Muted autoplay is always permitted; an unmuted
   * play may be blocked without a prior user gesture, so fall back to
   * muted playback so the video still renders (kiosks can opt out of this
   * by launching Chromium with --autoplay-policy=no-user-gesture-required;
   * see docs/PLAYER-RUNBOOK.md).
   */
  private attemptAutoplay(video: HTMLVideoElement): void {
    const playResult = video.play();
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        if (!video.muted) {
          this.log.warn(
            '[sc-player] placement video unmuted autoplay rejected, retrying muted: ' +
              err.message,
          );
          video.muted = true;
          video.play().catch((retryError: unknown) => {
            const rerr =
              retryError instanceof Error
                ? retryError
                : new Error(String(retryError));
            this.log.warn(
              '[sc-player] placement video autoplay rejected: ' + rerr.message,
            );
          });
        } else {
          this.log.warn(
            '[sc-player] placement video autoplay rejected: ' + err.message,
          );
        }
      });
    }
  }

  /** Neutral "missing content" frame for an unresolvable media reference. */
  private buildMissingFrame(): HTMLElement {
    const el = document.createElement('div');
    el.dataset['scRole'] = 'placement-missing';
    el.style.width = '100%';
    el.style.height = '100%';
    el.style.display = 'flex';
    el.style.alignItems = 'center';
    el.style.justifyContent = 'center';
    el.style.background = '#18181b';
    el.style.color = '#71717a';
    el.style.fontSize = '0.875rem';
    el.style.fontFamily = 'system-ui, sans-serif';
    el.textContent = 'Media unavailable';
    return el;
  }

  /** Whether a media element is currently mounted. */
  hasMedia(): boolean {
    return this.current !== null;
  }

  /**
   * PLAYLIST ADVANCE CONDITIONS: restart the current VIDEO from the start for
   * another end-to-end pass (used by `replays` / `maxTimeOrReplays` between
   * `ended` events). No-op for an image / tile / missing-frame element or
   * when nothing is mounted. Best-effort: a rejected `play()` is swallowed —
   * the runner's safety-net timer still advances the item.
   */
  replayVideo(): void {
    if (this.disposed) return;
    const el = this.current;
    if (!(el instanceof HTMLVideoElement)) return;
    try {
      el.currentTime = 0;
    } catch {
      // ignore — some elements reject a seek before metadata is ready.
    }
    const playResult = el.play();
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.log.warn(
          '[sc-player] MediaPlacementRenderer replay rejected: ' + err.message,
        );
      });
    }
  }

  /** Tear down the current element + clear the mount. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // Invalidate any in-flight crossfade so its post-fade checkpoint bails.
    this.generation += 1;
    this.teardownCurrent();
    this.mount.innerHTML = '';
    this.currentUrl = null;
    this.currentHlsUrl = null;
  }

  private teardownCurrent(): void {
    if (this.current) {
      this.detach(this.current);
      this.current = null;
    }
  }

  /** Detach an element from the mount, pausing/clearing video resources. */
  private detach(el: HTMLElement): void {
    // Remove this element's listeners FIRST — before the <video> teardown
    // below, whose removeAttribute('src') + load() can otherwise fire 'error'
    // and emit a spurious load-failure diagnostic on every swap/dispose.
    const ac = this.listenerControllers.get(el);
    if (ac) {
      ac.abort();
      this.listenerControllers.delete(el);
    }
    // Tear down the element's hls.js instance (MediaSource + SegmentLoader)
    // before clearing the <video> itself; mark the element detached so a
    // mountVideoSource still resolving in-flight disposes itself on arrival.
    this.detachedElements.add(el);
    const hlsDispose = this.hlsDisposers.get(el);
    if (hlsDispose) {
      hlsDispose();
      this.hlsDisposers.delete(el);
    }
    if (el instanceof HTMLVideoElement) {
      try {
        el.pause();
      } catch {
        // ignore — element may already be detached
      }
      el.removeAttribute('src');
      try {
        el.load();
      } catch {
        // ignore
      }
    }
    if (el.parentElement === this.mount) {
      this.mount.removeChild(el);
    }
  }

  private emitFailure(error: unknown): void {
    const err = error instanceof Error ? error : new Error(String(error));
    this.log.warn('[sc-player] MediaPlacementRenderer: ' + err.message);
    if (!this.onFailure) return;
    try {
      this.onFailure(err);
    } catch (listenerError: unknown) {
      const lerr =
        listenerError instanceof Error
          ? listenerError
          : new Error(String(listenerError));
      this.log.warn(
        '[sc-player] MediaPlacementRenderer failure listener threw: ' + lerr.message,
      );
    }
  }
}
