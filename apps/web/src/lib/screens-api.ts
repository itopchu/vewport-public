import type {
  BatchConfirmBindingItem,
  BatchConfirmBindingResult,
  BulkResult,
  ConfirmBindingResponse,
  DeviceAuthApproveResponse,
  PaginatedResult,
  PairDeviceResponse,
  PairingChallenge,
  PreviewRecording,
  Screen,
  ScreenBulkAction,
  ScreenCapabilities,
  ScreenCommand,
  ScreenDeviceKind,
  ScreenDiagnostic,
  ScreenMetadata,
  ScreenNowPlaying,
  ScreenOrientation,
  ScreenStatsResult,
  ScreenStatus,
} from '@vewport/shared-types';
import {
  apiDelete,
  apiGet,
  apiGetPaginated,
  apiPatch,
  apiPost,
  apiPostVoid,
  apiPut,
} from './api-client';

export interface CreateScreenPayload {
  name: string;
  orientation?: ScreenOrientation;
  resolutionW?: number;
  resolutionH?: number;
  currentGroupId?: string;
  metadata?: ScreenMetadata;
  /**
   * The site (location) this screen belongs to. Omit to let the server assign
   * the org's default site; pass a site id to place it under a specific
   * location. Validated server-side to belong to the active org.
   */
  siteId?: string;
}

export interface UpdateScreenPayload {
  name?: string;
  slug?: string;
  orientation?: ScreenOrientation;
  resolutionW?: number;
  resolutionH?: number;
  metadata?: ScreenMetadata;
  /** Operator on/off switch. false = intentionally inactive. */
  enabled?: boolean;
  /**
   * Force fullscreen (auto) — the paired player enters fullscreen on the next
   * user gesture and re-enters whenever fullscreen is lost.
   */
  forceFullscreen?: boolean;
  /**
   * Per-screen pairing lock (ADR 175). Tri-state: `true` = locked
   * (pairing/re-pairing blocked for this screen), `false` = open (pairing
   * allowed regardless of the workspace default), `null` = inherit the
   * workspace default. OWNER-only server-side (field-level gate). Omit to
   * leave unchanged.
   */
  pairingLocked?: boolean | null;
  /**
   * Per-screen disconnect PIN override (4..8 digits, ADR 175). A string SETS
   * the PIN (the server stores only its hash — it is never returned; the
   * screen response carries only the `disconnectPinSet` presence flag),
   * `null` CLEARS it (falling back to the workspace-default PIN). OWNER-only
   * server-side (field-level gate). Omit to leave unchanged.
   */
  disconnectPin?: string | null;
  /** Interactive-kiosk layer — screen role (display | kiosk). */
  deviceKind?: ScreenDeviceKind;
  /** Interactive-kiosk layer — declared hardware capabilities. */
  capabilities?: ScreenCapabilities;
  /**
   * Move the screen to a different site (location). Must name a site in the
   * screen's org; validated server-side.
   */
  siteId?: string;
}

export interface CreateScreenResult {
  screen: Screen;
  /**
   * The one-shot pairing challenge, or `null` when the workspace pairing
   * lock suppressed the mint server-side (ADR 175) — the screen exists, but
   * no code was issued; an OWNER unlocks pairing and generates one later.
   */
  pairing: PairingChallenge | null;
}

export interface SendCommandResult {
  accepted: true;
}

/** Server-side filters + paging for the screens list endpoint. Mirrors the
 *  API's `ListScreensQueryDto`; every field is optional. `pageSize` is capped
 *  at 100 by the server. */
export interface ListScreensParams {
  page?: number;
  pageSize?: number;
  status?: ScreenStatus;
  groupId?: string;
  /** Restrict to screens with no group assigned. Ignored when `groupId` is set. */
  ungrouped?: boolean;
  /** Restrict to screens currently bound to this playlist. */
  playlistId?: string;
  search?: string;
}

/** Largest page the API accepts (`PaginationDto` `@Max(100)`). */
export const SCREENS_PAGE_SIZE = 100;

/**
 * Fetch ONE page of screens for the active org WITH its pagination `meta`
 * (`total` / `totalPages`). This is the primitive the screens list view pages
 * through lazily; filters (`status` / `groupId` / `search`) are applied
 * server-side so the result is correct across the whole fleet, not just the
 * rows already loaded.
 */
export function listScreensPage(
  params: ListScreensParams = {},
): Promise<PaginatedResult<Screen>> {
  return apiGetPaginated<Screen>('/screens', {
    query: {
      page: params.page,
      pageSize: params.pageSize,
      status: params.status,
      groupId: params.groupId,
      ungrouped: params.ungrouped,
      playlistId: params.playlistId,
      search: params.search,
    },
  });
}

/**
 * Fetch EVERY screen for the active org by walking the paginated endpoint
 * (page 1, then the remaining pages in parallel). For consumers that genuinely
 * need the full set — screen pickers (schedules, playlists), analytics — NOT
 * the main list view, which pages lazily via {@link listScreensPage}.
 *
 * Prefer {@link getScreenStats} when you only need COUNTS — it is a single
 * grouped query and never transfers rows.
 */
export async function listAllScreens(): Promise<Screen[]> {
  const first = await listScreensPage({ page: 1, pageSize: SCREENS_PAGE_SIZE });
  const totalPages = Math.max(1, first.meta.totalPages);
  if (totalPages <= 1) {
    return first.data;
  }
  const rest = await Promise.all(
    Array.from({ length: totalPages - 1 }, (_unused, i) =>
      listScreensPage({ page: i + 2, pageSize: SCREENS_PAGE_SIZE }),
    ),
  );
  return [first.data, ...rest.map((r) => r.data)].flat();
}

/**
 * Back-compat full-list fetch. Historically `listScreens()` returned every
 * screen in one call; the endpoint is now paginated, so this walks all pages.
 * Existing callers that need the complete list (pickers, analytics) keep
 * working unchanged. Count-only callers should switch to {@link getScreenStats}.
 */
export function listScreens(): Promise<Screen[]> {
  return listAllScreens();
}

/**
 * Fleet-wide screen status tally for the active org, computed server-side with
 * a grouped COUNT(*) — accurate at any fleet size without loading rows.
 */
export function getScreenStats(): Promise<ScreenStatsResult> {
  return apiGet<ScreenStatsResult>('/screens/stats');
}

export function createScreen(dto: CreateScreenPayload): Promise<CreateScreenResult> {
  return apiPost<CreateScreenResult>('/screens', dto);
}

export function getScreen(id: string): Promise<Screen> {
  return apiGet<Screen>(`/screens/${id}`);
}

export function updateScreen(id: string, patch: UpdateScreenPayload): Promise<Screen> {
  return apiPatch<Screen>(`/screens/${id}`, patch);
}

export function deleteScreen(id: string): Promise<void> {
  return apiDelete(`/screens/${id}`);
}

export interface BulkScreensPayload {
  ids: string[];
  action: ScreenBulkAction;
  /** Required only when action is `assign-playlist`; null clears it. */
  playlistId?: string | null;
}

/**
 * Apply a bulk action to a batch of screens. Returns a per-id
 * success/failure breakdown — some ids may fail (cross-tenant, RBAC,
 * already deleted) while the rest still succeed.
 */
export function bulkScreens(payload: BulkScreensPayload): Promise<BulkResult> {
  return apiPost<BulkResult>('/screens/bulk', payload);
}

export function regeneratePairingCode(id: string): Promise<PairingChallenge> {
  return apiPost<PairingChallenge>(`/screens/${id}/pairing-code`, {});
}

/**
 * Device-auth sign-in (TV device-code flow) — approve the short user code a
 * TV is displaying. On success the TV collects a short-lived device-claim
 * session on its next poll and the operator picks the screen ON the TV; this
 * dashboard call is the only place the org + user get pinned. 400 invalid /
 * expired code; 403 workspace pairing lock; 429 attempt budget.
 */
export function approveDeviceAuth(
  userCode: string,
): Promise<DeviceAuthApproveResponse> {
  return apiPost<DeviceAuthApproveResponse>('/screens/device-auth/approve', {
    userCode,
  });
}

/**
 * Issue 2 — ADD-FIRST, THEN SCAN. Bind an unpaired device (which is showing a
 * short code + QR) to this screen using the code the operator scanned or
 * typed. Inverts the legacy flow where the dashboard showed the code and the
 * keyboard-less device typed it.
 *
 * Returns the discriminated {@link PairDeviceResponse} (the API's
 * `PAIRING_REQUIRE_CONFIRMATION` flag is the discriminant, surfaced as `bound`):
 *  - `{ bound: true }` (default, flag OFF) — the device is already bound; the
 *    device, polling `POST /v1/player/pairing-status`, receives its token +
 *    config and starts playing. No further step.
 *  - `{ bound: false, verification: { deviceId, phrase } }` (flag ON) — the code
 *    was consumed and a human-readable phrase issued, but NO token minted yet.
 *    The dashboard shows the phrase, the operator confirms it matches the
 *    physical screen, then calls {@link confirmPairing} with the `deviceId`.
 */
export function bindDevice(screenId: string, code: string): Promise<PairDeviceResponse> {
  return apiPost<PairDeviceResponse>(`/screens/${screenId}/pair-device`, { code });
}

/**
 * Mutual-confirmation pairing — PHASE 2. Used only after {@link bindDevice}
 * returned `{ bound: false, verification }` (i.e. the API's
 * `PAIRING_REQUIRE_CONFIRMATION` is on). The operator has confirmed the
 * on-screen phrase matches; sending the `deviceId` here mints the screen token,
 * stamps the owner, and stashes the bundle for the polling device to collect.
 * Resolves once the binding is finalized server-side.
 */
export function confirmPairing(
  screenId: string,
  deviceId: string,
): Promise<ConfirmBindingResponse> {
  return apiPost<ConfirmBindingResponse>(`/screens/${screenId}/confirm-binding`, {
    deviceId,
  });
}

/**
 * BATCH mutual-confirmation finalize. Confirms several pending deferred
 * bindings — e.g. every tile of a video wall — in ONE request, fanning out
 * server-side over the same single-item {@link confirmPairing} logic.
 *
 * Each `{ screenId, deviceId }` runs in isolation: a failing item (bad/expired
 * phrase, already paired, not found, forbidden) is captured as that entry's
 * `error` and never aborts the others. The HTTP status is always 200 — read
 * each result's `bound`/`error`. Results come back in request order, one per
 * requested item.
 *
 * The caller MUST pre-validate `1 <= confirmations.length <=
 * MAX_BATCH_CONFIRM_BINDINGS` (the server rejects an empty / over-cap body with
 * 400 before the handler runs).
 */
export function confirmBindings(
  confirmations: ReadonlyArray<BatchConfirmBindingItem>,
): Promise<BatchConfirmBindingResult> {
  return apiPost<BatchConfirmBindingResult>('/screens/confirm-bindings', {
    confirmations,
  });
}

/**
 * Revoke the device token bound to this screen and forcibly drop the live
 * player socket. The screen is left in `pairing` status with no code issued
 * — the caller decides separately whether to mint a fresh pairing code via
 * {@link regeneratePairingCode}. Idempotent on an already-unlocked screen.
 */
export interface UnlockScreenResult {
  id: string;
  locked: boolean;
}

export function unlockScreen(id: string): Promise<UnlockScreenResult> {
  return apiPost<UnlockScreenResult>(`/screens/${id}/unlock`, {});
}

export function sendCommand(id: string, command: ScreenCommand): Promise<SendCommandResult> {
  return apiPost<SendCommandResult>(`/screens/${id}/command`, { command });
}

export function assignGroup(id: string, groupId: string | null): Promise<Screen> {
  return apiPost<Screen>(`/screens/${id}/group`, { groupId });
}

/**
 * Fetch a lightweight playback-position snapshot for the dashboard "Now
 * Playing" card. Describes what the screen is resolved to play right now
 * (source, active playlist, page count, best-effort current page, and any
 * schedule / emergency-override that is winning). Polled on a short
 * interval by the screen-detail Overview tab; org-scoped + ownership-gated
 * server-side.
 */
export function getNowPlaying(id: string): Promise<ScreenNowPlaying> {
  return apiGet<ScreenNowPlaying>(`/screens/${id}/now-playing`);
}

/**
 * Set or clear the emergency-takeover URL. When non-null this OVERRIDES all
 * normal content (playlist / design / livestream / layout) and the screen
 * shows the URL full-screen — for emergency broadcasts, alarms, evacuation
 * messages. Highest priority in the player resolver. Pass `null` to end the
 * takeover and fall back to normal content. Audit-logged server-side.
 */
export function setEmergencyOverride(id: string, url: string | null): Promise<Screen> {
  return apiPut<Screen>(`/screens/${id}/emergency-override`, { url });
}

/**
 * Fetch the most recent crash diagnostics for a screen (newest first).
 * Backs the "Recent issues" panel on the screen-detail page. The API
 * returns the latest ~20 rows, org-scoped.
 */
export function getScreenDiagnostics(id: string): Promise<ScreenDiagnostic[]> {
  return apiGet<ScreenDiagnostic[]>(`/screens/${id}/diagnostics`);
}

/**
 * Screen-capture (SA-16 / ST-11) — trigger a server-side recording of what
 * this deployed screen is currently showing. A headless worker renders the
 * screen's resolved player content for `durationSeconds`, records it, and
 * lands a playable file in the recordings library (reusing the existing
 * thumbnail / HLS / retention pipeline). Returns the pending recording row
 * (`source === 'screen_capture'`, `screenId` set, `status === 'pending'`);
 * poll `getRecording(id)` for completion.
 *
 * `POST /v1/screens/:id/recordings` answers 202 with the envelope
 * `{ success: true, data: PreviewRecording }`, which `apiPost` unwraps to
 * the row. The server caps `durationSeconds` to plan limits and refuses
 * with 403 when the org is over its storage quota.
 */
export function recordScreen(
  id: string,
  durationSeconds: number,
): Promise<PreviewRecording> {
  return apiPost<PreviewRecording>(`/screens/${id}/recordings`, {
    durationSeconds,
  });
}

// Re-export for consumers that want the command type without a second import.
export type { ScreenCommand };

// Helper alias kept for modules that expect a void-returning send for fire-and-forget flows.
export function sendCommandVoid(id: string, command: ScreenCommand): Promise<void> {
  return apiPostVoid(`/screens/${id}/command`, { command });
}
