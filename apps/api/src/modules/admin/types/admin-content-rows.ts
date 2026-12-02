import type {
  AudioTrack,
  CompositionStatus,
  DesignData,
  DesignStatus,
  MediaAssetStatus,
  MediaType,
  OptimizedImageVariants,
  Placement,
  PlaylistItemAdvance,
  PreviewRecordingSource,
  PreviewRecordingStatus,
  PreviewRecordingTranscodeStatus,
  ResolvedComposition,
  ScreenOrientation,
  ScreenStatus,
  TransitionConfig,
} from '@vewport/shared-types';

/**
 * Flat row shapes returned by the SUPER_ADMIN cross-org listings. Each
 * row already has its org name and (where the entity has a per-client
 * owner column) the uploader/creator user pre-joined, so the admin
 * panel can render the table without an N+1 follow-up per row.
 */

export interface AdminContentPage<TRow> {
  data: TRow[];
  nextCursor: string | null;
  hasMore: boolean;
  pageSize: number;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
}

/**
 * Cross-org user row for the platform governance (Users) tab. Extends the
 * picker summary with the global-ban state so the staff console can render a
 * "disabled" badge and the Disable/Enable toggle without a per-row follow-up.
 */
export interface AdminUserAccountRow extends AdminUserSummary {
  /** Global-ban stamp (migration 1721900000000), or null when active. */
  disabledAt: string | null;
  /** Staff-internal ban reason, or null. Admin console only. */
  disabledReason: string | null;
  /** Account creation instant (ISO-8601). */
  createdAt: string;
}

export interface AdminOrgSummary {
  id: string;
  name: string;
  slug: string;
  /** The org's plan key (free / starter / professional / custom / ...). */
  plan: string;
  createdAt: string;
  /** Platform suspension stamp (Workstream E), or null when active. */
  suspendedAt: string | null;
  /** Staff-internal suspension reason, or null. Admin console only. */
  suspendedReason: string | null;
  /**
   * The org's Stripe customer id, or null if it never started a checkout.
   * Lets the admin console deep-link to the Stripe Dashboard (the system of
   * record for payments) rather than re-implement billing views.
   */
  stripeCustomerId: string | null;
  /**
   * RESOLVED FREE-period expiry (ISO-8601): the stored `free_expires_at`
   * column when set, otherwise the lazy default (`createdAt` +
   * FREE_PERIOD_MONTHS). Always null on a paid plan — upgrading unlocks.
   */
  freeExpiresAt: string | null;
  /**
   * Where {@link freeExpiresAt} came from: `stored` = the explicit column
   * (a support extension or a signup/downgrade stamp), `derived` = the
   * lazy createdAt-based default. Null on paid plans.
   */
  freeExpiresAtSource: 'stored' | 'derived' | null;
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
   * fresh SIGNED URL (low-res preview program), or null when the asset has
   * no variants. Lets the admin grid render a right-sized rung instead of
   * the signed thumbnail alone.
   */
  optimizedVariants: OptimizedImageVariants | null;
  /** Platform-moderation takedown stamp (Workstream E), or null. */
  disabledAt: string | null;
  /** Moderation reason shown to the owning operator, or null. */
  disabledReason: string | null;
  /** Always present — `uploaded_by_user_id` is NOT NULL post Phase 4a. */
  owner: AdminUserSummary | null;
}

export interface AdminDesignRow extends AdminRowCommon {
  name: string;
  status: DesignStatus;
  width: number;
  height: number;
  thumbnailUrl: string | null;
  /** Platform-moderation takedown stamp (Workstream E), or null. */
  disabledAt: string | null;
  /** Moderation reason shown to the owning operator, or null. */
  disabledReason: string | null;
  /** Nullable: `created_by_id` may be NULL for pre-Phase-4 designs. */
  owner: AdminUserSummary | null;
}

export interface AdminVideoWallRow extends AdminRowCommon {
  name: string;
  zoneCount: number;
  elementCount: number;
  /** Wall-native tiles belonging to this wall (grouped COUNT, never N+1). */
  tileCount: number;
  /** Nullable: `created_by_id` may be NULL for pre-Phase-4 video walls. */
  owner: AdminUserSummary | null;
}

export interface AdminPlaylistRow extends AdminRowCommon {
  name: string;
  itemCount: number;
  totalDurationSeconds: number;
  /** Always present — `created_by_user_id` is NOT NULL post Phase 4b. */
  owner: AdminUserSummary | null;
}

export interface AdminScreenRow extends AdminRowCommon {
  name: string;
  slug: string;
  status: ScreenStatus;
  paired: boolean;
  enabled: boolean;
  /** Platform-moderation blackout stamp (Workstream E), or null. */
  moderationDisabledAt: string | null;
  /** Moderation reason, or null. */
  moderationDisabledReason: string | null;
  resolutionW: number;
  resolutionH: number;
  /** The single content source since Phase 7 (legacy direct design /
   *  livestream slots were dropped — content resolves via a playlist). */
  currentPlaylistId: string | null;
  currentPlaylistName: string | null;
  lastSeenAt: string | null;
  /** Nullable — unclaimed-pool screens have NULL creator (Phase 4b
   *  three-state model: pool → claimed-unlocked → claimed-paired). */
  owner: AdminUserSummary | null;
}

/**
 * Cross-org Composition list row (SUPER_ADMIN). Mirrors {@link AdminDesignRow}:
 * the org name + creator are pre-joined and `placementCount` is the
 * `jsonb_array_length(placements)` so the grid never loads the layout blob.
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
 * table has no per-client owner column — `designerUserId` has no FK to `users`
 * by design (a recording outlives its capturer), so `owner` is carried as the
 * raw `designerUserId` rather than a joined {@link AdminUserSummary}.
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
  /** Opaque capturer id (no FK to users) — the UI shows it verbatim. */
  designerUserId: string;
  createdAt: string;
  /** No `updated_at` is surfaced on the list row to keep the shape lean. */
}

// ───────────────────────────────────────────────────────────
// Single-item DETAIL shapes (full content for the admin viewer)
// ───────────────────────────────────────────────────────────

/**
 * Org + owner context every detail payload carries so the admin viewer can
 * render the "owned by X in org Y" header without a second round-trip.
 */
interface AdminDetailContext {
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
   * The optimistic-concurrency version the row is currently at. The admin
   * editor sends this back as `expectedVersion` on its next canvas save (so
   * the same version check the tenant designer runs still applies).
   */
  currentVersion: number;
  /** Platform-moderation takedown stamp, or null. */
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
  /**
   * The composition's background audio track (references an AUDIO asset), or
   * null when silent. Surfaced so the admin editor loads + re-saves the real
   * value rather than clearing it on every placements save.
   */
  audioTrack: AudioTrack | null;
  currentVersion: number;
  isAuto: boolean;
  /**
   * The fully RESOLVED render tree (media URLs freshly signed) produced by
   * `CompositionsService.resolveForPlayer`, so the admin viewer can render
   * the composition exactly as a screen would. Null if resolution failed.
   */
  resolved: ResolvedComposition | null;
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * The raw stored zones/elements JSONB are surfaced verbatim for the viewer
 * (they reference content by id, like placements do). The wall's physical
 * panels are wall-native TILES, served by `GET /admin/video-walls/:id/tiles`
 * — only their count rides on the detail.
 */
export interface AdminVideoWallDetail extends AdminDetailContext {
  id: string;
  name: string;
  virtualW: number;
  virtualH: number;
  zones: unknown[];
  elements: unknown[];
  tileCount: number;
  createdAt: string;
  updatedAt: string;
}

/** One resolved row of a playlist's ordered item list. */
export interface AdminPlaylistItemDetail {
  id: string;
  position: number;
  /** The composition this item plays, or null for a not-yet-resolved row. */
  compositionId: string | null;
  /** Pre-joined composition name (null when the composition row is gone). */
  compositionName: string | null;
  /** Effective per-item duration (override → playlist default fallback). */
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
  /** Default per-item duration in seconds (from `defaults`). */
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
  /** Platform-moderation blackout stamp, or null. */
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

// ───────────────────────────────────────────────────────────
// Per-account summary (drill-down header)
// ───────────────────────────────────────────────────────────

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

/**
 * A promoted GLOBAL font (ADR 185, hardened by ADR 186) as the admin console
 * lists it. A global font is a FONT `media_asset` with `is_global = true`,
 * delivered to every org via `FontsService.listOrgFonts`'s cross-tenant union.
 * `url` is a signed preview URL.
 *
 * Since ADR 186 the row is normally a COPY owned by the reserved platform org,
 * so it survives deletion of the org it came from; `sourceOrg*` describe that
 * origin, from the copy's provenance snapshot.
 */
export interface AdminGlobalFontRow {
  /** The underlying FONT `media_assets` id — the platform copy's, when owned. */
  id: string;
  /** The CSS family name designs reference. */
  family: string;
  /** Container format (woff2 / woff / ttf / otf). */
  format: 'woff2' | 'woff' | 'ttf' | 'otf';
  /** A signed URL for a preview render (the same /m/ path players receive). */
  url: string;
  /** The org the font was promoted from (provenance only, since ADR 186). */
  sourceOrgId: string;
  /**
   * That org's display name: the LIVE name while the org exists, else the name
   * snapshotted at promote time. Null only for a legacy row with neither.
   */
  sourceOrgName: string | null;
  /**
   * Whether the source org still exists. False ⇒ the font outlived it — exactly
   * the case ADR 186 makes survivable; the name shown is the snapshot.
   */
  sourceOrgExists: boolean;
  /**
   * TRUE when the bytes are owned by the platform org (ADR 186 — the normal
   * case). FALSE marks a LEGACY in-place promotion that still lives in the
   * customer's org and would be destroyed with it; re-promoting it heals that.
   */
  platformOwned: boolean;
  /** Promote instant for a platform copy (its creation), ISO-8601. */
  createdAt: string;
}
