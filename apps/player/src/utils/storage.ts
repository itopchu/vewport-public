import type { PlayerConfig, Screen } from '@vewport/shared-types';
import { STORAGE_KEYS, getUrlScreenSlug } from './constants';

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // localStorage full/blocked — non-fatal
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function readJson<T>(key: string): T | null {
  const raw = safeGet(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function getStoredToken(): string | null {
  return safeGet(STORAGE_KEYS.token);
}

export function setStoredToken(token: string): void {
  safeSet(STORAGE_KEYS.token, token);
}

export function clearStoredToken(): void {
  safeRemove(STORAGE_KEYS.token);
}

export function getStoredScreen(): Screen | null {
  return readJson<Screen>(STORAGE_KEYS.screen);
}

export function setStoredScreen(screen: Screen): void {
  safeSet(STORAGE_KEYS.screen, JSON.stringify(screen));
}

export function clearStoredScreen(): void {
  safeRemove(STORAGE_KEYS.screen);
}

export function getStoredConfig(): PlayerConfig | null {
  return readJson<PlayerConfig>(STORAGE_KEYS.config);
}

export function setStoredConfig(config: PlayerConfig): void {
  safeSet(STORAGE_KEYS.config, JSON.stringify(config));
}

export function clearStoredConfig(): void {
  safeRemove(STORAGE_KEYS.config);
}

export function clearAllPlayerState(): void {
  clearStoredToken();
  clearStoredScreen();
  clearStoredConfig();
}

/**
 * The screen slug to bind authenticated requests to (X-Screen-Slug header /
 * socket auth field). Prefers the CLAIMED screen — the screen this device's
 * token was issued for, persisted at pairing — so the server's slug binding is
 * enforced even when the device runs on the generic player URL (no slug in the
 * path). Falls back to the URL slug for the brief pre-pair window and for legacy
 * per-screen-URL deployments (where the two are identical anyway). Null when
 * neither is available, in which case the server resolves by the globally-unique
 * token hash alone (still correct, just without the slug cross-check).
 *
 * This is what decouples the player URL from the screen: the token always
 * authenticates as its OWN screen regardless of the address bar.
 */
export function getEffectiveScreenSlug(): string | null {
  return getStoredScreen()?.slug ?? getUrlScreenSlug();
}

/**
 * A fully-paired localStorage bucket: a token plus the claimed screen it was
 * issued for (and any cached config), recovered from a URL namespace in this
 * browser.
 */
export interface StoredBucket {
  /** The URL-derived namespace, e.g. `acme.lobby-1` or the bare `__nourl__`. */
  bucketKey: string;
  token: string;
  screen: Screen;
  config: PlayerConfig | null;
}

const BUCKET_SCREEN_KEY_RE = /^vewport\.player\.(.+)\.screen$/;

/**
 * Every fully-paired bucket (token + claimed screen) currently in localStorage,
 * across all URL namespaces. Used to recover a screen that paired under a
 * different URL bucket than the one now open.
 */
function readPairedBuckets(): StoredBucket[] {
  if (typeof window === 'undefined') return [];
  let count = 0;
  try {
    count = window.localStorage.length;
  } catch {
    return [];
  }
  const buckets: StoredBucket[] = [];
  for (let i = 0; i < count; i += 1) {
    let key: string | null = null;
    try {
      key = window.localStorage.key(i);
    } catch {
      continue;
    }
    const match = key?.match(BUCKET_SCREEN_KEY_RE);
    if (!match) continue;
    const bucketKey = match[1]!;
    const base = 'vewport.player.' + bucketKey + '.';
    const token = safeGet(base + 'token');
    const screen = readJson<Screen>(base + 'screen');
    if (!token || !screen?.slug) continue;
    buckets.push({
      bucketKey,
      token,
      screen,
      config: readJson<PlayerConfig>(base + 'config'),
    });
  }
  return buckets;
}

/**
 * Cross-bucket pairing recovery. The same physical screen can pair under one URL
 * namespace and later be opened under another — most commonly a device paired on
 * the bare player URL (`__nourl__`) then reopened at the `/<org>/<screen>` URL the
 * dashboard hands out (or vice-versa). The token is still valid server-side but
 * lives in a different bucket, so the device falsely falls back to the pairing
 * screen.
 *
 * Returns a stored bucket safe to adopt for the URL now open, WITHOUT weakening
 * the anti-licensing isolation:
 *  - With a URL screen slug, only a bucket whose CLAIMED screen slug equals it is
 *    eligible — a token can never surface at a URL belonging to another screen.
 *  - On the bare/generic URL (no slug) a single-screen kiosk recovers only when
 *    EXACTLY ONE paired bucket exists; multiple → ambiguous → fall back to pairing.
 */
export function findAdoptableBucket(urlSlug: string | null): StoredBucket | null {
  const buckets = readPairedBuckets();
  if (buckets.length === 0) return null;
  if (urlSlug) {
    return buckets.find((bucket) => bucket.screen.slug === urlSlug) ?? null;
  }
  return buckets.length === 1 ? buckets[0]! : null;
}

/**
 * Copy a recovered bucket's token / screen / config into the CURRENT URL's
 * bucket, so subsequent boots resolve instantly and the server slug cross-check
 * (X-Screen-Slug === stored screen slug) keeps passing.
 */
export function adoptBucket(bucket: StoredBucket): void {
  setStoredToken(bucket.token);
  setStoredScreen(bucket.screen);
  if (bucket.config) setStoredConfig(bucket.config);
}

/**
 * Pairing-licensing fix migration. The old player keyed token/screen/config
 * either globally (`vewport.player.<suffix>`) or by the FIRST URL segment
 * (`vewport.player.<orgSlug>.<suffix>`) — so pairing one screen in an org
 * leaked the token to every other screen URL in that org. The new scheme
 * keys by the full path (`vewport.player.<orgSlug>.<screenSlug>.<suffix>`).
 *
 * On first boot of the new bundle there is no value under the new key, so the
 * device would correctly show the PairingScreen — but the ambiguous OLD
 * buckets must be purged so they can never be read again. We remove exactly
 * the legacy buckets THIS URL could have written (the global keys + the
 * first-segment key), leaving any correctly-isolated new-scheme bucket (for
 * this or any other screen URL) untouched. Net effect: a device that was
 * abusing one code across URLs loses the free ride and re-pairs cleanly once.
 *
 * Idempotent and safe to call on every boot.
 */
export function migrateLegacyStorage(): void {
  if (typeof window === 'undefined') return;
  const prefix = 'vewport.player';
  const suffixes = ['token', 'screen', 'config'] as const;

  const legacyKeys: string[] = [];
  for (const suffix of suffixes) {
    // Global legacy bucket: vewport.player.<suffix>
    legacyKeys.push(prefix + '.' + suffix);
  }

  // Old first-segment (org-slug) bucket: vewport.player.<firstSegment>.<suffix>.
  // The old getScreenSlug() took the raw first path segment without
  // lowercasing, so purge both the raw and lowercased forms.
  const firstSegment = window.location.pathname.split('/').filter(Boolean)[0];
  if (firstSegment) {
    const variants = new Set([firstSegment, firstSegment.toLowerCase()]);
    for (const seg of variants) {
      for (const suffix of suffixes) {
        legacyKeys.push(prefix + '.' + seg + '.' + suffix);
      }
    }
  }

  // Never delete the buckets the NEW scheme owns for the current URL.
  const current = new Set<string>([
    STORAGE_KEYS.token,
    STORAGE_KEYS.screen,
    STORAGE_KEYS.config,
  ]);

  for (const key of legacyKeys) {
    if (!current.has(key)) {
      safeRemove(key);
    }
  }
}
