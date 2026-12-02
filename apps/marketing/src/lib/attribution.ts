/**
 * First-touch attribution capture.
 *
 * On the first marketing-site page a visitor lands on, we record where they
 * came from (utm_* / ad-click ids / referrer / landing path) in a first-party
 * `vewport.attribution` cookie. First-touch WINS — once written it is never
 * overwritten, so the *original* channel survives even if the visitor browses
 * around before signing up.
 *
 * This is strictly first-party, functional attribution (no third party ever
 * sees it) so it does not require analytics consent — it is the equivalent of
 * remembering which page someone arrived on. It is scoped to `.vewport.com` in
 * production so app.vewport.com can read the same cookie at signup and persist
 * it onto the new organization (one shared cookie, no query-string hand-off
 * needed for same-site subdomains). On localhost the Domain attribute is
 * omitted; cookies are not port-specific, so :4403 → :4401 still shares it.
 *
 * robots.ts already disallows `/*?utm_*`, so decorated URLs are never indexed.
 */

export interface MarketingAttribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  referrer?: string;
  landingPath?: string;
  gclid?: string;
  fbclid?: string;
}

export const ATTRIBUTION_COOKIE = 'vewport.attribution';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days
const SHORT = 255;
const LONG = 2048;

function clip(value: string | null, max: number): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/** Read the stored first-touch attribution, or null if none captured yet. */
export function readAttribution(): MarketingAttribution | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)vewport\.attribution=([^;]*)/);
  if (!match) return null;
  try {
    return JSON.parse(decodeURIComponent(match[1] ?? '')) as MarketingAttribution;
  } catch {
    return null;
  }
}

/**
 * Capture first-touch attribution if not already stored. No-op on the server,
 * and a no-op once a cookie exists (first-touch wins). Always records the
 * landing path + referrer so even organic/direct entries carry an entry point.
 */
export function captureFirstTouch(): void {
  if (typeof document === 'undefined') return;
  if (readAttribution() !== null) return;

  const params = new URLSearchParams(window.location.search);
  const attribution: MarketingAttribution = {
    utmSource: clip(params.get('utm_source'), SHORT),
    utmMedium: clip(params.get('utm_medium'), SHORT),
    utmCampaign: clip(params.get('utm_campaign'), SHORT),
    utmTerm: clip(params.get('utm_term'), SHORT),
    utmContent: clip(params.get('utm_content'), SHORT),
    gclid: clip(params.get('gclid'), SHORT),
    fbclid: clip(params.get('fbclid'), SHORT),
    referrer: clip(document.referrer || null, LONG),
    landingPath: clip(window.location.pathname, LONG),
  };

  // Strip undefined keys so the cookie stays compact.
  const compact: MarketingAttribution = {};
  for (const [key, value] of Object.entries(attribution)) {
    if (value !== undefined) compact[key as keyof MarketingAttribution] = value;
  }

  const host = window.location.hostname;
  const domain = host.endsWith('vewport.com') ? '; Domain=.vewport.com' : '';
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie =
    `${ATTRIBUTION_COOKIE}=${encodeURIComponent(JSON.stringify(compact))}` +
    `; Max-Age=${MAX_AGE_SECONDS}; Path=/; SameSite=Lax${domain}${secure}`;
}
