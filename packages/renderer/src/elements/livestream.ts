import { detectEmbed } from '@vewport/shared-types';
import { mountVideoSource } from './video';

/**
 * Full-screen livestream renderer (Session 2026-05-18 — livestream vertical).
 *
 * A screen-level livestream is one URL shown edge-to-edge. Two transports:
 *
 *   1. **HLS** (`.m3u8`) → a `<video>` driven by the shared
 *      `mountVideoSource()` helper (hls.js, or Safari-native HLS). Reuses
 *      the exact path the regular video element uses, so adaptive-bitrate
 *      streaming + hls.js teardown are already battle-tested.
 *   2. **Embed** (YouTube / Vimeo / generic webpage) → a sandboxed
 *      `<iframe>`. Watch URLs are rewritten to their embeddable player
 *      form; anything else is framed as-is.
 *
 * There is no auto-advance: a livestream "never ends" — the player holds
 * it until the program changes (handled one level up by the unbounded /
 * null-duration playback path).
 */

export interface LivestreamRenderHandle {
  /** The wrapper element appended to the mount. */
  el: HTMLElement;
  /**
   * Swap the stream to a rotated URL WITHOUT tearing the wrapper down
   * (Sprint 4.3 follow-up — livestream URL rotation in presign mode).
   * Same-transport only:
   *
   *   - HLS → HLS: the new manifest is re-mounted into the SAME `<video>`
   *     element. The element keeps its last decoded frame while the fresh
   *     session attaches, so there is no black gap (a brief frozen frame
   *     is possible while hls.js re-buffers — still strictly better than
   *     a full teardown).
   *   - embed → embed: the iframe `src` is swapped in place. The frame
   *     reloads — unavoidable for a genuinely different URL, so callers
   *     must short-circuit byte-identical payloads BEFORE calling this.
   *
   * Returns `false` when the new URL needs the OTHER transport, or the
   * handle is already disposed — the caller must dispose() and re-mount.
   */
  update(url: string): boolean;
  /** Tear down hls.js / the iframe and detach from the mount. Idempotent. */
  dispose(): void;
}

/** A URL is treated as HLS when its path ends in `.m3u8` (ignoring any
 *  query string or fragment). */
export function isHlsUrl(url: string): boolean {
  return /\.m3u8(?:[?#]|$)/i.test(url);
}

/**
 * Rewrites common watch URLs to their embeddable player form so they can
 * be framed without the surrounding site chrome. Returns `null` for
 * non-http(s) input (caller renders a blank frame). Unknown hosts pass
 * through unchanged — a generic webpage is a valid signage embed.
 *
 * Thin wrapper over the shared `detectEmbed` in `@vewport/shared-types` so
 * there is ONE watch-URL transform across the renderer, the API, and the
 * web app. (`detectEmbed` returns the same null-on-non-http + generic
 * pass-through behaviour, plus the privacy-preserving youtube-nocookie
 * host.) The exported name + `string | null` shape are preserved for
 * existing callers.
 */
export function toEmbedUrl(url: string): string | null {
  const info = detectEmbed(url);
  return info ? info.embedUrl : null;
}

function fillParent(el: HTMLElement): void {
  el.style.position = 'absolute';
  el.style.inset = '0';
  el.style.width = '100%';
  el.style.height = '100%';
}

/** Optional behaviour for {@link renderLivestreamToDOM}. */
export interface LivestreamRenderOptions {
  /**
   * Play the direct `<video>`/HLS source WITH sound. Default `false` keeps the
   * historical hard-muted behaviour (normal signage livestreams stay silent).
   *
   * When `true` the `<video>` is created unmuted and an unmuted `play()` is
   * attempted; if the browser still blocks unmuted autoplay (no prior user
   * gesture — see the player's audio-unlock helper), it falls back to MUTED
   * playback so *something* renders. The iframe (non-HLS embed) path is always
   * muted regardless of this flag — sound only applies to the direct video/HLS
   * path. This is the emergency-media-takeover audio path.
   */
  withSound?: boolean;
}

/**
 * Mounts `url` full-screen inside `mount`. The wrapper is letterboxed on a
 * black background so a mismatched stream aspect ratio doesn't stretch —
 * consistent with the rest of the player's `contain` fit policy.
 */
export function renderLivestreamToDOM(
  url: string,
  mount: HTMLElement,
  options: LivestreamRenderOptions = {},
): LivestreamRenderHandle {
  const withSound = options.withSound ?? false;
  const wrap = document.createElement('div');
  wrap.dataset['scRole'] = 'livestream';
  fillParent(wrap);
  wrap.style.background = '#000';
  wrap.style.overflow = 'hidden';

  let disposeSource: (() => void) | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let iframeEl: HTMLIFrameElement | null = null;
  let disposed = false;
  /** Bumped on every (re)mount so a superseded async attach (an `update()`
   *  landing while a previous mount's dynamic import is still settling)
   *  tears down its own session instead of clobbering the live one. */
  let mountGeneration = 0;

  /**
   * Attach `sourceUrl` to the (already-created) `<video>` — the shared
   * mount-then-play chain used by BOTH the initial mount and `update()`.
   * Treats the URL as both the HLS manifest and the raw fallback so the
   * helper picks hls.js / native HLS and still degrades gracefully.
   */
  const mountInto = (sourceUrl: string): void => {
    const video = videoEl;
    if (!video) return;
    const gen = ++mountGeneration;
    void mountVideoSource(video, sourceUrl, sourceUrl)
      .then((dispose) => {
        if (disposed || gen !== mountGeneration) {
          // Superseded (or torn down) while attaching — discard this
          // session rather than overwrite the newer one's disposer.
          try {
            dispose();
          } catch {
            // hls.destroy() only throws on double-free — harmless.
          }
          return;
        }
        disposeSource = dispose;
        try {
          video.load();
        } catch {
          // jsdom / headless: load() may be absent.
        }
        const attempt = video.play();
        if (attempt && typeof attempt.catch === 'function') {
          attempt.catch(() => {
            // Muted autoplay is permitted everywhere. When we requested SOUND
            // (`withSound`) and the browser blocked the unmuted play (no prior
            // user gesture — the player's audio-unlock helper tries to prevent
            // this), fall back to MUTED playback so the emergency video still
            // renders. Mirrors the regular video element's muted fallback.
            if (!video.muted) {
              video.muted = true;
              video.defaultMuted = true;
              video.play().catch(() => {
                // Even muted playback was rejected — nothing else to do; the
                // wrapper stays so the next program change can replace it.
              });
            }
          });
        }
      })
      .catch(() => {
        // Dynamic import failed (offline build) — nothing renders, but
        // the wrapper stays so the next program change can replace it.
      });
  };

  if (isHlsUrl(url)) {
    const video = document.createElement('video');
    video.dataset.rendererType = 'livestream-hls';
    video.playsInline = true;
    video.autoplay = true;
    // Default: hard-muted (normal signage). An emergency media takeover may
    // request sound (`withSound`), in which case we start UNMUTED and rely on
    // the unmuted-play attempt below (with a muted fallback) — mirrors the
    // regular video element's audio path.
    video.muted = !withSound;
    video.defaultMuted = !withSound;
    video.loop = false;
    video.controls = false;
    fillParent(video);
    video.style.objectFit = 'contain';
    video.style.background = '#000';
    video.style.pointerEvents = 'none';
    videoEl = video;
    wrap.appendChild(video);

    mountInto(url);
  } else {
    const embed = toEmbedUrl(url);
    const iframe = document.createElement('iframe');
    iframe.dataset.rendererType = 'livestream-embed';
    iframe.src = embed ?? 'about:blank';
    iframe.title = 'Livestream';
    fillParent(iframe);
    iframe.style.border = '0';
    // Use setAttribute (not the `.allow` property): it reflects to the DOM
    // attribute in every environment — browsers, and jsdom which does not
    // reflect the `.allow` property setter — and is what CSP/sandbox tooling
    // inspects. Same outcome in a real browser, more robust everywhere.
    iframe.setAttribute(
      'allow',
      'autoplay; encrypted-media; picture-in-picture; fullscreen',
    );
    // Sandbox the frame (mirrors the standalone embed renderer): allow
    // scripts + same-origin (players like YouTube need both) and
    // presentation/popups for fullscreen, but withhold top-navigation +
    // form submission + pointer-lock so a hostile embed cannot hijack the
    // kiosk. setAttribute (not the `.sandbox` property) so it reflects to
    // the DOM attribute in jsdom too, matching the `allow` attribute above.
    iframe.setAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-presentation allow-popups',
    );
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = 'no-referrer-when-downgrade';
    iframeEl = iframe;
    wrap.appendChild(iframe);
  }

  mount.appendChild(wrap);

  return {
    el: wrap,
    update(newUrl: string): boolean {
      if (disposed) return false;
      const nextIsHls = isHlsUrl(newUrl);
      if (videoEl) {
        // Mounted transport: HLS. A non-HLS rotation needs the iframe
        // transport — decline so the caller re-mounts fresh.
        if (!nextIsHls) return false;
        // Tear down the previous hls.js session, then re-mount the fresh
        // manifest into the SAME <video>: the element keeps its last frame
        // while the new session attaches — no wrapper churn, no black gap.
        try {
          disposeSource?.();
        } catch {
          // hls.destroy() only throws on double-free — harmless.
        }
        disposeSource = null;
        mountInto(newUrl);
        return true;
      }
      if (iframeEl) {
        // Mounted transport: embed. An HLS rotation needs the <video>
        // transport — decline so the caller re-mounts fresh.
        if (nextIsHls) return false;
        // In-place src swap. This reloads the frame, so callers only route
        // here when the URL genuinely rotated — byte-identical payloads
        // must short-circuit before touching the handle.
        iframeEl.src = toEmbedUrl(newUrl) ?? 'about:blank';
        return true;
      }
      return false;
    },
    dispose(): void {
      disposed = true;
      try {
        disposeSource?.();
      } catch {
        // hls.destroy() only throws on double-free — harmless.
      }
      disposeSource = null;
      if (videoEl) {
        try {
          videoEl.pause();
        } catch {
          // ignore
        }
        videoEl.removeAttribute('src');
        try {
          videoEl.load();
        } catch {
          // ignore
        }
        videoEl = null;
      }
      iframeEl = null;
      if (wrap.parentElement === mount) {
        mount.removeChild(wrap);
      }
    },
  };
}
