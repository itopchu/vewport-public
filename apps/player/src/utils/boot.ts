import { getEnrollTokenFromUrl, getUrlScreenSlug } from './constants';
import {
  adoptBucket,
  clearAllPlayerState,
  findAdoptableBucket,
  getStoredScreen,
  getStoredToken,
  migrateLegacyStorage,
} from './storage';

/**
 * Resolve the boot token, applying the pairing-licensing fix AND cross-bucket
 * reconnect recovery:
 *  1. Purge legacy/ambiguous localStorage buckets (one-time, idempotent).
 *  2. If THIS URL's bucket holds a token whose claimed screen slug doesn't match
 *     the URL slug, treat as a borrowing attempt and wipe — a token can never
 *     boot a screen other than its own. Defence-in-depth on top of the per-URL
 *     storage isolation; the server also enforces the bind via the X-Screen-Slug
 *     header / socket auth.
 *  3. If THIS URL's bucket is empty, recover a token the SAME screen stored under
 *     a different URL bucket (the default device flow pairs on the bare URL, but
 *     the dashboard hands out the `/<org>/<screen>` URL — different buckets). Only
 *     a bucket that provably belongs to this URL's screen is adopted, so the
 *     isolation invariant holds. Fixes "a paired device isn't recognised after
 *     the URL changes".
 *
 * Engine-free (no env / socket / renderer imports) so it is cheap to unit
 * test and safe to run in the App `useState` initializer.
 */
export function resolveInitialToken(): string | null {
  migrateLegacyStorage();
  const urlSlug = getUrlScreenSlug();
  const token = getStoredToken();

  if (token) {
    const stored = getStoredScreen();
    if (urlSlug && stored && stored.slug !== urlSlug) {
      clearAllPlayerState();
      return null;
    }
    return token;
  }

  const adoptable = findAdoptableBucket(urlSlug);
  if (adoptable) {
    adoptBucket(adoptable);
    return adoptable.token;
  }
  return null;
}

/**
 * No-code provisioning deep link (pairing-redesign P3.3). Returns the plaintext
 * enrollment token from `?enroll=<token>` ONLY when this device has no stored
 * token yet — i.e. a fresh, unpaired player. An already-paired device ignores
 * the param entirely (its stored token wins), so a stray `?enroll=` never
 * re-provisions a live screen, and the enroll attempt is a one-time thing:
 * after a successful enroll the param is stripped (see {@link stripEnrollParam})
 * AND the token is now stored, so neither condition holds on reload → no loop.
 *
 * Engine-free and synchronous, like {@link resolveInitialToken}, so it is safe
 * to call in the App `useState`/`useEffect` boot path. The async enroll fetch
 * itself lives in App, not here.
 */
export function resolveEnrollToken(): string | null {
  if (getStoredToken()) return null;
  return getEnrollTokenFromUrl();
}

/**
 * Idempotently strip the `?enroll=<token>` param from the address bar via
 * history.replaceState (preserving every OTHER query param + the hash), so a
 * reload cannot replay the enrollment token. Called right after a successful
 * enroll, BEFORE booting to playback. No-op (and returns true) when the param is
 * already absent, so it is safe to call defensively / re-check.
 *
 * Returns whether the param is gone afterwards (always true on success; false
 * only if the History API is unavailable and the param somehow remains) so the
 * caller can assert the strip landed.
 */
export function stripEnrollParam(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('enroll')) return true;
    url.searchParams.delete('enroll');
    window.history.replaceState(
      null,
      '',
      url.pathname + url.search + url.hash,
    );
    // Re-check against the live location: the strip must be observable to a
    // subsequent getEnrollTokenFromUrl(), or a reload would re-enroll.
    return getEnrollTokenFromUrl() === null;
  } catch {
    return false;
  }
}
