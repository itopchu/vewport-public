const STORAGE_KEY_PREFIX = 'vewport.player';

/** Single path segment that is accepted as a slug (org or screen). */
const SLUG_SEGMENT = /^[A-Za-z0-9_-]{4,64}$/;
/** localStorage key suffix used when the URL carries no usable slug. A
 *  distinct sentinel (never the bare global key) so a no-slug load can't
 *  share a bucket with any real screen URL. */
const NO_URL_SENTINEL = '__nourl__';

/**
 * Valid path segments of the current kiosk URL, CASE PRESERVED. Screen slugs
 * are case-sensitive and carry an uppercase Crockford suffix (e.g.
 * `lobby-1-GGMP`); the server compares the echoed slug to the stored slug
 * byte-for-byte, so we must NOT lowercase here or every paired device would
 * 401 on a case mismatch.
 */
function urlSlugSegments(): string[] {
  if (typeof window === 'undefined') return [];
  return window.location.pathname
    .split('/')
    .filter(Boolean)
    .filter((s) => SLUG_SEGMENT.test(s));
}

/**
 * Storage namespace derived from the ENTIRE kiosk URL path, so every distinct
 * screen URL (`/org/screen-a` vs `/org/screen-b`, or `/screen-a`) gets its own
 * token/screen/config bucket. This is the core of the pairing-licensing fix:
 * pairing one screen can no longer satisfy another screen's URL in the same
 * browser. Returns null only when the URL has no usable slug at all.
 */
export function getScreenUrlKey(): string | null {
  const segments = urlSlugSegments();
  return segments.length > 0 ? segments.join('.') : null;
}

/**
 * The screen slug specifically — the LAST path segment. Prod kiosk URLs are
 * `/<orgSlug>/<screenSlug>`, so the last segment is the screen. Echoed back to
 * the server (X-Screen-Slug / socket auth) so the token is bound to this
 * screen, and compared against the stored screen on boot. Null when absent.
 */
export function getUrlScreenSlug(): string | null {
  const segments = urlSlugSegments();
  return segments.length > 0 ? segments[segments.length - 1]! : null;
}

/**
 * True when the page was opened by the server-side recorder (the URL carries
 * a `recorderToken`). A recording is a fixed, short-lived snapshot of the
 * screen's current content — it must NOT open the live realtime socket or the
 * analytics channel: the recorder grant is an HTTP-only credential the WS
 * gateway doesn't accept, and the player's auth-reject circuit-breaker would
 * otherwise unpair and fall back to the pairing screen mid-capture.
 */
export function isRecorderMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).has('recorderToken');
  } catch {
    return false;
  }
}

/**
 * The plaintext enrollment token carried by a no-code provisioning deep link
 * (`<playerUrl>?enroll=<token>`, pairing-redesign P3.3), or null when absent.
 *
 * Mirrors {@link isRecorderMode}'s URL-param detection. The param name is
 * `enroll` — DISTINCT from the legacy `?code=`/`?pair=` operator-shows-code
 * deep link (handled in PairingScreen) so the two flows never collide. An empty
 * value (`?enroll=`) reads as null. We only sanity-check non-emptiness here; the
 * server is the authority on validity and rejects a bad token with 410.
 */
export function getEnrollTokenFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = new URLSearchParams(window.location.search).get('enroll');
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function resolveStorageKey(
  suffix: 'token' | 'screen' | 'config' | 'watchdog' | 'crash' | 'diagnostics',
): string {
  const key = getScreenUrlKey() ?? NO_URL_SENTINEL;
  return STORAGE_KEY_PREFIX + '.' + key + '.' + suffix;
}

export const STORAGE_KEYS = {
  get token(): string {
    return resolveStorageKey('token');
  },
  get screen(): string {
    return resolveStorageKey('screen');
  },
  get config(): string {
    return resolveStorageKey('config');
  },
  /**
   * Playback-watchdog trip record (Sprint 4.5) — reload budget + pending trip
   * evidence that must survive the watchdog's own `location.reload()`. Same
   * per-URL bucket as token/screen/config so two screens sharing a browser
   * never share a budget.
   */
  get watchdog(): string {
    return resolveStorageKey('watchdog');
  },
  /**
   * Render-crash reload budget (ErrorBoundary) — the timestamps of recent
   * React error-boundary catches that must survive the boundary's own
   * `location.reload()`. Same per-URL bucket as token/screen/config/watchdog
   * so two screens sharing a browser never share a budget.
   *
   * Deliberately a SIBLING key of `watchdog`, not a field inside the watchdog
   * record: that record is keyed by content signature and is cleared whenever
   * the mounted content changes, which would silently forgive a crash loop
   * that spans a content push — exactly the case the budget must survive.
   */
  get crash(): string {
    return resolveStorageKey('crash');
  },
  /**
   * Offline diagnostics spool — reports whose POST failed, held until the
   * realtime channel comes back (see `utils/diagnostics-spool.ts`). Failures
   * CLUSTER during an outage, which is exactly when the POST cannot land, so
   * without this the most valuable diagnostics are the ones guaranteed to be
   * lost. Same per-URL bucket as token/screen/config/watchdog/crash so two
   * screens sharing a browser never mix each other's evidence.
   */
  get diagnostics(): string {
    return resolveStorageKey('diagnostics');
  },
} as const;

export const WS_NAMESPACE = '/screens';
/**
 * Default heartbeat cadence — used for pre-config beats and whenever the
 * server-carried `config.heartbeatIntervalSeconds` is absent or invalid.
 * The server can retune the cadence per config (Phase 3.3); any applied
 * value is clamped to [HEARTBEAT_INTERVAL_MIN_MS, HEARTBEAT_INTERVAL_MAX_MS].
 */
export const HEARTBEAT_INTERVAL_MS = 30_000;
/**
 * Floor for a server-carried cadence: beats also drive the clock-offset
 * filter and the playback-watchdog tick, and sub-10s beats would just burn
 * battery/network for no presence gain.
 */
export const HEARTBEAT_INTERVAL_MIN_MS = 10_000;
/**
 * HARD CAP for a server-carried cadence. Every dependent window is sized for
 * ≤60s: the server's offline grace expects 3 missed beats (90s default), the
 * dashboard playhead hides after 65s without fresh data, and the min-RTT
 * clock filter's 8-beat window must stay a minutes-scale horizon. A larger
 * value from a buggy/hostile config payload is clamped, never obeyed.
 */
export const HEARTBEAT_INTERVAL_MAX_MS = 60_000;
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
export const RECONNECT_RANDOMIZATION_FACTOR = 0.5;
export const IDENTIFY_OVERLAY_MS = 5_000;
/**
 * How long the green "Online" confirmation pill stays on the served screen
 * after a (re)connection before it auto-hides. The offline pill, by contrast,
 * stays for the whole duration of an outage. Kept short so a healthy 24/7
 * screen shows no permanent status indicator.
 */
export const ONLINE_STATUS_MS = 10_000;
