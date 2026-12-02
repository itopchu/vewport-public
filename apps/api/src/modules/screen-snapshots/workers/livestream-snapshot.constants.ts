export const LIVESTREAM_SNAPSHOT_QUEUE = 'livestream-snapshot';

export interface LivestreamSnapshotJobData {
  screenId: string;
  organizationId: string;
  hlsUrl: string;
}

// 60 KB ceiling on the encoded frame (same as Phase A's commit cap).
// Frames over this are dropped — usually means the source resolution is
// wrong and we'd just be storing garbage.
export const LIVESTREAM_SNAPSHOT_MAX_BYTES = 60_000;

// Long edge of the JPEG output. Matches the player-side capture so
// dashboards render at a consistent size whether the screen is on
// design / playlist (player capture) or livestream (this worker).
export const LIVESTREAM_SNAPSHOT_LONG_EDGE = 480;

// Cadence — match the player's 60 s tick so a livestream screen
// refreshes at the same rate.
export const LIVESTREAM_SNAPSHOT_INTERVAL_MS = 60_000;

// Don't burn ffmpeg cycles on screens that haven't been seen recently —
// they're either dark or unpaired. Matches the staleness threshold the
// dashboard uses to decide whether the preview is "fresh".
export const LIVESTREAM_SNAPSHOT_LIVE_WINDOW_MS = 5 * 60 * 1000;

// ── Emergency-override activity signal (idle-load reduction, 2026-07-21) ──
// The scheduler's 60s tick used to hit Postgres unconditionally even though
// `emergency_override_url` is NULL fleet-wide at idle. A Redis key now marks
// "an override MAY be active"; while it is absent the tick skips the query.
// Written on every Screen save that carries a non-null override (see
// LivestreamSnapshotSignalService) and refreshed whenever the query still
// finds candidates, so it stays alive for the whole life of an override and
// lazily expires after the clear. Reads FAIL OPEN (Redis error ⇒ run the
// query) and every RECONCILE_EVERY_TICKS-th tick runs the real query anyway,
// so a lost signal degrades snapshot cadence to ≤10 min — never to zero.
export const LIVESTREAM_OVERRIDE_SIGNAL_KEY =
  'livestream-snapshot:override-active';

// Generous TTL — the signal is re-asserted by every override-bearing Screen
// save AND by every tick that finds candidates, so expiry only matters after
// the last override clears (the tick then goes quiet within the hour).
export const LIVESTREAM_OVERRIDE_SIGNAL_TTL_SECONDS = 3600;

// Re-SET throttle: an override-bearing screen is re-saved on every heartbeat;
// refreshing the key at most every 5 min keeps that path to ~zero Redis cost.
export const LIVESTREAM_OVERRIDE_SIGNAL_REFRESH_MIN_MS = 5 * 60 * 1000;

// Self-healing cadence: every Nth tick runs the real Postgres query even when
// the signal is absent, so a lost/never-written signal can't permanently
// disable emergency snapshots (worst-case activation latency 10 min).
export const LIVESTREAM_SNAPSHOT_RECONCILE_EVERY_TICKS = 10;

// Default BullMQ options. Two attempts is enough — HLS frame extract is
// idempotent; transient S3/network blips deserve one retry but not five.
export const LIVESTREAM_SNAPSHOT_JOB_OPTIONS = {
  attempts: 2,
  backoff: { type: 'fixed' as const, delay: 10_000 },
  removeOnComplete: { age: 86_400, count: 50 },
  removeOnFail: { age: 7 * 86_400, count: 200 },
} as const;
