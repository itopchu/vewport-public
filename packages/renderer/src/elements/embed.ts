import { detectEmbed } from '@vewport/shared-types';

/**
 * External embed renderer — frames a YouTube / Vimeo / generic webpage URL
 * in a sandboxed `<iframe>` filling its parent (operator decision: iframe
 * embeds, ZERO egress; we do NOT proxy). Modelled on the livestream
 * element's embed branch, but standalone so a composition placement (or a
 * design VideoElement marked `isEmbed`) can mount one directly.
 *
 * The watch-URL → embeddable-player-URL transform lives in
 * `@vewport/shared-types` (`detectEmbed`) so the renderer, the API, and the
 * web app all agree on exactly what gets framed. A non-http(s) URL yields
 * no `EmbedInfo`, so we frame the raw `url` as a last resort (the sandbox
 * keeps it inert).
 */

export interface EmbedRenderHandle {
  /** The wrapper element appended to the mount. */
  el: HTMLElement;
  /** Detach the iframe from the mount. Idempotent. */
  dispose(): void;
}

export interface EmbedRenderOptions {
  /**
   * P1b — periodic iframe-reload cadence (ms). When set (and ≥ the 30s floor),
   * the iframe is reloaded on this interval so a "Publish to web" Google Slides
   * deck or a Power BI report picks up edits / fresh data without re-pairing
   * the screen. Reload uses a cache-busting query param so a same-URL reload
   * actually re-fetches. Absent / 0 ⇒ no reload (the embed's own auto-advance,
   * e.g. Slides `delayms`, still runs).
   */
  refreshMs?: number;
}

const EMBED_REFRESH_FLOOR_MS = 30_000;

function withCacheBust(url: string, counter: number): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_vwr=${counter}`;
}

function fillParent(el: HTMLElement): void {
  el.style.position = 'absolute';
  el.style.inset = '0';
  el.style.width = '100%';
  el.style.height = '100%';
}

/**
 * Mounts `url` full-screen inside `mount` as a sandboxed iframe. The wrapper
 * is letterboxed on a black background so a mismatched aspect ratio doesn't
 * stretch — consistent with the player's `contain` fit policy.
 */
export function renderEmbedToDOM(
  url: string,
  mount: HTMLElement,
  opts: EmbedRenderOptions = {},
): EmbedRenderHandle {
  const wrap = document.createElement('div');
  wrap.dataset['scRole'] = 'embed';
  fillParent(wrap);
  wrap.style.background = '#000';
  wrap.style.overflow = 'hidden';

  const embed = detectEmbed(url);
  const baseSrc = embed?.embedUrl ?? url;
  const iframe = document.createElement('iframe');
  iframe.dataset.rendererType = 'embed';
  iframe.src = baseSrc;
  iframe.title = 'Embedded content';
  fillParent(iframe);
  iframe.style.border = '0';
  // Use setAttribute (not the `.allow` / `.sandbox` properties): it reflects
  // to the DOM attribute in every environment — browsers, and jsdom which
  // does not reflect those property setters — and is what CSP/sandbox tooling
  // inspects. Same outcome in a real browser, more robust everywhere.
  iframe.setAttribute(
    'allow',
    'autoplay; encrypted-media; picture-in-picture; fullscreen',
  );
  // Sandbox the frame: allow scripts + same-origin (players like YouTube
  // need both) and presentation/popups for fullscreen, but withhold
  // top-navigation + form submission + pointer-lock so a hostile embed
  // cannot hijack the kiosk.
  iframe.setAttribute(
    'sandbox',
    'allow-scripts allow-same-origin allow-presentation allow-popups',
  );
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = 'no-referrer-when-downgrade';
  wrap.appendChild(iframe);

  mount.appendChild(wrap);

  // P1b — periodic reload so a published Slides deck / Power BI report picks up
  // edits without re-pairing. Floored at 30s; reload via a cache-busting param
  // so a same-URL refresh actually re-fetches.
  let reloadTimer: ReturnType<typeof setInterval> | null = null;
  const refreshMs = opts.refreshMs ?? 0;
  if (refreshMs >= EMBED_REFRESH_FLOOR_MS && typeof setInterval === 'function') {
    let counter = 0;
    reloadTimer = setInterval(() => {
      counter += 1;
      try {
        iframe.src = withCacheBust(baseSrc, counter);
      } catch {
        // ignore — a hostile/sandboxed frame rejecting the reload is non-fatal
      }
    }, refreshMs);
  }

  return {
    el: wrap,
    dispose(): void {
      if (reloadTimer !== null) {
        clearInterval(reloadTimer);
        reloadTimer = null;
      }
      // Clearing src first stops media playback before detaching.
      try {
        iframe.src = 'about:blank';
      } catch {
        // ignore
      }
      if (wrap.parentElement === mount) {
        mount.removeChild(wrap);
      }
    },
  };
}
