function required(name: keyof ImportMetaEnv, value: string | undefined): string {
  if (!value || value.length === 0) {
    throw new Error('Missing environment variable: ' + String(name));
  }
  return value;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];

/**
 * Parse VITE_WEBRTC_ICE_SERVERS — a JSON-encoded array of `RTCIceServer`
 * descriptors. Mirrors `WEBRTC_ICE_SERVERS` on the api side. A bad value
 * is logged-and-defaulted rather than thrown; the default works for ~70%
 * of NATs (Google's public STUN), and live preview is a non-essential
 * feature so a missing/broken TURN config must not crash the player.
 */
function parseIceServers(raw: string | undefined): RTCIceServer[] {
  if (!raw || raw.length === 0) return DEFAULT_ICE_SERVERS;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      // eslint-disable-next-line no-console
      console.warn('[sc-player] VITE_WEBRTC_ICE_SERVERS is not an array — using default STUN');
      return DEFAULT_ICE_SERVERS;
    }
    const valid = parsed.filter((entry): entry is RTCIceServer => {
      if (!entry || typeof entry !== 'object') return false;
      const e = entry as { urls?: unknown };
      return typeof e.urls === 'string' || Array.isArray(e.urls);
    });
    if (valid.length === 0) {
      // eslint-disable-next-line no-console
      console.warn('[sc-player] VITE_WEBRTC_ICE_SERVERS had no valid entries — using default STUN');
      return DEFAULT_ICE_SERVERS;
    }
    return valid;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    // eslint-disable-next-line no-console
    console.warn('[sc-player] VITE_WEBRTC_ICE_SERVERS parse failed (' + message + ') — using default STUN');
    return DEFAULT_ICE_SERVERS;
  }
}

/**
 * DEV-ONLY API/WS base override for the server-side recorder.
 *
 * The recorder loads the player inside a Docker container; the build-time
 * `VITE_API_URL` (`http://localhost:4400`, reachable from the host) resolves to
 * the recorder container itself there, not the API — so the player's config
 * fetch fails. The recorder appends `?recorderApi=http://api:4400&recorderWs=…`
 * (the in-network hostnames) and the player honours them. Gated to DEV so this
 * cannot be abused in production, where the player already uses the public API
 * origin the recorder reaches directly.
 */
function recorderBaseOverride(param: 'recorderApi' | 'recorderWs'): string | null {
  if (!import.meta.env.DEV) return null;
  if (typeof window === 'undefined') return null;
  try {
    const value = new URLSearchParams(window.location.search).get(param);
    return value && /^(https?|wss?):\/\//.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** Diagnostics use a hostname; user destinations retain a configured nondefault port. */
function hostOf(url: string, includePort = false): string {
  try {
    const parsed = new URL(url);
    return includePort ? parsed.host : parsed.hostname;
  } catch {
    return '';
  }
}

/**
 * Dashboard host and any configured port an installer must open to add this screen.
 *
 * The pairing screen has to name a destination — "scan this in your Vewport
 * dashboard" tells someone standing at a TV nothing about WHERE to go. It is
 * configuration, never a literal: a self-hosted / staging / white-label deploy
 * points its player at its own API and must show its own hostname.
 *
 * `VITE_PORTAL_URL` is authoritative when set. Otherwise it is DERIVED from
 * the API origin by dropping a leading `api.` label — the deployment
 * convention across every Vewport environment (`api.<host>` serves the API,
 * `<host>` serves the dashboard). Returns '' when nothing can be derived, and
 * the pairing screen then simply omits the destination line rather than
 * printing a wrong one.
 */
function resolvePortalHost(
  explicit: string | undefined,
  apiUrl: string,
): string {
  if (explicit && explicit.length > 0) {
    const host = hostOf(explicit, true);
    if (host.length > 0) return host;
  }
  const apiHost = hostOf(apiUrl, true);
  if (apiHost.length === 0) return '';
  return apiHost.replace(/^api\./i, '');
}

/**
 * Full ORIGIN of the dashboard (`https://app.vewport.com`), for building the
 * claim deep link the pairing QR encodes. A hostname alone is not enough for a
 * link: scheme and port matter (dev runs the dashboard on `localhost:4401`
 * while the API sits on `:4400`), so `VITE_PORTAL_URL` — a full URL — is
 * authoritative when set. The derived fallback reuses the API's scheme with
 * the `api.`-stripped host (the `api.<host>` / `<host>` convention), preserving
 * a nondefault port. Separate dashboard/API ports require an explicit
 * `VITE_PORTAL_URL`. Returns '' when nothing can
 * be derived; the QR then falls back to encoding the bare code.
 */
function resolvePortalOrigin(
  explicit: string | undefined,
  apiUrl: string,
): string {
  if (explicit && explicit.length > 0) {
    try {
      return new URL(explicit).origin;
    } catch {
      // fall through to derivation
    }
  }
  try {
    const api = new URL(apiUrl);
    const host = api.host.replace(/^api\./i, '');
    if (host.length === 0) return '';
    return api.protocol + '//' + host;
  } catch {
    return '';
  }
}

const apiUrl =
  recorderBaseOverride('recorderApi') ??
  required('VITE_API_URL', import.meta.env.VITE_API_URL);

export const env = {
  apiUrl,
  wsUrl:
    recorderBaseOverride('recorderWs') ??
    required('VITE_WS_URL', import.meta.env.VITE_WS_URL),
  /** Bare hostname of the API this player talks to — shown in field diagnostics. */
  apiHost: hostOf(apiUrl),
  /** Dashboard host and any nondefault port, named on the pairing screen. */
  portalHost: resolvePortalHost(import.meta.env.VITE_PORTAL_URL, apiUrl),
  /** Full origin of the dashboard, for the pairing QR's claim deep link. */
  portalOrigin: resolvePortalOrigin(import.meta.env.VITE_PORTAL_URL, apiUrl),
  appVersion: import.meta.env.VITE_APP_VERSION ?? '0.0.0',
  isProd: import.meta.env.PROD,
  isDev: import.meta.env.DEV,
  /**
   * Gate for `debug`/`info` logging (see utils/logger.ts). On in dev;
   * off in prod so a 24/7 screen's console buffer stays bounded. Set
   * `VITE_PLAYER_DEBUG=1` to force it on for a remote field diagnosis
   * without shipping a debug build.
   */
  debugLogging:
    import.meta.env.DEV || import.meta.env.VITE_PLAYER_DEBUG === '1',
  iceServers: parseIceServers(import.meta.env.VITE_WEBRTC_ICE_SERVERS),
} as const;
