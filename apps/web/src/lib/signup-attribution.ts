import type { RegisterAttribution } from './auth-api';

/**
 * Read first-touch attribution at signup.
 *
 * The marketing site writes a first-party `vewport.attribution` cookie scoped
 * to `.vewport.com`, so it is readable here on app.vewport.com without any
 * query-string hand-off (same registrable domain). On localhost the cookie has
 * no Domain attribute and is shared across ports, so dev works too. Returns
 * undefined when there is nothing to forward (a direct signup).
 */
export function readSignupAttribution(): RegisterAttribution | undefined {
  if (typeof document === 'undefined') return undefined;
  const match = document.cookie.match(/(?:^|;\s*)vewport\.attribution=([^;]*)/);
  if (!match) return undefined;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1] ?? '')) as RegisterAttribution;
    return parsed && Object.keys(parsed).length > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Read a `?ref=<code>` referral code from a location search string, if present. */
export function readReferralCode(search: string): string | undefined {
  const code = new URLSearchParams(search).get('ref');
  return code ? code.trim().slice(0, 16) || undefined : undefined;
}
