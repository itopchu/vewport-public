/**
 * Analytics shared types — see VEWPORT_SPEC.md §Phase 5 Analytics.
 *
 * Produced by the player's AnalyticsReporter as content transitions, consumed
 * by the API `POST /v1/analytics/events` bulk-insert endpoint, and surfaced
 * back to the web UI via dashboard + proof-of-play queries.
 */

/**
 * Why a PlayEvent ended. The player emits these as content transitions:
 *   - completed: content ran to its scheduled duration
 *   - skipped: user/operator or auto-advance cut it short
 *   - error: renderer threw (e.g. bad canvas data, image load fail)
 *   - replaced: a newer design/playlist assignment overwrote it
 *   - screen_offline: socket dropped so the player stopped the tick
 */
export type PlayEventEndedReason =
  | 'completed'
  | 'skipped'
  | 'error'
  | 'replaced'
  | 'screen_offline';

/**
 * Shape of a row in `play_events`. `designId` / `playlistId` / `playlistItemId`
 * can all be null because content can be deleted and we intentionally keep the
 * audit trail (no FK → see migration `1714700000000-CreateAnalytics`).
 */
export interface PlayEvent {
  id: string;
  organizationId: string;
  screenId: string;
  designId: string | null;
  playlistId: string | null;
  playlistItemId: string | null;
  /** ISO-8601 timestamp of when the content started rendering. */
  startedAt: string;
  /** Elapsed render duration in seconds, rounded to nearest int. */
  durationSeconds: number;
  endedReason: PlayEventEndedReason;
  /**
   * Display name of `screenId`'s screen, server-joined at read time
   * (org-scoped). `null` when the screen has since been deleted; the row's
   * id is kept for the audit trail regardless. Optional so surfaces that
   * don't hydrate it (e.g. the admin cross-org screen inspector) stay
   * valid — treat both `undefined` and `null` as "no name available".
   */
  screenName?: string | null;
  /**
   * Display name of `designId`'s design, server-joined at read time
   * (org-scoped). `null` when `designId` is set but the design has since
   * been deleted; always `null`/absent when `designId` itself is `null`.
   * Optional for the same back-compat reason as {@link screenName}.
   */
  designName?: string | null;
}

/**
 * One keyset-paginated page of proof-of-play events, newest first.
 * Returned by the org-scoped `GET /v1/analytics/proof-of-play` and the
 * SUPER_ADMIN screen inspector `GET /v1/admin/screens/:id/proof-of-play`.
 * `nextCursor` is an opaque base64url token; `null` once exhausted.
 */
export interface ProofOfPlayPage {
  items: PlayEvent[];
  nextCursor: string | null;
}

/**
 * Per-screen uptime roll-up. Computed at query time from `screens.last_seen_at`
 * (5.0 approximation — a per-minute heartbeat trail is not persisted yet).
 */
export interface ScreenUptimeSummary {
  screenId: string;
  uptimeSecondsLast24h: number;
  uptimeSecondsLast7d: number;
  lastOfflineAt: string | null;
  uptimePercentLast24h: number;
  uptimePercentLast7d: number;
}

/**
 * Per-screen activity/behaviour log. Granularity selects the bucket
 * size and the window: `recent2h` = last 8 fifteen-minute buckets (a
 * fine "right now" view), `hour` = last 24 hourly buckets, `day` = last
 * 30 daily buckets, `week` = last 12 weekly buckets. A bucket is
 * `online` when the screen sent ≥1 heartbeat during it, else
 * `offline` — derived from the heartbeat trail (current ERROR/PAIRING
 * states are not historised yet, so the timeline is connectivity).
 */
export type ScreenActivityGranularity = 'recent2h' | 'hour' | 'day' | 'week';

export interface ScreenActivityBucket {
  /** Bucket start, ISO-8601 (UTC). Bucket end = start + granularity. */
  start: string;
  status: 'online' | 'offline';
  heartbeats: number;
}

export interface ScreenActivity {
  screenId: string;
  granularity: ScreenActivityGranularity;
  generatedAt: string;
  buckets: ScreenActivityBucket[];
}

/**
 * Proof-of-play filter. All fields optional; the service applies them as AND
 * conjunctions. `from` / `to` are ISO-8601 strings, inclusive on the lower
 * bound and exclusive on the upper.
 */
export interface ProofOfPlayFilter {
  from?: string;
  to?: string;
  screenId?: string;
  designId?: string;
}

/**
 * Dashboard roll-up surfaced at `/v1/analytics/dashboard`. Cached in Redis
 * for 30s per org so a busy dashboard doesn't hammer Postgres.
 */
export interface DashboardStats {
  totalScreens: number;
  onlineScreens: number;
  onlinePercent: number;
  playsToday: number;
  totalPlays7d: number;
  avgUptimePercent7d: number;
}
