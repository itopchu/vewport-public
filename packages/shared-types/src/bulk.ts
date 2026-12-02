/**
 * Bulk-operations contract — shared by the API bulk endpoints and the
 * dashboard bulk-action UI.
 *
 * Every bulk endpoint accepts an `ids` array plus a resource-specific
 * `action`, fans the work out one id at a time over an EXISTING
 * single-item service method (no new business logic), and returns a
 * {@link BulkResult}. A partial failure never rolls back the successes —
 * each id is reported independently.
 */

/**
 * Maximum number of ids accepted in a single bulk request. Mirrored by
 * the API DTOs' `@ArrayMaxSize` so the cap is enforced server-side and
 * the client can pre-validate. The cap exists to bound request work and
 * — for `force-refresh` — to avoid a player-reload stampede.
 */
export const BULK_ACTION_MAX_IDS = 100;

/** Bulk actions available on the Screens list. */
export enum ScreenBulkAction {
  /** Assign (or, with a null playlistId, clear) the current playlist. */
  ASSIGN_PLAYLIST = 'assign-playlist',
  /** Dispatch a REFRESH command to each screen's player. */
  FORCE_REFRESH = 'force-refresh',
  /** Set `enabled = false` (operator off switch). */
  DISABLE = 'disable',
  /** Set `enabled = true`. */
  ENABLE = 'enable',
}

/** Bulk actions available on the Designs list. */
export enum DesignBulkAction {
  /** Publish each design (status → published + new version row). */
  PUBLISH = 'publish',
  /** Delete each design and all its versions. */
  DELETE = 'delete',
}

/** Bulk actions available on the Playlists list. */
export enum PlaylistBulkAction {
  /** Delete each playlist; referencing screens auto-null the FK. */
  DELETE = 'delete',
}

/** One id that failed during a bulk operation, with the reason. */
export interface BulkFailure {
  id: string;
  error: string;
}

/**
 * Per-id outcome of a bulk operation. `succeeded` and `failed` together
 * partition the requested `ids` — every id appears in exactly one list.
 */
export interface BulkResult {
  succeeded: string[];
  failed: BulkFailure[];
}
