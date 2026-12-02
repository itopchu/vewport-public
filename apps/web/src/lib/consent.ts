/**
 * Reads the shared consent choice written by the marketing site.
 *
 * The banner on vewport.com sets a first-party `vewport.consent` cookie scoped
 * to `.vewport.com`, so the dashboard on app.vewport.com reads the SAME cookie
 * — one choice governs both. If the visitor reached the dashboard without ever
 * seeing the banner (a direct signup on app.vewport.com), there is no cookie
 * yet and analytics stays opted-out (privacy-first default).
 */

export interface ConsentState {
  analytics: boolean;
  marketing: boolean;
}

/** Current consent, or null if the visitor has not chosen yet. */
export function readConsentCookie(): ConsentState | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)vewport\.consent=([^;]*)/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1] ?? '')) as {
      analytics?: boolean;
      marketing?: boolean;
    };
    return {
      analytics: parsed.analytics === true,
      marketing: parsed.marketing === true,
    };
  } catch {
    return null;
  }
}

/** Convenience: has the visitor granted product-analytics consent? */
export function analyticsConsented(): boolean {
  return readConsentCookie()?.analytics === true;
}

export const CONSENT_COOKIE = 'vewport.consent';
const CONSENT_COOKIE_VERSION = 1;
const CONSENT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60; // 180 days — matches marketing
/** Fired after the dashboard writes a new choice so live consumers re-read. */
export const CONSENT_CHANGE_EVENT = 'vewport:consent';

/**
 * Persist a consent choice from the dashboard (settings → privacy & cookies).
 * Writes the SAME `vewport.consent` cookie the marketing banner uses, scoped
 * to `.vewport.com` in production so one choice still governs both surfaces
 * (host-only in dev/preview for per-port testing). Dispatches
 * {@link CONSENT_CHANGE_EVENT} so AnalyticsProvider re-applies opt-in/out
 * without a reload.
 */
export function writeConsentCookie(state: ConsentState): void {
  if (typeof document === 'undefined') return;
  const payload = {
    v: CONSENT_COOKIE_VERSION,
    analytics: state.analytics,
    marketing: state.marketing,
  };
  const host = window.location.hostname;
  const domain = host.endsWith('vewport.com') ? '; Domain=.vewport.com' : '';
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie =
    `${CONSENT_COOKIE}=${encodeURIComponent(JSON.stringify(payload))}` +
    `; Max-Age=${CONSENT_MAX_AGE_SECONDS}; Path=/; SameSite=Lax${domain}${secure}`;
  window.dispatchEvent(
    new CustomEvent<ConsentState>(CONSENT_CHANGE_EVENT, { detail: state }),
  );
}
