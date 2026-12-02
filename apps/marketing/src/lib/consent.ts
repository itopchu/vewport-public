/**
 * Consent state — the single source of truth for whether the marketing site
 * may load analytics / advertising trackers.
 *
 * Design goals (the "nice & easy" doctrine):
 *  - Default DENIED. Nothing tracks until the visitor explicitly chooses.
 *  - One choice, two domains. The cookie is scoped to `.vewport.com` in
 *    production so a choice made on vewport.com also governs app.vewport.com
 *    (the dashboard reads the same cookie). On localhost the Domain attribute
 *    is omitted so dev still works across ports.
 *  - Google Consent Mode v2 friendly. `CONSENT_BOOTSTRAP` runs in <head>
 *    before any tag and sets every consent signal to `denied`, then upgrades
 *    to `granted` if a stored choice already allows it — so even a tag that
 *    slips in early stores nothing without consent.
 *
 * Client-safe: every function guards on `typeof document`. `CONSENT_BOOTSTRAP`
 * is a plain string injected by the server root layout and must not depend on
 * any bundle.
 */

export type ConsentCategory = 'analytics' | 'marketing';

export interface ConsentState {
  analytics: boolean;
  marketing: boolean;
}

export const CONSENT_COOKIE = 'vewport.consent';
const COOKIE_VERSION = 1;
const MAX_AGE_SECONDS = 60 * 60 * 24 * 180; // 180 days
const CONSENT_EVENT = 'vewport:consent';

interface StoredConsent extends ConsentState {
  v: number;
  ts: number;
}

/** Read the stored choice, or `null` if the visitor has not chosen yet. */
export function readConsent(): ConsentState | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(
    /(?:^|;\s*)vewport\.consent=([^;]*)/,
  );
  if (!match) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1] ?? '')) as Partial<StoredConsent>;
    return {
      analytics: parsed.analytics === true,
      marketing: parsed.marketing === true,
    };
  } catch {
    return null;
  }
}

/** True only once the visitor has made an explicit accept/decline choice. */
export function hasChosen(): boolean {
  return readConsent() !== null;
}

/** Persist a choice, fire the change event, and (re)sync Google Consent Mode. */
export function writeConsent(state: ConsentState): void {
  if (typeof document === 'undefined') return;
  const payload: StoredConsent = {
    v: COOKIE_VERSION,
    analytics: state.analytics,
    marketing: state.marketing,
    ts: Date.now(),
  };
  const host = window.location.hostname;
  const domain = host.endsWith('vewport.com') ? '; Domain=.vewport.com' : '';
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie =
    `${CONSENT_COOKIE}=${encodeURIComponent(JSON.stringify(payload))}` +
    `; Max-Age=${MAX_AGE_SECONDS}; Path=/; SameSite=Lax${domain}${secure}`;

  syncConsentMode(state);
  window.dispatchEvent(new CustomEvent<ConsentState>(CONSENT_EVENT, { detail: state }));
}

/**
 * Push a Google Consent Mode v2 `update` reflecting the current choice. Safe to
 * call before gtag.js loads — the command queues on `dataLayer`.
 */
export function syncConsentMode(state: ConsentState): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { gtag?: (...args: unknown[]) => void };
  if (typeof w.gtag !== 'function') return;
  w.gtag('consent', 'update', {
    analytics_storage: state.analytics ? 'granted' : 'denied',
    ad_storage: state.marketing ? 'granted' : 'denied',
    ad_user_data: state.marketing ? 'granted' : 'denied',
    ad_personalization: state.marketing ? 'granted' : 'denied',
  });
}

/** Subscribe to consent changes. Returns an unsubscribe fn. */
export function onConsentChange(cb: (state: ConsentState) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (e: Event): void => cb((e as CustomEvent<ConsentState>).detail);
  window.addEventListener(CONSENT_EVENT, handler);
  return () => window.removeEventListener(CONSENT_EVENT, handler);
}

const REOPEN_EVENT = 'vewport:consent-reopen';

/**
 * Ask the mounted ConsentBanner to show itself again (the footer "Cookie
 * settings" button). GDPR requires withdrawing consent to be as easy as
 * giving it — this is that path.
 */
export function requestConsentReopen(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(REOPEN_EVENT));
}

/** Banner-side listener for {@link requestConsentReopen}. */
export function onConsentReopenRequest(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(REOPEN_EVENT, cb);
  return () => window.removeEventListener(REOPEN_EVENT, cb);
}

/**
 * Pre-paint Consent Mode v2 bootstrap. Injected as an inline <script> in the
 * root layout's <head>, before any tracker. Sets all signals to `denied`, then
 * upgrades from a stored choice if present. Minified, bundle-free.
 */
export const CONSENT_BOOTSTRAP =
  `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}` +
  `window.gtag=window.gtag||gtag;` +
  `gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied',wait_for_update:500});` +
  `try{var m=document.cookie.match(/(?:^|;\\s*)vewport\\.consent=([^;]*)/);if(m){var c=JSON.parse(decodeURIComponent(m[1]));var u={analytics_storage:c.analytics?'granted':'denied',ad_storage:c.marketing?'granted':'denied',ad_user_data:c.marketing?'granted':'denied',ad_personalization:c.marketing?'granted':'denied'};gtag('consent','update',u);}}catch(e){}`;
