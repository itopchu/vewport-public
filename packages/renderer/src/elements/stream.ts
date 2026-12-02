import { mountVideoSource, type StreamSourceAuth } from './video';

/**
 * External video STREAM renderer — plays an external live/VOD source in a
 * real letterboxed `<video>` (NOT an iframe). Two transports in v1:
 *
 *   - `hls`  (.m3u8) → driven by the shared `mountVideoSource()` (hls.js, or
 *     Safari-native HLS), with optional per-request auth headers applied via
 *     hls.js `xhrSetup`.
 *   - `file` (progressive mp4/webm) → `<video>.src` set directly. The
 *     resolved URL is already auth-substituted upstream when the stream uses
 *     SIGNED_URL auth; header-mode auth cannot be attached to a bare
 *     `<video>.src` cross-origin, so a `file` stream relies on signedUrl /
 *     public access (documented contract).
 *
 * Modelled on the livestream element's `<video>` branch (same letterboxed
 * black wrapper + kiosk autoplay/teardown), but standalone so a composition
 * `stream` placement can mount one directly with its resolved auth.
 */

export type StreamProtocolLite = 'hls' | 'file';

export interface StreamRenderInput {
  /** Resolved stream URL (already signed when auth is signedUrl). */
  url: string;
  protocol: StreamProtocolLite;
  /** Resolved auth (headers for hls.js, or none/signedUrl). */
  auth: StreamSourceAuth;
}

export interface StreamRenderHandle {
  /** The wrapper element appended to the mount. */
  el: HTMLElement;
  /** Tear down hls.js + the video and detach. Idempotent. */
  dispose(): void;
}

function fillParent(el: HTMLElement): void {
  el.style.position = 'absolute';
  el.style.inset = '0';
  el.style.width = '100%';
  el.style.height = '100%';
}

/**
 * Mounts an external stream full-screen inside `mount`, letterboxed on black.
 * Autoplays muted (signage default) and loops off (a live stream never ends;
 * a VOD file replays via the player's advance logic, not here).
 */
export function renderStreamToDOM(
  input: StreamRenderInput,
  mount: HTMLElement,
): StreamRenderHandle {
  const wrap = document.createElement('div');
  wrap.dataset['scRole'] = 'stream';
  fillParent(wrap);
  wrap.style.background = '#000';
  wrap.style.overflow = 'hidden';

  const video = document.createElement('video');
  video.dataset.rendererType =
    input.protocol === 'hls' ? 'stream-hls' : 'stream-file';
  video.playsInline = true;
  video.autoplay = true;
  video.muted = true;
  video.defaultMuted = true;
  video.loop = false;
  video.controls = false;
  fillParent(video);
  video.style.objectFit = 'contain';
  video.style.background = '#000';
  video.style.pointerEvents = 'none';
  wrap.appendChild(video);

  let disposeSource: (() => void) | null = null;

  if (input.protocol === 'hls') {
    // Treat the URL as both the HLS manifest and the raw fallback so the
    // helper picks hls.js / native HLS and degrades gracefully. The resolved
    // auth is forwarded so header-mode credentials ride each hls.js request.
    void mountVideoSource(video, input.url, input.url, undefined, input.auth)
      .then((dispose) => {
        disposeSource = dispose;
        try {
          video.load();
        } catch {
          // jsdom / headless: load() may be absent.
        }
        const attempt = video.play();
        if (attempt && typeof attempt.catch === 'function') {
          attempt.catch(() => {
            // Muted autoplay is permitted everywhere; nothing else to do.
          });
        }
      })
      .catch(() => {
        // Dynamic import failed (offline build) — nothing renders, but the
        // wrapper stays so the next program change can replace it.
      });
  } else {
    // Progressive file: set the (already auth-substituted) URL directly.
    video.src = input.url;
    try {
      video.load();
    } catch {
      // jsdom / headless: load() may be absent.
    }
    const attempt = video.play();
    if (attempt && typeof attempt.catch === 'function') {
      attempt.catch(() => {
        // Muted autoplay is permitted everywhere.
      });
    }
  }

  mount.appendChild(wrap);

  return {
    el: wrap,
    dispose(): void {
      try {
        disposeSource?.();
      } catch {
        // hls.destroy() only throws on double-free — harmless.
      }
      disposeSource = null;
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
      if (wrap.parentElement === mount) {
        mount.removeChild(wrap);
      }
    },
  };
}
