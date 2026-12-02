import type {
  ApiErrorResponse,
  ApiSuccessResponse,
  DeviceAuthBindRequest,
  DeviceAuthScreensResponse,
  DevicePairingStatus,
  PlayerConfig,
  PlayerEnrollRequest,
  Screen,
  ScreenDiagnosticReport,
  ScreenMetadata,
  ScreenStatus,
  SnapshotCommitResult,
  SnapshotUploadUrlBundle,
  SnapshotUploadUrlRequest,
  VerifyDisconnectPinResponse,
} from '@vewport/shared-types';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { env } from './env';
import { getEffectiveScreenSlug, getStoredToken } from './storage';

export interface PlayerPairResponse {
  screen: Screen;
  token: string;
  config: PlayerConfig;
}

export interface HeartbeatAck {
  accepted: true;
  serverTime: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  auth?: boolean;
  /**
   * Explicit Bearer for the device-auth sign-in endpoints (the short-lived
   * device-claim session). Mutually exclusive with `auth` — the stored screen
   * token and slug header are never attached alongside it.
   */
  bearer?: string;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true, bearer, signal } = options;
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (bearer) {
    headers.Authorization = 'Bearer ' + bearer;
  } else if (auth) {
    const token = getStoredToken();
    if (token) {
      headers.Authorization = 'Bearer ' + token;
    }
    // Bind the token to the screen it was CLAIMED for (not the address bar), so
    // the server's slug binding is enforced even on the generic player URL. The
    // server refuses a token whose screen slug doesn't match.
    const screenSlug = getEffectiveScreenSlug();
    if (screenSlug) {
      headers[SCREEN_SLUG_HEADER] = screenSlug;
    }
  }

  let response: Response;
  try {
    response = await fetch(env.apiUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    throw new ApiError(0, 'NETWORK_ERROR', err.message || 'Network request failed');
  }

  let parsed: unknown = null;
  const text = await response.text();
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    if (parsed && typeof parsed === 'object' && 'error' in parsed) {
      const errEnvelope = parsed as ApiErrorResponse;
      throw new ApiError(
        response.status,
        errEnvelope.error.code ?? 'UNKNOWN_ERROR',
        errEnvelope.error.message ?? response.statusText,
      );
    }
    throw new ApiError(response.status, 'UNKNOWN_ERROR', response.statusText);
  }

  if (parsed && typeof parsed === 'object' && 'data' in parsed) {
    return (parsed as ApiSuccessResponse<T>).data;
  }
  return parsed as T;
}

export async function pair(code: string): Promise<PlayerPairResponse> {
  return request<PlayerPairResponse>('/player/pair', {
    method: 'POST',
    body: { code },
    auth: false,
  });
}

/** Optional screen attributes a self-enrolling player may send (P3.3). */
export type EnrollOptions = Omit<PlayerEnrollRequest, 'enrollmentToken'>;

/**
 * No-code self-enroll (pairing-redesign P3.3). Exchange a one-time, org-scoped
 * enrollment token (from a `?enroll=<token>` deep link) for a freshly-provisioned
 * screen + its token bundle. UNAUTHENTICATED — the device has no token yet, and
 * the enrollment token IS the authorization (an OWNER/ADMIN minted it). The
 * returned bundle is structurally identical to a pairing claim
 * ({@link PlayerPairResponse} = `{ screen, token, config }`); the caller persists
 * the token and boots straight to playback. A consumed / expired / exhausted /
 * unknown token is rejected by the server with `410 Gone` ({@link ApiError}
 * `status === 410`).
 */
export async function enroll(
  enrollmentToken: string,
  opts: EnrollOptions = {},
): Promise<PlayerPairResponse> {
  return request<PlayerPairResponse>('/player/enroll', {
    method: 'POST',
    body: { enrollmentToken, ...opts },
    auth: false,
  });
}

/**
 * Issue 2 — device-initiated pairing (ADD-FIRST, THEN SCAN). Result of
 * `POST /v1/player/pairing-code`: a short code to display + an opaque deviceId
 * the player persists and polls with.
 */
export interface DevicePairingCode {
  code: string;
  deviceId: string;
  expiresAt: string;
}

/**
 * Discriminated union returned by `POST /v1/player/pairing-status`. Re-exported
 * from `@vewport/shared-types` ({@link DevicePairingStatus}) — the single source
 * of truth shared with the API controller — so the player can never drift from
 * the wire shape. Its three arms (P2.1 mutual-confirmation):
 *
 *  - `{ paired:false }` — nothing yet (no claim, no phrase).
 *  - `{ paired:false, verifying:true, phrase }` — mutual-confirmation phase 1 is
 *    done; the device renders `phrase` on the big screen while it waits for the
 *    operator to confirm. The phrase is a PEEK (returned on every poll until the
 *    operator confirms or it expires), so a poll that races the render still
 *    sees it. Only present when `PAIRING_REQUIRE_CONFIRMATION` is on; with the
 *    flag off (default) the device never sees this arm — the bind is immediate.
 *  - `{ paired:true } & PlayerPairBundle` — phase 2 done; the token bundle
 *    (`{ screen, token, config }`) is delivered exactly once (the claim is
 *    single-use). The device must persist the token immediately.
 *
 * `paired` (plus `verifying` on the unpaired branch) is the discriminant. The
 * `paired:true` arm's payload is structurally identical to {@link
 * PlayerPairResponse} ({@link PlayerPairBundle} = `{ screen, token, config }`).
 */
export type PairingStatus = DevicePairingStatus;

/**
 * Request a fresh device pairing code + deviceId for an unpaired player to
 * display. Unauthenticated (the device has no token yet).
 */
export async function requestPairingCode(): Promise<DevicePairingCode> {
  return request<DevicePairingCode>('/player/pairing-code', {
    method: 'POST',
    auth: false,
  });
}

/**
 * Poll the bind status for a deviceId. Returns `{ paired:false }` until the
 * operator binds a screen in the dashboard, then the token bundle once.
 */
export async function pollPairingStatus(
  deviceId: string,
  signal?: AbortSignal,
): Promise<PairingStatus> {
  return request<PairingStatus>('/player/pairing-status', {
    method: 'POST',
    body: { deviceId },
    auth: false,
    signal,
  });
}

// ---------------------------------------------------------------------------
// Device-auth choose-on-TV — the on-TV alternative to the phone-claim QR.
// There is no separate start/poll surface: the operator approves THIS
// device's pairing code at /activate and the pairing-status poll delivers
// the short-lived device-claim session ({@link DevicePairingStatus}'s
// chooseOnDevice arm). screens/bind ride that session; it is single-bind
// (the server revokes it at bind).
// ---------------------------------------------------------------------------

/** The approver's unpaired screens, for the on-TV picker. */
export async function listDeviceAuthScreens(
  sessionToken: string,
  signal?: AbortSignal,
): Promise<DeviceAuthScreensResponse> {
  return request<DeviceAuthScreensResponse>('/player/device-auth/screens', {
    method: 'GET',
    bearer: sessionToken,
    signal,
  });
}

/**
 * Complete the sign-in: claim an existing screen (`screenId`) or provision a
 * new one (`name` optional — server-named when absent). Returns the standard
 * pair bundle; the server revokes the session in the same call.
 */
export async function bindDeviceAuth(
  sessionToken: string,
  body: DeviceAuthBindRequest,
): Promise<PlayerPairResponse> {
  return request<PlayerPairResponse>('/player/device-auth/bind', {
    method: 'POST',
    body,
    bearer: sessionToken,
  });
}

export async function fetchConfig(signal?: AbortSignal): Promise<PlayerConfig> {
  return request<PlayerConfig>('/player/config', { method: 'GET', signal });
}

/**
 * Video-wall full fork Phase 4 — the TILE config fetch. A device paired as a
 * wall tile authenticates ONLY on the tile endpoints; its token is rejected
 * (401) by the screen `ScreenTokenGuard`, so a tile MUST route its config poll
 * here. Structurally identical to {@link fetchConfig} (same `{ data }` envelope,
 * same auth + screen-slug headers) — only the path differs
 * (`/player/tile/config`, behind the `TileTokenGuard`). The server crops the
 * returned config to the tile's own viewport; the renderer needs no change.
 */
export async function fetchTileConfig(signal?: AbortSignal): Promise<PlayerConfig> {
  return request<PlayerConfig>('/player/tile/config', { method: 'GET', signal });
}

/**
 * Result of a conditional config fetch ({@link fetchConfigConditional}).
 * `notModified` true ⇒ the server answered 304; the caller keeps its current
 * config (no body downloaded, no re-parse). Otherwise the fresh config + its
 * ETag (null when the server sent none — older deploys) are returned.
 */
export type ConditionalConfigResult =
  | { notModified: true }
  | { notModified: false; config: PlayerConfig; etag: string | null };

/**
 * Shared conditional-config GET body for the screen (`/player/config`) and tile
 * (`/player/tile/config`) endpoints. Both server routes share ONE ETag/304/
 * signing tail (`respondWithConfig`), so the client shares ONE fetch body and
 * only the `path` differs. Sends `If-None-Match` with the last-seen ETag so the
 * server can answer 304 when the content is unchanged, sparing the player the
 * ~MB config re-download. The 304 is only ever issued in token delivery mode
 * (stable URLs); in presign mode the server always returns a freshly-signed 200,
 * so this degrades to a normal fetch. Auth + screen-slug headers mirror
 * {@link request}.
 */
async function fetchConditionalConfigAt(
  path: string,
  etag: string | null,
  signal?: AbortSignal,
): Promise<ConditionalConfigResult> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = getStoredToken();
  if (token) {
    headers.Authorization = 'Bearer ' + token;
  }
  const screenSlug = getEffectiveScreenSlug();
  if (screenSlug) {
    headers[SCREEN_SLUG_HEADER] = screenSlug;
  }
  if (etag) {
    headers['If-None-Match'] = etag;
  }

  let response: Response;
  try {
    response = await fetch(env.apiUrl + path, {
      method: 'GET',
      headers,
      signal,
    });
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    throw new ApiError(0, 'NETWORK_ERROR', err.message || 'Network request failed');
  }

  if (response.status === 304) {
    return { notModified: true };
  }

  let parsed: unknown = null;
  const text = await response.text();
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    if (parsed && typeof parsed === 'object' && 'error' in parsed) {
      const errEnvelope = parsed as ApiErrorResponse;
      throw new ApiError(
        response.status,
        errEnvelope.error.code ?? 'UNKNOWN_ERROR',
        errEnvelope.error.message ?? response.statusText,
      );
    }
    throw new ApiError(response.status, 'UNKNOWN_ERROR', response.statusText);
  }

  const config =
    parsed && typeof parsed === 'object' && 'data' in parsed
      ? (parsed as ApiSuccessResponse<PlayerConfig>).data
      : (parsed as PlayerConfig);
  return { notModified: false, config, etag: response.headers.get('ETag') };
}

/**
 * Conditional `GET /player/config` (Session 6.8 — player efficiency). See
 * {@link fetchConditionalConfigAt} for the shared body.
 */
export async function fetchConfigConditional(
  etag: string | null,
  signal?: AbortSignal,
): Promise<ConditionalConfigResult> {
  return fetchConditionalConfigAt('/player/config', etag, signal);
}

/**
 * Video-wall full fork Phase 4 — the TILE variant of {@link
 * fetchConfigConditional}. A tile's token authenticates ONLY on the tile
 * endpoints, so its periodic / nudged config reload must poll
 * `/player/tile/config` (behind the `TileTokenGuard`) instead of
 * `/player/config` — otherwise the screen `ScreenTokenGuard` 401s the tile. The
 * ETag/304/`If-None-Match` behaviour is identical (both server routes share the
 * same `respondWithConfig` tail).
 */
export async function fetchTileConfigConditional(
  etag: string | null,
  signal?: AbortSignal,
): Promise<ConditionalConfigResult> {
  return fetchConditionalConfigAt('/player/tile/config', etag, signal);
}

export async function postHeartbeat(
  payload: { status?: ScreenStatus; deviceInfo?: ScreenMetadata } = {},
  signal?: AbortSignal,
): Promise<HeartbeatAck> {
  return request<HeartbeatAck>('/player/heartbeat', {
    method: 'POST',
    body: payload,
    signal,
  });
}

/**
 * Verify the operator-entered disconnect PIN before the on-device disconnect
 * button unpairs this screen (pairing-redesign P2.4). Authenticated by THIS
 * screen's device token via the shared {@link request} helper (which attaches
 * the Authorization + screen-slug headers).
 *
 * ⚠️ This is the ONE network call the disconnect flow ever makes, and it is made
 * ONLY on the disconnect action when the org has a PIN set
 * (`config.disconnectPinRequired`). It deliberately does NOT touch the socket /
 * reconnect path. The plaintext PIN travels over TLS to this endpoint only and
 * is NEVER persisted device-side.
 *
 * Outcomes (server contract):
 *  - 200 `{ ok:true }` → proceed with the local unpair. Also returned for an org
 *    with NO PIN set (no-op), so a stale config flag can never strand a screen.
 *  - 403 → incorrect PIN (the player never receives `ok:false`); surfaced as an
 *    {@link ApiError} with `status === 403` so the caller can show "wrong PIN"
 *    and stay paired for a retry.
 *  - 429 → too many attempts for this screen (per-screen Redis cap + HTTP
 *    throttle); {@link ApiError} `status === 429`.
 *  - 401 → invalid/missing screen token; {@link ApiError} `status === 401`.
 */
export async function verifyDisconnectPin(
  pin: string,
  signal?: AbortSignal,
): Promise<VerifyDisconnectPinResponse> {
  return request<VerifyDisconnectPinResponse>('/player/verify-disconnect-pin', {
    method: 'POST',
    body: { pin },
    signal,
  });
}

interface DiagnosticAck {
  accepted: true;
}

/**
 * Report a structured player crash/recovery diagnostic to
 * `POST /v1/screens/:id/diagnostics`. Authenticated by the screen token via
 * the shared `request` helper. The caller (`DiagnosticsReporter`) is
 * responsible for swallowing failures — a failed report must never reach
 * the render path.
 */
export type { SnapshotCommitResult, SnapshotUploadUrlBundle } from '@vewport/shared-types';

export type SnapshotState = 'available' | 'unavailable_iframe' | 'unavailable_cors';

/**
 * Phase B — request a short-lived signed PUT URL for the screen's snapshot
 * slot. The server pins content-type + size into the signature so the
 * bucket rejects mismatched uploads on its own.
 */
export async function requestSnapshotUploadUrl(
  screenId: string,
  byteSize: number,
  signal?: AbortSignal,
): Promise<SnapshotUploadUrlBundle> {
  return request<SnapshotUploadUrlBundle>(
    '/player/screens/' + screenId + '/snapshot/upload-url',
    { method: 'POST', body: { byteSize } satisfies SnapshotUploadUrlRequest, signal },
  );
}

/**
 * Phase B — confirm a snapshot upload landed and persist the metadata.
 * The server dedups on `contentHash` so a no-op tick is cheap.
 */
export async function commitSnapshot(
  screenId: string,
  body: { contentHash: string; byteSize: number; state: SnapshotState },
  signal?: AbortSignal,
): Promise<SnapshotCommitResult> {
  return request<SnapshotCommitResult>(
    '/player/screens/' + screenId + '/snapshot/commit',
    { method: 'POST', body, signal },
  );
}

export async function postDiagnostic(
  screenId: string,
  report: ScreenDiagnosticReport,
  signal?: AbortSignal,
): Promise<DiagnosticAck> {
  return request<DiagnosticAck>('/screens/' + screenId + '/diagnostics', {
    method: 'POST',
    body: report,
    signal,
  });
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * ON-SCREEN rendering of a failure — plain language, never a technical string.
 *
 * {@link describeError} returns `err.message` verbatim, which is right for the
 * logger and the diagnostics endpoint and WRONG for a panel in a shop window:
 * a `NETWORK_ERROR` carries whatever `fetch` threw, and in Chromium that is
 * literally "Failed to fetch" — a customer-visible failure, not a cosmetic
 * one. Every call site that PAINTS an error must use this; every call site
 * that LOGS one keeps using `describeError`.
 *
 * Server-authored 4xx messages ARE operator-facing (they are written for the
 * dashboard: "Invalid or expired pairing code") and pass through unchanged —
 * rewriting them would destroy the only actionable text the device has. Only
 * transport-level and server-fault failures are translated.
 */
export function describeErrorForOperator(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'NETWORK_ERROR' || error.status === 0) {
      return "Can't reach Vewport — check this screen's internet connection.";
    }
    if (error.status >= 500) {
      return 'Vewport is temporarily unavailable. This screen will keep trying.';
    }
    // The paired-display quota refusal carries a STRUCTURED PlanLimitError
    // payload whose `message` is just the generic exception name — map the
    // stable code to something the person at the screen can act on.
    if (error.code === 'PLAN_LIMIT_EXCEEDED') {
      return "This workspace's plan is at its screen limit. Unpair a screen or upgrade the plan in the dashboard, then try again.";
    }
    if (error.message.length > 0) {
      return error.message;
    }
    return 'Something went wrong. This screen will keep trying.';
  }
  // A non-ApiError escaped the client (a TypeError, an aborted promise, a
  // thrown non-Error). Never paint it — the raw text is meaningless to the
  // person looking at the screen and is already going to the logger.
  return 'Something went wrong. This screen will keep trying.';
}
