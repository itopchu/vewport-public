import {
  OrgPlan,
  type AdminScreenCurrentContent,
  type ApiErrorResponse,
  type AudioTrack,
  type ApiResponse,
  type CompositionStatus,
  type DesignData,
  type DesignStatus,
  type MediaAsset,
  type MediaAssetStatus,
  type MediaType,
  type ModerationStateResponse,
  type OptimizedImageVariants,
  type Placement,
  type PlatformAuditAction,
  type PlatformAuditLogPage,
  type PlayEvent,
  type PlaylistItemAdvance,
  type PreviewRecordingSource,
  type PreviewRecordingStatus,
  type PreviewRecordingTranscodeStatus,
  type ResolvedComposition,
  type ScreenOrientation,
  type ScreenStatus,
  type TransitionConfig,
  type Zone,
  type DirectElement,
  type Playlist,
  type CreateVideoWallTileRequest,
  type UpdateVideoWallRequest,
  type UpdateVideoWallTileRequest,
  type VideoWallTile,
} from '@vewport/shared-types';
import { ApiError } from './api-client';
import { adminRefresh } from './admin-auth-api';
import { useAdminAuthStore } from '@/stores/adminAuthStore';

// ============================================================
// Admin DATA request helper
// ============================================================
//
// The admin DATA endpoints (`/admin/orgs`, `/admin/media`, …) are now gated
// by the ADMIN Bearer token, not the tenant token. This helper mirrors
// `api-client.ts`'s fetch/error-handling + 401-refresh-retry, but reads the
// access token from `adminAuthStore` and never sends `X-Org-Id` (the admin
// console is platform-wide, not org-scoped). It is kept separate from the
// tenant client so the two identities can never cross-contaminate.

type AdminQuery = Record<string, string | number | boolean | undefined | null>;

/**
 * SAME-ORIGIN admin-API gateway base. The admin console NEVER calls the public
 * api host; it calls `admin.vewport.com/admin/gw/<path>`, which the server-side
 * gateway (apps/web/src/app/(admin)/admin/gw/[...path]/route.ts) forwards to the
 * INTERNAL api with the proxy secret. So `/v1/admin/*` does not exist on
 * api.vewport.com. A relative URL (resolved against the page origin) keeps the
 * call same-origin on whatever host the console runs on.
 */
const ADMIN_GATEWAY_BASE = '/admin/gw';

function buildAdminUrl(path: string, query?: AdminQuery): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const params = new URLSearchParams();
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return `${ADMIN_GATEWAY_BASE}${normalized}${qs ? `?${qs}` : ''}`;
}

let adminRefreshInFlight: Promise<string | null> | null = null;

async function performAdminRefresh(): Promise<string | null> {
  const { refreshToken } = useAdminAuthStore.getState();
  if (!refreshToken) return null;
  try {
    const session = await adminRefresh(refreshToken);
    useAdminAuthStore.getState().setSession(session);
    return session.accessToken;
  } catch {
    useAdminAuthStore.getState().clear();
    return null;
  }
}

function refreshAdminToken(): Promise<string | null> {
  if (!adminRefreshInFlight) {
    adminRefreshInFlight = performAdminRefresh().finally(() => {
      adminRefreshInFlight = null;
    });
  }
  return adminRefreshInFlight;
}

async function parseAdminDataResponse<T>(response: Response): Promise<T> {
  // Bodyless success (e.g. the tile DELETE answers `204 No Content`) — there
  // is no envelope to parse; the caller types the result as `void`.
  if (response.status === 204) {
    return undefined as T;
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(
      response.status,
      'NON_JSON_RESPONSE',
      `Expected JSON, got ${contentType || 'unknown'}`,
      null,
    );
  }
  const payload = (await response.json()) as ApiResponse<T>;
  if (payload.success) {
    return payload.data;
  }
  const errorPayload = (payload as ApiErrorResponse).error;
  throw new ApiError(
    response.status,
    errorPayload.code,
    errorPayload.message,
    errorPayload.details,
  );
}

async function adminDataRequest<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  query?: AdminQuery,
): Promise<T> {
  const url = buildAdminUrl(path, query);
  const buildHeaders = (token: string | null): Record<string, string> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  };
  const init: RequestInit = {
    method,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'omit',
  };

  const token = useAdminAuthStore.getState().accessToken;
  let response = await fetch(url, { ...init, headers: buildHeaders(token) });

  if (response.status === 401) {
    const refreshed = await refreshAdminToken();
    if (refreshed) {
      response = await fetch(url, { ...init, headers: buildHeaders(refreshed) });
    } else if (
      typeof window !== 'undefined' &&
      !window.location.pathname.startsWith('/admin/login')
    ) {
      // Session is unrecoverable — bounce to the admin login.
      window.location.href = '/admin/login';
    }
  }

  return parseAdminDataResponse<T>(response);
}

function apiGet<T>(path: string, options?: { query?: AdminQuery }): Promise<T> {
  return adminDataRequest<T>('GET', path, undefined, options?.query);
}

function apiPost<T>(path: string, body: unknown): Promise<T> {
  return adminDataRequest<T>('POST', path, body);
}

function apiPut<T>(path: string, body: unknown): Promise<T> {
  return adminDataRequest<T>('PUT', path, body);
}

function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return adminDataRequest<T>('PATCH', path, body);
}

/**
 * DELETE helper. The admin playlist item-removal endpoint returns the
 * REFRESHED playlist detail (so the client re-renders the shortened list), so
 * a body is parsed exactly like the other verbs — no `204 No Content`.
 */
function apiDelete<T>(path: string): Promise<T> {
  return adminDataRequest<T>('DELETE', path);
}

/** Mirrors the API's OrganizationLimits (storage is in MB). */
export interface PlanLimits {
  maxScreens: number;
  maxStorage: number;
  maxDesigns: number;
  maxPreviewRecordings: number;
}

export type PlanLimitsMap = Record<OrgPlan, PlanLimits>;

export function getPlanLimits(): Promise<PlanLimitsMap> {
  return apiGet<PlanLimitsMap>('/admin/plan-limits');
}

export function updatePlanLimits(
  plan: OrgPlan,
  patch: Partial<PlanLimits>,
): Promise<PlanLimitsMap> {
  return apiPut<PlanLimitsMap>(`/admin/plan-limits/${plan}`, patch);
}

export function getRetentionDays(): Promise<{ days: number }> {
  return apiGet<{ days: number }>('/admin/retention-days');
}

export function updateRetentionDays(days: number): Promise<{ days: number }> {
  return apiPut<{ days: number }>('/admin/retention-days', { days });
}

// ============================================================
// Phase 5 — cross-org content listings (read-only)
// ============================================================

export interface AdminOrgSummary {
  id: string;
  name: string;
  slug: string;
  /** The org's billing plan id (free / starter / pro / custom). */
  plan: string;
  createdAt: string;
  /** Platform-moderation suspension stamp, or null when active. */
  suspendedAt: string | null;
  /** The recorded suspension reason, or null. */
  suspendedReason: string | null;
  /** Stripe customer id (or null) — deep-links the row to the Stripe Dashboard. */
  stripeCustomerId: string | null;
  /**
   * RESOLVED FREE-period expiry (ISO-8601): the stored `free_expires_at`
   * when set, otherwise the lazy default (createdAt + FREE_PERIOD_MONTHS).
   * Null on paid plans.
   */
  freeExpiresAt: string | null;
  /** Where `freeExpiresAt` came from: explicit column or the lazy default. */
  freeExpiresAtSource: 'stored' | 'derived' | null;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
}

/**
 * Cross-org user row for the platform governance (Users) tab — the picker
 * summary plus the global-ban state, so the staff console can render a
 * "disabled" badge and the Disable/Enable toggle.
 */
export interface AdminUserAccountRow extends AdminUserSummary {
  /** Global-ban stamp, or null when active. */
  disabledAt: string | null;
  /** The recorded ban reason, or null. */
  disabledReason: string | null;
  /** Account creation instant (ISO-8601). */
  createdAt: string;
}

export interface AdminContentPage<TRow> {
  data: TRow[];
  nextCursor: string | null;
  hasMore: boolean;
  pageSize: number;
}

interface AdminRowCommon {
  id: string;
  organizationId: string;
  organizationName: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminMediaRow extends AdminRowCommon {
  fileName: string;
  mediaType: MediaType;
  fileSize: number;
  status: MediaAssetStatus;
  thumbnailUrl: string | null;
  /**
   * The asset's optimizer manifest with every variant key resolved to a
   * fresh signed URL (low-res preview program), or null when the asset has
   * no variants. Mirrors the API's `AdminMediaRow` — lets the platform grid
   * render a right-sized rung instead of the signed thumbnail alone.
   */
  optimizedVariants: OptimizedImageVariants | null;
  owner: AdminUserSummary | null;
  /** Platform-moderation takedown stamp, or null when live. */
  disabledAt: string | null;
  /** The recorded takedown reason, or null. */
  disabledReason: string | null;
}

export interface AdminDesignRow extends AdminRowCommon {
  name: string;
  status: DesignStatus;
  width: number;
  height: number;
  thumbnailUrl: string | null;
  owner: AdminUserSummary | null;
  /** Platform-moderation takedown stamp, or null when live. */
  disabledAt: string | null;
  /** The recorded takedown reason, or null. */
  disabledReason: string | null;
}

export interface AdminVideoWallRow extends AdminRowCommon {
  name: string;
  zoneCount: number;
  elementCount: number;
  /** Wall-native tiles belonging to this wall (grouped COUNT, never N+1). */
  tileCount: number;
  owner: AdminUserSummary | null;
}

export interface AdminPlaylistRow extends AdminRowCommon {
  name: string;
  itemCount: number;
  totalDurationSeconds: number;
  owner: AdminUserSummary | null;
}

export interface AdminScreenRow extends AdminRowCommon {
  name: string;
  slug: string;
  status: ScreenStatus;
  paired: boolean;
  enabled: boolean;
  resolutionW: number;
  resolutionH: number;
  /**
   * The Playlist that backs this screen's normal content. Since Phase 7 of
   * the composition redesign all normal content resolves through a Playlist
   * (the legacy direct design / livestream slots were dropped); a single
   * design / livestream is an auto-wrapped one-item playlist.
   */
  currentPlaylistId: string | null;
  currentPlaylistName: string | null;
  /** Emergency-takeover URL that overrides all normal content, or null. */
  emergencyOverrideUrl: string | null;
  lastSeenAt: string | null;
  owner: AdminUserSummary | null;
  /** Platform-moderation blackout stamp, or null when live. */
  moderationDisabledAt: string | null;
  /** The recorded moderation reason, or null. */
  moderationDisabledReason: string | null;
}

/**
 * Cross-org Composition list row (SUPER_ADMIN). Mirrors {@link AdminDesignRow}:
 * org name + creator pre-joined; `placementCount` is the jsonb array length so
 * the grid never loads the layout blob.
 */
export interface AdminCompositionRow extends AdminRowCommon {
  name: string;
  status: CompositionStatus;
  /** Number of placements (length of the `placements` jsonb array). */
  placementCount: number;
  /** Nullable: `created_by_id` may be NULL for pre-Phase-4 compositions. */
  owner: AdminUserSummary | null;
}

/**
 * Cross-org preview-recording list row (SUPER_ADMIN). The `preview_recordings`
 * table has no per-client owner column — `designerUserId` has no FK to `users`,
 * so `owner` is carried as the raw `designerUserId` (shown verbatim).
 */
export interface AdminRecordingRow {
  id: string;
  organizationId: string;
  organizationName: string;
  /** Recording title (the entity's `name` column). */
  name: string;
  /** `designer_preview` | `screen_capture`. */
  sourceType: PreviewRecordingSource;
  status: PreviewRecordingStatus;
  /** Wall-clock recording length in seconds, or null when not finalized. */
  durationSeconds: number | null;
  /** Authoritative blob size in bytes, or null when not finalized. */
  fileSize: number | null;
  /** Opaque capturer id (no FK to users) — shown verbatim. */
  designerUserId: string;
  createdAt: string;
}

export interface AdminListParams {
  orgId?: string;
  userId?: string;
  q?: string;
  cursor?: string;
  pageSize?: number;
  /** ISO-8601 lower bound (inclusive) on `createdAt`. */
  dateFrom?: string;
  /** ISO-8601 upper bound (exclusive) on `createdAt`. */
  dateTo?: string;
}

interface AdminPickerParams {
  q?: string;
  orgId?: string;
}

function listParamsToQuery(params: AdminListParams): Record<string, string | number> {
  const q: Record<string, string | number> = {};
  if (params.orgId !== undefined) q.orgId = params.orgId;
  if (params.userId !== undefined) q.userId = params.userId;
  if (params.q !== undefined && params.q.length > 0) q.q = params.q;
  if (params.cursor !== undefined) q.cursor = params.cursor;
  if (params.pageSize !== undefined) q.pageSize = params.pageSize;
  if (params.dateFrom !== undefined && params.dateFrom.length > 0) {
    q.dateFrom = params.dateFrom;
  }
  if (params.dateTo !== undefined && params.dateTo.length > 0) {
    q.dateTo = params.dateTo;
  }
  return q;
}

export function getAdminOrgs(params: AdminPickerParams = {}): Promise<AdminOrgSummary[]> {
  const q: Record<string, string> = {};
  if (params.q !== undefined && params.q.length > 0) q.q = params.q;
  return apiGet<AdminOrgSummary[]>('/admin/orgs', { query: q });
}

export function getAdminUsersForPicker(
  params: AdminPickerParams = {},
): Promise<AdminUserSummary[]> {
  const q: Record<string, string> = {};
  if (params.q !== undefined && params.q.length > 0) q.q = params.q;
  if (params.orgId !== undefined) q.orgId = params.orgId;
  return apiGet<AdminUserSummary[]>('/admin/users-picker', { query: q });
}

/**
 * Cross-org user roster with global-ban state, for the platform governance
 * Users tab. Keyset-paginated newest-first ({@link AdminContentPage}) so an
 * admin can browse the whole roster past the old 200 cap; optional
 * case-insensitive email/name search composes with the cursor.
 */
export function getAdminUsers(
  params: { q?: string; cursor?: string; pageSize?: number } = {},
): Promise<AdminContentPage<AdminUserAccountRow>> {
  const q: Record<string, string | number> = {};
  if (params.q !== undefined && params.q.length > 0) q.q = params.q;
  if (params.cursor !== undefined && params.cursor.length > 0) {
    q.cursor = params.cursor;
  }
  if (params.pageSize !== undefined) q.pageSize = params.pageSize;
  return apiGet<AdminContentPage<AdminUserAccountRow>>('/admin/users', {
    query: q,
  });
}

export function listAdminMedia(
  params: AdminListParams = {},
): Promise<AdminContentPage<AdminMediaRow>> {
  return apiGet<AdminContentPage<AdminMediaRow>>('/admin/media', {
    query: listParamsToQuery(params),
  });
}

export function listAdminDesigns(
  params: AdminListParams = {},
): Promise<AdminContentPage<AdminDesignRow>> {
  return apiGet<AdminContentPage<AdminDesignRow>>('/admin/designs', {
    query: listParamsToQuery(params),
  });
}

export function listAdminVideoWalls(
  params: AdminListParams = {},
): Promise<AdminContentPage<AdminVideoWallRow>> {
  return apiGet<AdminContentPage<AdminVideoWallRow>>('/admin/video-walls', {
    query: listParamsToQuery(params),
  });
}

export function listAdminPlaylists(
  params: AdminListParams = {},
): Promise<AdminContentPage<AdminPlaylistRow>> {
  return apiGet<AdminContentPage<AdminPlaylistRow>>('/admin/playlists', {
    query: listParamsToQuery(params),
  });
}

export function listAdminScreens(
  params: AdminListParams = {},
): Promise<AdminContentPage<AdminScreenRow>> {
  return apiGet<AdminContentPage<AdminScreenRow>>('/admin/screens', {
    query: listParamsToQuery(params),
  });
}

export function listAdminCompositions(
  params: AdminListParams = {},
): Promise<AdminContentPage<AdminCompositionRow>> {
  return apiGet<AdminContentPage<AdminCompositionRow>>('/admin/compositions', {
    query: listParamsToQuery(params),
  });
}

export function listAdminRecordings(
  params: AdminListParams = {},
): Promise<AdminContentPage<AdminRecordingRow>> {
  return apiGet<AdminContentPage<AdminRecordingRow>>('/admin/recordings', {
    query: listParamsToQuery(params),
  });
}

// ============================================================
// Phase 5 — single-item DETAIL fetchers + the per-org summary
// ============================================================
//
// Each mirrors the API detail shapes in
// `apps/api/src/modules/admin/types/admin-content-rows.ts`. The admin
// detail endpoints embed the org + owner context AND (for compositions /
// media / recordings) freshly-signed URLs so a read-only viewer renders
// the item without touching the tenant api at all.

/**
 * Org + owner context every detail payload carries so the viewer can render
 * the "owned by X in org Y" header without a second round-trip.
 */
export interface AdminDetailContext {
  organizationId: string;
  organizationName: string;
  owner: AdminUserSummary | null;
}

export interface AdminDesignDetail extends AdminDetailContext {
  id: string;
  name: string;
  description: string | null;
  status: DesignStatus;
  width: number;
  height: number;
  /** The full Fabric canvas document for rendering, or null if never saved. */
  canvasData: DesignData | null;
  /**
   * The optimistic-concurrency version the design is currently at. The admin
   * editor sends this back as `expectedVersion` on its next canvas save.
   */
  currentVersion: number;
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminCompositionDetail extends AdminDetailContext {
  id: string;
  name: string;
  description: string | null;
  status: CompositionStatus;
  canvasW: number;
  canvasH: number;
  backgroundColor: string | null;
  /** The raw stored placements (references, not resolved content). */
  placements: Placement[];
  /** The composition's background audio track, or null when silent. */
  audioTrack: AudioTrack | null;
  currentVersion: number;
  isAuto: boolean;
  /**
   * The fully RESOLVED render tree (media URLs freshly signed), so the
   * viewer can render the composition exactly as a screen would. Null if
   * resolution failed.
   */
  resolved: ResolvedComposition | null;
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminVideoWallDetail extends AdminDetailContext {
  id: string;
  name: string;
  virtualW: number;
  virtualH: number;
  zones: Zone[];
  elements: DirectElement[];
  /** Wall-native tiles belonging to this wall (count only — the rows are
   *  served by {@link listAdminVideoWallTiles}). */
  tileCount: number;
  createdAt: string;
  updatedAt: string;
}

/** One resolved row of a playlist's ordered item list. */
export interface AdminPlaylistItemDetail {
  id: string;
  position: number;
  compositionId: string | null;
  compositionName: string | null;
  durationSeconds: number | null;
  transitionOverride: TransitionConfig | null;
  advance: PlaylistItemAdvance | null;
}

export interface AdminPlaylistDetail extends AdminDetailContext {
  id: string;
  name: string;
  description: string | null;
  itemCount: number;
  totalDurationSeconds: number;
  defaultItemDurationSeconds: number;
  items: AdminPlaylistItemDetail[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminScreenDetail extends AdminDetailContext {
  id: string;
  name: string;
  slug: string;
  status: ScreenStatus;
  orientation: ScreenOrientation;
  resolutionW: number;
  resolutionH: number;
  enabled: boolean;
  paired: boolean;
  moderationDisabledAt: string | null;
  moderationDisabledReason: string | null;
  currentPlaylistId: string | null;
  currentPlaylistName: string | null;
  currentGroupId: string | null;
  emergencyOverrideUrl: string | null;
  lastSeenAt: string | null;
  tokenIssuedAt: string | null;
  isSample: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminMediaDetail extends AdminDetailContext {
  id: string;
  fileName: string;
  originalName: string;
  mediaType: MediaType;
  mimeType: string;
  fileSize: number;
  status: MediaAssetStatus;
  width: number | null;
  height: number | null;
  duration: number | null;
  /** Freshly signed, playable/downloadable URL (private bucket). */
  url: string;
  /** Freshly signed thumbnail URL, or null when absent / unsignable. */
  thumbnailUrl: string | null;
  /** External URL for EMBED/STREAM assets (no bucket object), or null. */
  externalUrl: string | null;
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminRecordingDetail {
  id: string;
  organizationId: string;
  organizationName: string;
  name: string;
  sourceType: PreviewRecordingSource;
  status: PreviewRecordingStatus;
  transcodeStatus: PreviewRecordingTranscodeStatus | null;
  durationSeconds: number | null;
  fileSize: number | null;
  mimeType: string | null;
  designerUserId: string;
  screenId: string | null;
  startedAt: string;
  endedAt: string | null;
  /**
   * Freshly signed playback URL — only when `status === 'ready'`; null
   * otherwise (the recording is not yet playable).
   */
  playbackUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Per-content-type row counts for one org's drill-down header. */
export interface AdminOrgContentCounts {
  media: number;
  designs: number;
  compositions: number;
  videoWalls: number;
  playlists: number;
  screens: number;
  recordings: number;
}

export interface AdminOrgSummaryWithCounts {
  org: AdminOrgSummary;
  counts: AdminOrgContentCounts;
}

export function getAdminDesignDetail(id: string): Promise<AdminDesignDetail> {
  return apiGet<AdminDesignDetail>(`/admin/designs/${id}`);
}

// ============================================================
// Admin DESIGN editing (cross-org, audited) + the editor's media source
// ============================================================
//
// The admin designer wrapper opens ANY org's design in the real designer and
// saves it through these admin-scoped endpoints — admin token, NO X-Org-Id —
// so there is no impersonation and the tenant designer's own load/save/media
// paths are never touched. The server reuses the tenant designs.service (with
// a SUPER_ADMIN ownership bypass) so versioning + live-binding still fire.

/** Body for {@link saveAdminDesignCanvas}; mirrors the tenant SaveCanvasPayload. */
export interface AdminSaveDesignCanvasPayload {
  canvasData: DesignData;
  animationData: Record<string, unknown> | null;
  expectedVersion: number;
}

/**
 * Save a design's canvas as platform admin (cross-org). Returns the updated
 * {@link AdminDesignDetail} carrying the new `currentVersion` so the editor
 * advances its optimistic-concurrency `expectedVersion`. A version mismatch
 * surfaces as a 409 `ApiError` exactly like the tenant path.
 */
export function saveAdminDesignCanvas(
  id: string,
  payload: AdminSaveDesignCanvasPayload,
): Promise<AdminDesignDetail> {
  return apiPut<AdminDesignDetail>(`/admin/designs/${id}/canvas`, payload);
}

/** Update a design's name as platform admin (cross-org). Returns the detail. */
export function updateAdminDesignMeta(
  id: string,
  payload: { name?: string },
): Promise<AdminDesignDetail> {
  return apiPatch<AdminDesignDetail>(`/admin/designs/${id}`, payload);
}

/**
 * Enqueue a thumbnail-generation job for a design as platform admin (cross-org)
 * via the admin token (NO X-Org-Id). Lets an admin edit refresh the customer's
 * preview without leaking to the tenant `/designs/:id/thumbnail` endpoint.
 */
export function uploadAdminDesignThumbnail(
  id: string,
  pngBytesBase64: string,
): Promise<{ enqueued: boolean }> {
  return apiPost<{ enqueued: boolean }>(`/admin/designs/${id}/thumbnail`, {
    pngBytesBase64,
  });
}

// ============================================================
// Admin COMPOSITION editing (cross-org, audited) — Increment 3c
// ============================================================
//
// The composition editor IS a canvas-like editor, so — like the designer —
// the admin console opens it through an additive adapter seam that routes the
// two-phase save (metadata then placements) through these admin-scoped
// endpoints (admin token, NO X-Org-Id). The server reuses the tenant
// CompositionsService (with a SUPER_ADMIN ownership bypass) so versioning +
// live-binding still fire, and each returns the refreshed AdminCompositionDetail.
// There is NO thumbnail endpoint: no composition thumbnail pipeline exists.

/** Body for {@link saveAdminCompositionPlacements}; mirrors SavePlacementsPayload. */
export interface AdminSaveCompositionPlacementsPayload {
  placements: Placement[];
  expectedVersion: number;
}

/**
 * Save a composition's placements as platform admin (cross-org). Returns the
 * updated {@link AdminCompositionDetail} carrying the new `currentVersion` so
 * the editor advances its optimistic-concurrency `expectedVersion`. A version
 * mismatch surfaces as a 409 `ApiError` (code `COMPOSITION_VERSION_CONFLICT`)
 * exactly like the tenant path.
 */
export function saveAdminCompositionPlacements(
  id: string,
  payload: AdminSaveCompositionPlacementsPayload,
): Promise<AdminCompositionDetail> {
  return apiPut<AdminCompositionDetail>(
    `/admin/compositions/${id}/placements`,
    payload,
  );
}

/** Body for {@link updateAdminCompositionMeta} (name / background / audio). */
export interface AdminUpdateCompositionMetaPayload {
  name?: string;
  backgroundColor?: string | null;
  audioTrack?: AudioTrack | null;
}

/**
 * Update a composition's metadata (name / background colour / audio track) as
 * platform admin (cross-org). Dimensions + `isAuto` are NOT editable. Returns
 * the refreshed detail.
 */
export function updateAdminCompositionMeta(
  id: string,
  payload: AdminUpdateCompositionMetaPayload,
): Promise<AdminCompositionDetail> {
  return apiPatch<AdminCompositionDetail>(`/admin/compositions/${id}`, payload);
}

// ============================================================
// Admin VIDEO-WALL editing (cross-org, audited) — Increment 3d
// ============================================================
//
// The video-wall editor IS a canvas-like editor, so — like the designer +
// composition editors — the admin console opens it through an additive adapter
// seam that routes the wholesale save + the editor's referenced-content loads
// (wall + its tiles + the org's playlists) through these admin-scoped endpoints
// (admin token, NO X-Org-Id). The server reuses the tenant VideoWallsService
// (with a SUPER_ADMIN ownership bypass) so the wall-room tile fan-out still
// fires, and the save returns the refreshed AdminVideoWallDetail. Video walls
// have NO version column — the save is last-writer-wins, so there is no 409
// conflict (unlike the designer / composition editors). A wall's physical
// panels are wall-native TILES with their own delegated routes below — never
// part of the wholesale save.

/**
 * Save a video wall wholesale as platform admin (cross-org): name / virtual
 * size / zones / elements replace the persisted collections. Tiles are NEVER
 * part of this payload — they save per-row through the tile routes below.
 * Returns the refreshed {@link AdminVideoWallDetail}.
 */
export function saveAdminVideoWallCanvas(
  id: string,
  payload: UpdateVideoWallRequest,
): Promise<AdminVideoWallDetail> {
  return apiPut<AdminVideoWallDetail>(
    `/admin/video-walls/${id}/canvas`,
    payload,
  );
}

/** Update a video wall's name as platform admin (cross-org). Returns the detail. */
export function updateAdminVideoWallMeta(
  id: string,
  payload: { name?: string },
): Promise<AdminVideoWallDetail> {
  return apiPatch<AdminVideoWallDetail>(`/admin/video-walls/${id}`, payload);
}

// ---- Video-wall TILES (cross-org, audited) — P7 cutover ----
//
// Since the cutover a wall's physical panels are wall-native TILES, so the
// admin video-wall editor manages tiles instead of screen bindings: list on
// open, per-tile PATCH on save, create for "Add tile", DELETE for the
// confirmed remove. Responses are the tenant `VideoWallTile` wire shape the
// editor already consumes (device/token columns never projected). Pairing has
// NO admin route — it stays a tenant lifecycle action.

/** Tiles of ONE video wall, in stable `positionIndex` order. Cross-org. */
export function listAdminVideoWallTiles(
  wallId: string,
): Promise<VideoWallTile[]> {
  return apiGet<VideoWallTile[]>(`/admin/video-walls/${wallId}/tiles`);
}

/** Create a wall-native tile as platform admin (name + ratio contract). */
export function createAdminVideoWallTile(
  wallId: string,
  payload: CreateVideoWallTileRequest,
): Promise<VideoWallTile> {
  return apiPost<VideoWallTile>(`/admin/video-walls/${wallId}/tiles`, payload);
}

/** Patch one tile (geometry / name / aspect / order / enabled) as platform admin. */
export function updateAdminVideoWallTile(
  wallId: string,
  tileId: string,
  patch: UpdateVideoWallTileRequest,
): Promise<VideoWallTile> {
  return apiPatch<VideoWallTile>(
    `/admin/video-walls/${wallId}/tiles/${tileId}`,
    patch,
  );
}

/** Delete one tile of a wall as platform admin. The server answers 204. */
export function deleteAdminVideoWallTile(
  wallId: string,
  tileId: string,
): Promise<void> {
  return apiDelete<void>(`/admin/video-walls/${wallId}/tiles/${tileId}`);
}

/**
 * List ONE org's playlists in the tenant `Playlist` wire shape — backs the admin
 * video-wall editor's zone-playlist picker + canvas zone labels. Cross-org via
 * the admin token (no X-Org-Id). The server lists every creator in the org.
 */
export function listAdminOrgPlaylists(orgId: string): Promise<Playlist[]> {
  return apiGet<Playlist[]>(`/admin/orgs/${orgId}/playlists`);
}

// ============================================================
// Admin SCREEN editing (cross-org, audited) — Increment 3a
// ============================================================
//
// Screens are FORM-based (no canvas), so there is no adapter seam — the admin
// screen-settings form calls these directly. All use the admin token, NO
// X-Org-Id (mirror updateAdminDesignMeta). The server reuses the tenant
// ScreensService with a SUPER_ADMIN ownership bypass so an unclaimed-pool
// screen does not 404, and each returns the refreshed AdminScreenDetail.

/** Body for {@link updateAdminScreen} (settings subset; all fields optional). */
export interface AdminUpdateScreenPayload {
  name?: string;
  slug?: string;
  orientation?: ScreenOrientation;
  resolutionW?: number;
  resolutionH?: number;
  enabled?: boolean;
}

/** Update a screen's settings as platform admin (cross-org). Returns the detail. */
export function updateAdminScreen(
  id: string,
  payload: AdminUpdateScreenPayload,
): Promise<AdminScreenDetail> {
  return apiPatch<AdminScreenDetail>(`/admin/screens/${id}`, payload);
}

/**
 * Assign or clear a screen's group as platform admin (cross-org). Pass
 * `{ groupId: null }` to clear. Returns the refreshed screen detail.
 */
export function assignAdminScreenGroup(
  id: string,
  payload: { groupId: string | null },
): Promise<AdminScreenDetail> {
  return apiPost<AdminScreenDetail>(`/admin/screens/${id}/group`, payload);
}

/**
 * Assign or clear a screen's now-playing playlist as platform admin
 * (cross-org). Pass `{ playlistId: null }` to clear. Returns the detail.
 */
export function assignAdminScreenPlaylist(
  id: string,
  payload: { playlistId: string | null },
): Promise<AdminScreenDetail> {
  return apiPut<AdminScreenDetail>(`/admin/screens/${id}/playlist`, payload);
}

/**
 * Set or clear a screen's full-screen emergency takeover URL as platform admin
 * (cross-org). Pass `{ url: null }` to clear. SSRF-guarded server-side.
 */
export function setAdminScreenEmergencyOverride(
  id: string,
  payload: { url: string | null },
): Promise<AdminScreenDetail> {
  return apiPut<AdminScreenDetail>(
    `/admin/screens/${id}/emergency-override`,
    payload,
  );
}

// ============================================================
// Admin PLAYLIST editing (cross-org, audited) — Increment 3b
// ============================================================
//
// Playlists are FORM-based (no canvas, no version control), so — like screens
// — there is no adapter seam: the admin playlist editor calls these directly.
// All use the admin token, NO X-Org-Id. The server reuses the tenant
// PlaylistsService with a SUPER_ADMIN ownership bypass (so a playlist created
// by another user does not 404) and each returns the refreshed
// AdminPlaylistDetail (incl. the ordered item list) so the form re-renders.

/** Default duration + transition payload (mirrors the tenant PlaylistDefaults). */
export interface AdminPlaylistDefaultsPayload {
  itemDurationSeconds: number;
  transition: TransitionConfig;
}

/** Body for {@link updateAdminPlaylist} (metadata subset; all fields optional). */
export interface AdminUpdatePlaylistPayload {
  name?: string;
  description?: string | null;
  defaults?: AdminPlaylistDefaultsPayload;
}

/** Update a playlist's metadata as platform admin (cross-org). Returns the detail. */
export function updateAdminPlaylist(
  id: string,
  payload: AdminUpdatePlaylistPayload,
): Promise<AdminPlaylistDetail> {
  return apiPatch<AdminPlaylistDetail>(`/admin/playlists/${id}`, payload);
}

/**
 * Body for {@link addAdminPlaylistItem}. Exactly one of compositionId /
 * designId / mediaId references the content; the per-item overrides are
 * optional (null/omitted ⇒ the playlist default).
 */
export interface AdminAddPlaylistItemPayload {
  compositionId?: string;
  designId?: string;
  mediaId?: string;
  durationSecondsOverride?: number;
  transitionOverride?: TransitionConfig;
  advance?: PlaylistItemAdvance | null;
}

/** Append an item to a playlist as platform admin (cross-org). Returns the detail. */
export function addAdminPlaylistItem(
  id: string,
  payload: AdminAddPlaylistItemPayload,
): Promise<AdminPlaylistDetail> {
  return apiPost<AdminPlaylistDetail>(`/admin/playlists/${id}/items`, payload);
}

/**
 * Body for {@link updateAdminPlaylistItem}. Explicit null clears an override
 * (back to the playlist default); undefined leaves it unchanged.
 */
export interface AdminUpdatePlaylistItemPayload {
  durationSecondsOverride?: number | null;
  transitionOverride?: TransitionConfig | null;
  advance?: PlaylistItemAdvance | null;
}

/** Update a playlist item's per-item settings as platform admin. Returns the detail. */
export function updateAdminPlaylistItem(
  id: string,
  itemId: string,
  payload: AdminUpdatePlaylistItemPayload,
): Promise<AdminPlaylistDetail> {
  return apiPatch<AdminPlaylistDetail>(
    `/admin/playlists/${id}/items/${itemId}`,
    payload,
  );
}

/**
 * Remove an item from a playlist as platform admin (cross-org). The endpoint
 * returns the refreshed detail (NOT 204) so the client re-renders the
 * shortened, position-compacted list.
 */
export function removeAdminPlaylistItem(
  id: string,
  itemId: string,
): Promise<AdminPlaylistDetail> {
  return apiDelete<AdminPlaylistDetail>(`/admin/playlists/${id}/items/${itemId}`);
}

/**
 * Reorder a playlist's items (full id list, every current item exactly once)
 * as platform admin (cross-org). The server reuses the tenant's two-phase
 * reorder transaction. Returns the detail with the new order.
 */
export function reorderAdminPlaylistItems(
  id: string,
  itemIds: string[],
): Promise<AdminPlaylistDetail> {
  return apiPut<AdminPlaylistDetail>(`/admin/playlists/${id}/items/reorder`, {
    itemIds,
  });
}

/** Query for {@link listAdminOrgMediaAssets} (matches the tenant media list). */
export interface AdminOrgMediaParams {
  pageSize?: number;
  cursor?: string;
  q?: string;
  mediaType?: MediaType;
}

/** One page of signed media assets for the admin editor's media picker. */
export interface AdminOrgMediaPage {
  data: MediaAsset[];
  meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
}

/**
 * Signed media listing for ONE target org, in the tenant `MediaAsset` wire
 * shape (signed `url` / `thumbnailUrl`) — backs the admin designer's media
 * picker. The server lists every uploader in the org (SUPER_ADMIN bypass) and
 * signs each row with the same signer the tenant app uses.
 */
export function listAdminOrgMediaAssets(
  orgId: string,
  params: AdminOrgMediaParams = {},
): Promise<AdminOrgMediaPage> {
  const query: AdminQuery = {};
  if (params.pageSize !== undefined) query.pageSize = params.pageSize;
  if (params.cursor !== undefined && params.cursor.length > 0) {
    query.cursor = params.cursor;
  }
  if (params.q !== undefined && params.q.length > 0) query.q = params.q;
  if (params.mediaType !== undefined) query.mediaType = params.mediaType;
  return apiGet<AdminOrgMediaPage>(`/admin/orgs/${orgId}/media-assets`, {
    query,
  });
}

// ===========================================================================
// Global fonts (ADR 185, hardened by ADR 186) — a SUPER_ADMIN promotes an org's
// uploaded font to a global font available to every org's designer + player.
// The promotion COPIES the font into the reserved platform org, so it outlives
// the org it came from. Mirrors the API's AdminGlobalFontRow
// (apps/api/.../admin/types/admin-content-rows.ts).
// ===========================================================================

/** A promoted global font as the admin console lists it. */
export interface AdminGlobalFontRow {
  id: string;
  family: string;
  format: 'woff2' | 'woff' | 'ttf' | 'otf';
  /** Signed preview URL (the same /m/ path players receive). */
  url: string;
  sourceOrgId: string;
  /** Live org name while it exists, else the name snapshotted at promote time. */
  sourceOrgName: string | null;
  /** False ⇒ the source org is gone and the font outlived it (ADR 186). */
  sourceOrgExists: boolean;
  /**
   * False ⇒ a LEGACY pre-ADR-186 promotion still living in the customer's org,
   * which would be destroyed with it. Re-promoting the row heals that.
   */
  platformOwned: boolean;
  createdAt: string;
}

/** List every current global font, newest first. */
export function listGlobalFonts(): Promise<AdminGlobalFontRow[]> {
  return apiGet<AdminGlobalFontRow[]>('/admin/fonts/global');
}

/** Promote an org-uploaded FONT asset to a global font. */
export function promoteFontToGlobal(assetId: string): Promise<AdminGlobalFontRow> {
  return apiPost<AdminGlobalFontRow>('/admin/fonts/promote', { assetId });
}

/** Demote a global font back to its source org; returns the refreshed list. */
export function demoteGlobalFont(id: string): Promise<AdminGlobalFontRow[]> {
  return apiDelete<AdminGlobalFontRow[]>(`/admin/fonts/${id}/global`);
}

export function getAdminCompositionDetail(
  id: string,
): Promise<AdminCompositionDetail> {
  return apiGet<AdminCompositionDetail>(`/admin/compositions/${id}`);
}

export function getAdminVideoWallDetail(
  id: string,
): Promise<AdminVideoWallDetail> {
  return apiGet<AdminVideoWallDetail>(`/admin/video-walls/${id}`);
}

export function getAdminPlaylistDetail(
  id: string,
): Promise<AdminPlaylistDetail> {
  return apiGet<AdminPlaylistDetail>(`/admin/playlists/${id}`);
}

export function getAdminScreenDetail(id: string): Promise<AdminScreenDetail> {
  return apiGet<AdminScreenDetail>(`/admin/screens/${id}`);
}

export function getAdminMediaDetail(id: string): Promise<AdminMediaDetail> {
  return apiGet<AdminMediaDetail>(`/admin/media/${id}`);
}

export function getAdminRecordingDetail(
  id: string,
): Promise<AdminRecordingDetail> {
  return apiGet<AdminRecordingDetail>(`/admin/recordings/${id}`);
}

export function getAdminOrgSummary(
  id: string,
): Promise<AdminOrgSummaryWithCounts> {
  return apiGet<AdminOrgSummaryWithCounts>(`/admin/orgs/${id}/summary`);
}

// ============================================================
// Platform (SUPER_ADMIN) audit log — keyset-paginated, read-only
// ============================================================

/**
 * Query parameters for `GET /admin/audit-log`. Mirrors the API's
 * `AuditLogQueryDto`. `cursor` is the opaque base64url `nextCursor` from
 * the previous page; `action` / `actorEmail` are optional server-side
 * filters applied before pagination. NOT org-scoped — the platform audit
 * trail is platform-wide and gated upstream by `SystemRoleGuard`.
 */
export interface AdminAuditLogParams {
  limit?: number;
  cursor?: string;
  action?: PlatformAuditAction;
  actorEmail?: string;
}

/**
 * Read one newest-first page of platform audit-log entries. Empty-string
 * filters are dropped so they never narrow the query, matching the
 * server's "omit for all" semantics.
 */
export function listAuditLog(
  params: AdminAuditLogParams = {},
): Promise<PlatformAuditLogPage> {
  const query: Record<string, string | number> = {};
  if (params.limit !== undefined) query.limit = params.limit;
  if (params.cursor !== undefined && params.cursor.length > 0) {
    query.cursor = params.cursor;
  }
  if (params.action !== undefined) query.action = params.action;
  if (params.actorEmail !== undefined && params.actorEmail.length > 0) {
    query.actorEmail = params.actorEmail;
  }
  return apiGet<PlatformAuditLogPage>('/admin/audit-log', { query });
}

// ============================================================
// Workstream E — platform moderation (inspect + takedown)
// ============================================================

/**
 * Body for a moderation disable/suspend call (reason REQUIRED, 5–1000
 * chars) or an enable/unsuspend call (reason optional; same length rule
 * when present — we omit the field entirely when undefined).
 */
function moderationBody(reason: string | undefined): { reason?: string } {
  return reason === undefined ? {} : { reason };
}

/** Take down (disable) a media asset platform-wide. Reason is required. */
export function disableAdminMedia(
  id: string,
  reason: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(`/admin/media/${id}/disable`, { reason });
}

/** Re-enable a previously taken-down media asset. Reason is optional. */
export function enableAdminMedia(
  id: string,
  reason?: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(
    `/admin/media/${id}/enable`,
    moderationBody(reason),
  );
}

/** Take down (disable) a design platform-wide. Reason is required. */
export function disableAdminDesign(
  id: string,
  reason: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(`/admin/designs/${id}/disable`, { reason });
}

/** Re-enable a previously taken-down design. Reason is optional. */
export function enableAdminDesign(
  id: string,
  reason?: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(
    `/admin/designs/${id}/enable`,
    moderationBody(reason),
  );
}

/** Moderation-disable (black out) a screen. Reason is required. */
export function disableAdminScreen(
  id: string,
  reason: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(`/admin/screens/${id}/disable`, { reason });
}

/** Re-enable a previously moderation-disabled screen. Reason is optional. */
export function enableAdminScreen(
  id: string,
  reason?: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(
    `/admin/screens/${id}/enable`,
    moderationBody(reason),
  );
}

/** Suspend an entire organization (blocks ALL access). Reason is required. */
export function suspendAdminOrg(
  id: string,
  reason: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(`/admin/orgs/${id}/suspend`, { reason });
}

/** Lift an organization suspension. Reason is optional. */
export function unsuspendAdminOrg(
  id: string,
  reason?: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(
    `/admin/orgs/${id}/unsuspend`,
    moderationBody(reason),
  );
}

/**
 * Force-downgrade an org to the FREE plan (platform "cancel subscription").
 * Reason is required and recorded in the platform audit trail.
 */
export function downgradeAdminOrg(
  id: string,
  reason: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(`/admin/orgs/${id}/downgrade`, { reason });
}

/**
 * Set, extend, or clear an org's FREE-period expiry. `freeExpiresAt` is an
 * ISO-8601 instant (a past date is a deliberate lock) or null to reset to
 * the lazy default (createdAt + FREE_PERIOD_MONTHS). Audited server-side;
 * returns the refreshed org summary.
 */
export function setAdminOrgFreePeriod(
  id: string,
  freeExpiresAt: string | null,
  reason?: string,
): Promise<AdminOrgSummary> {
  return apiPatch<AdminOrgSummary>(`/admin/orgs/${id}/free-period`, {
    freeExpiresAt,
    ...(reason === undefined ? {} : { reason }),
  });
}

/**
 * Globally disable (ban) a user across every org and revoke their live
 * sessions. Reason is required.
 */
export function disableAdminUser(
  id: string,
  reason: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(`/admin/users/${id}/disable`, { reason });
}

/** Reinstate a previously banned user. Reason is optional. */
export function enableAdminUser(
  id: string,
  reason?: string,
): Promise<ModerationStateResponse> {
  return apiPost<ModerationStateResponse>(
    `/admin/users/${id}/enable`,
    moderationBody(reason),
  );
}

/**
 * SUPER_ADMIN screen inspector — the server-resolved now-playing stack
 * plus the screen's moderation state.
 */
export function getAdminScreenCurrentContent(
  id: string,
): Promise<AdminScreenCurrentContent> {
  return apiGet<AdminScreenCurrentContent>(`/admin/screens/${id}/current-content`);
}

/**
 * One page of proof-of-play events for a screen, newest-first.
 *
 * NOTE: the page envelope is typed locally because shared-types does not
 * (yet) export a `ProofOfPlayPage` — only `ProofOfPlayFilter` exists in
 * `packages/shared-types/src/analytics.ts`. The item shape IS the shared
 * `PlayEvent` (screenId / designId / startedAt / durationSeconds /
 * endedReason). Swap this alias for the shared type when it lands.
 */
export interface AdminProofOfPlayPage {
  items: PlayEvent[];
  /** Opaque cursor for the next page, or null/absent when exhausted. */
  nextCursor?: string | null;
  hasMore?: boolean;
  pageSize?: number;
}

export interface AdminProofOfPlayParams {
  /** ISO-8601 lower bound (inclusive). */
  from?: string;
  /** ISO-8601 upper bound (exclusive). */
  to?: string;
  /** Max events per page (server caps at 100). */
  pageSize?: number;
}

export function getAdminScreenProofOfPlay(
  id: string,
  params: AdminProofOfPlayParams = {},
): Promise<AdminProofOfPlayPage> {
  const query: Record<string, string | number> = {};
  if (params.from !== undefined && params.from.length > 0) query.from = params.from;
  if (params.to !== undefined && params.to.length > 0) query.to = params.to;
  if (params.pageSize !== undefined) query.pageSize = params.pageSize;
  return apiGet<AdminProofOfPlayPage>(`/admin/screens/${id}/proof-of-play`, { query });
}
