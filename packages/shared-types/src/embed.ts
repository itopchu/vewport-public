/**
 * External embed support — YouTube / Vimeo / generic webpage URLs rendered
 * as a sandboxed iframe (operator decision: iframe embeds, ZERO egress; we
 * do NOT proxy). This module is the single source of truth for the
 * watch-URL → embeddable-player-URL transform, shared by:
 *
 *   - the renderer (`renderEmbedToDOM`, and the livestream element's
 *     `toEmbedUrl` thin wrapper),
 *   - the API (composition `resolvePlacementContent` + `createEmbed`),
 *   - the web app (client-side validation before `addEmbedMedia`).
 *
 * Framework-free, zero dependencies — safe to import from the renderer
 * (browser), the API (Node), and the web app alike.
 *
 * Privacy: YouTube is ALWAYS rewritten to the `youtube-nocookie.com` host
 * (EU/GDPR — minimises third-party tracking cookies set before a viewer
 * interacts), and embeds autoplay muted + looping so a signage screen plays
 * unattended.
 */

export type EmbedProvider =
  | 'youtube'
  | 'vimeo'
  | 'gslides'
  | 'powerbi'
  | 'generic';

/**
 * Default auto-advance cadence (ms) baked into a Google Slides "Publish to
 * web" embed when the source URL doesn't specify `delayms`. Five seconds
 * is a comfortable signage default.
 */
export const GSLIDES_DEFAULT_DELAY_MS = 5000;

export interface EmbedInfo {
  provider: EmbedProvider;
  /** The URL to set as the iframe `src`. */
  embedUrl: string;
}

/**
 * Resolve an external URL to its embeddable iframe form.
 *
 *   - Returns `null` for non-http(s) input (a caller renders a blank frame
 *     rather than framing a `javascript:`/`data:` URL).
 *   - YouTube (watch / `youtu.be` / `shorts` / `m.youtube`) →
 *     `https://www.youtube-nocookie.com/embed/<id>` with autoplay + muted
 *     + looping params so a signage screen plays unattended.
 *   - Vimeo (`vimeo.com/<id>` / `player.vimeo.com`) →
 *     `https://player.vimeo.com/video/<id>` with autoplay + muted + loop.
 *   - Anything else → provider `'generic'`, `embedUrl` is the URL as-is
 *     (a generic webpage is a valid signage embed).
 */
export function detectEmbed(url: string): EmbedInfo | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  const host = u.hostname.replace(/^www\./, '').toLowerCase();

  const youtubeId = extractYouTubeId(u, host);
  if (youtubeId) {
    return {
      provider: 'youtube',
      embedUrl: buildYouTubeEmbedUrl(youtubeId),
    };
  }

  const vimeoId = extractVimeoId(u, host);
  if (vimeoId) {
    return {
      provider: 'vimeo',
      embedUrl:
        'https://player.vimeo.com/video/' +
        vimeoId +
        '?autoplay=1&muted=1&loop=1',
    };
  }

  const slides = buildGoogleSlidesEmbedUrl(u, host);
  if (slides) {
    return { provider: 'gslides', embedUrl: slides };
  }

  if (isPowerBiViewUrl(u, host)) {
    // A Power BI "Publish to web" URL is already an embeddable iframe src.
    return { provider: 'powerbi', embedUrl: url };
  }

  return { provider: 'generic', embedUrl: url };
}

/**
 * Recognise a Google Slides "Publish to web" URL and return its auto-advancing
 * iframe `src`. Accepts the published `/presentation/d/e/<pubId>/pub` form (and
 * a bare `/embed`), rewrites `/pub` → `/embed`, and ENSURES the signage
 * auto-advance params (`start=true`, `loop=true`, and a `delayms` cadence).
 * Returns `null` for a non-published Slides URL (e.g. an `/edit` link) so the
 * caller can surface a "publish to the web first" hint rather than framing a
 * login wall.
 */
function buildGoogleSlidesEmbedUrl(u: URL, host: string): string | null {
  if (host !== 'docs.google.com') return null;
  // Published deck: /presentation/d/e/<pubId>/pub  (or already /embed)
  const m = u.pathname.match(
    /^\/presentation\/d\/e\/([^/]+)\/(?:pub|embed)\/?$/,
  );
  if (!m) return null;
  const pubId = m[1];
  const delay = u.searchParams.get('delayms');
  const delayMs =
    delay && /^\d+$/.test(delay) ? delay : String(GSLIDES_DEFAULT_DELAY_MS);
  const params = new URLSearchParams({
    start: 'true',
    loop: 'true',
    delayms: delayMs,
  });
  return (
    'https://docs.google.com/presentation/d/e/' +
    pubId +
    '/embed?' +
    params.toString()
  );
}

/** True for a Power BI "Publish to web" view URL (`app.powerbi.com/view?r=…`). */
function isPowerBiViewUrl(u: URL, host: string): boolean {
  return host === 'app.powerbi.com' && u.pathname.replace(/\/+$/, '') === '/view';
}

/**
 * Host-only predicate: does this URL look like a Slides / Power BI publish-to-web
 * link? Used by the web app to OFFER the "import as a live dashboard embed"
 * action. A `true` result does NOT guarantee {@link detectEmbed} extracts a
 * usable embed (e.g. an unpublished Slides `/edit` URL) — callers still call
 * `detectEmbed`.
 */
export function isLikelyDashboardEmbedUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  if (host === 'app.powerbi.com') return true;
  return host === 'docs.google.com' && u.pathname.startsWith('/presentation/');
}

/**
 * Cheap host-only predicate used by client-side UI to *suggest* converting
 * a pasted URL into an embed. A `true` result means the host looks like a
 * known video provider; it does NOT guarantee `detectEmbed` will extract an
 * id (e.g. a YouTube channel page). Callers that need the embeddable URL
 * must still call {@link detectEmbed}.
 */
export function isLikelyEmbedUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  return (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtu.be' ||
    host === 'vimeo.com' ||
    host === 'player.vimeo.com'
  );
}

/** Extract a YouTube video id from watch / youtu.be / shorts / embed forms. */
function extractYouTubeId(u: URL, host: string): string | null {
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (u.pathname.startsWith('/embed/')) {
      const id = u.pathname.slice('/embed/'.length).split('/')[0];
      return id || null;
    }
    if (u.pathname.startsWith('/shorts/')) {
      const id = u.pathname.slice('/shorts/'.length).split('/')[0];
      return id || null;
    }
    const v = u.searchParams.get('v');
    return v && v.length > 0 ? v : null;
  }
  if (host === 'youtu.be') {
    const id = u.pathname.replace(/^\/+/, '').split('/')[0];
    return id || null;
  }
  return null;
}

/** Extract a numeric Vimeo video id from vimeo.com / player.vimeo.com. */
function extractVimeoId(u: URL, host: string): string | null {
  if (host === 'vimeo.com') {
    const id = u.pathname.split('/').filter(Boolean)[0];
    return id && /^\d+$/.test(id) ? id : null;
  }
  if (host === 'player.vimeo.com') {
    // /video/<id>
    const parts = u.pathname.split('/').filter(Boolean);
    const idx = parts.indexOf('video');
    const id = idx >= 0 ? parts[idx + 1] : parts[0];
    return id && /^\d+$/.test(id) ? id : null;
  }
  return null;
}

/**
 * Build the privacy-preserving YouTube embed URL. Always the
 * `youtube-nocookie.com` host; autoplay muted + looping (a single-video
 * loop needs `playlist=<id>` alongside `loop=1`).
 */
function buildYouTubeEmbedUrl(id: string): string {
  const safeId = encodeURIComponent(id);
  const params =
    'rel=0&playsinline=1&autoplay=1&mute=1&loop=1&playlist=' + safeId;
  return 'https://www.youtube-nocookie.com/embed/' + safeId + '?' + params;
}
