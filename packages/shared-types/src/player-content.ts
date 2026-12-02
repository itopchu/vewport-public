import type { DesignData } from './design';
import type { ResolvedVideoWall } from './video-wall';
import type { ResolvedPlaylist } from './playlist';

/**
 * Payload the API emits on the `content:updated` Socket.IO event
 * (namespace `/screens`, room `screen:<id>`). Also used verbatim by
 * `PlayerApiService.getConfig` to hydrate `activeDesign`/`activePlaylist`
 * on bootstrap.
 *
 * Starting in Session 4.3 the payload is a discriminated union
 * (Decision #76): one of `{kind: 'design'}` or `{kind: 'playlist'}`.
 * Server enforces mutex assignment (Decision #77) so only one arm is
 * ever delivered per event.
 */
export type ScreenContentPayload =
  | DesignContentPayload
  | PlaylistContentPayload
  | LivestreamContentPayload
  | VideoWallContentPayload
  | SleepContentPayload;

export interface DesignContentPayload {
  kind: 'design';
  design: DesignData | null;
  designId: string | null;
  designName: string | null;
  assignedAt: string;
  reason: DesignContentReason;
}

export interface PlaylistContentPayload {
  kind: 'playlist';
  playlist: ResolvedPlaylist | null;
  playlistId: string | null;
  playlistName: string | null;
  assignedAt: string;
  reason: PlaylistContentReason;
}

export interface LivestreamContentPayload {
  kind: 'livestream';
  /**
   * The stream/embed URL the screen should show full-screen, or `null`
   * when the livestream was cleared (player falls back to placeholder).
   * HLS (`.m3u8`) → renderer video/HLS path; other URLs → sandboxed
   * iframe (YouTube/Vimeo/generic webpage).
   */
  url: string | null;
  /**
   * Emergency media takeover may request sound; normal signage livestreams stay
   * muted. When `true` AND the URL is a direct `<video>`/HLS source, the player
   * attempts UNMUTED playback (with a muted fallback if the browser still blocks
   * unmuted autoplay without a prior user gesture). Absent / `false` keeps the
   * historical hard-muted behaviour. The iframe (non-HLS embed) path is always
   * muted regardless of this flag.
   */
  withSound?: boolean;
  assignedAt: string;
  reason: LivestreamContentReason;
}

/**
 * Payload for a video-wall TILE device. The tile is a window onto a
 * multi-zone video-wall canvas: it renders the slice inside its `viewport`
 * rectangle, with each zone playing its own playlist. `videoWall` is `null`
 * when the tile's wall can no longer be resolved (the player falls back to
 * the placeholder).
 */
export interface VideoWallContentPayload {
  kind: 'videowall';
  videoWall: ResolvedVideoWall | null;
  assignedAt: string;
  reason: VideoWallContentReason;
}

/**
 * Schedule-driven screen sleep (Phase: power management). When an active
 * schedule window targets the screen/group with contentType `sleep`, the
 * resolver returns this and the player blanks the display (solid black, all
 * playback torn down, no network churn) until the window ends — at which point
 * the resolver re-emits the underlying playlist/content and the player rebuilds
 * it cleanly with no reload. No target asset; `reason` mirrors the others.
 */
export interface SleepContentPayload {
  kind: 'sleep';
  assignedAt: string;
  reason: SleepContentReason;
}

export type SleepContentReason = 'assigned' | 'unassigned';

export type VideoWallContentReason = 'assigned' | 'unassigned';

export type LivestreamContentReason = 'assigned' | 'unassigned';

export type DesignContentReason =
  | 'assigned'
  | 'unassigned'
  | 'design-updated';

export type PlaylistContentReason =
  | 'assigned'
  | 'unassigned'
  | 'playlist-updated'
  | 'playlist-item-reordered';

export type ScreenContentReason =
  | DesignContentReason
  | PlaylistContentReason
  | LivestreamContentReason
  | VideoWallContentReason
  | SleepContentReason;

/**
 * Where a screen's currently-resolved content comes from. Mirrors the
 * server resolver's priority chain.
 */
export type NowPlayingSource =
  | 'emergency-override'
  | 'schedule'
  | 'playlist'
  | 'design'
  | 'livestream'
  | 'videowall'
  | 'sleep'
  | 'none';

/**
 * Lightweight playback-position snapshot for the dashboard's "Now Playing"
 * card (`GET /v1/screens/:id/now-playing`). Describes what the screen is
 * resolved to play right now.
 *
 * NOTE on `currentItemIndex` / `advanceAt`: since the Sprint 4.1 playhead
 * heartbeat telemetry, `currentItemIndex` reflects the player-reported
 * position (server-fresh, up to65s old) whenever a fresh, correlatable
 * `playhead` is available; the playlist's first item remains the anchor
 * fallback (and `null` means unknown). `advanceAt` is still always `null` —
 * the player advances on its own timer.
 */
export interface ScreenNowPlaying {
  source: NowPlayingSource;
  /** The bound/active playlist, or null when the screen plays nothing or a non-playlist source. */
  playlistId: string | null;
  playlistName: string | null;
  /** Total items (pages) in the active playlist; 0 when not a playlist. */
  totalItems: number;
  /** Best-effort 0-based index of the current item, or null when unknown pre-realtime. */
  currentItemIndex: number | null;
  /** The Composition the current item plays, or null. */
  currentCompositionId: string | null;
  currentCompositionName: string | null;
  /** ISO timestamp the current item auto-advances, or null (unbounded / unknown pre-realtime). */
  advanceAt: string | null;
  /** When `source === 'emergency-override'`, the takeover URL; else null. */
  emergencyOverrideUrl: string | null;
  /** The active schedule that won (when `source === 'schedule'`), else null. */
  activeScheduleId: string | null;
  activeScheduleName: string | null;
  /**
   * Player-reported playback position (Sprint 4.1 heartbeat telemetry).
   * Null when the player never reported one, reported the explicit
   * tombstone (non-playlist content), the sample no longer matches the
   * resolved playlist, or the last heartbeat is older than ~2 beats.
   */
  playhead: {
    /** 0-based item index, validated against the resolved playlist. */
    itemIndex: number;
    /**
     * Seconds into the item at RESPONSE time, on the server clock — the
     * reported elapsed plus the sample's age since `reportedAt`, clamped at
     * a bounded `durationSec` (FX3b). Ready to render as-is; clients only
     * add time observed since they RECEIVED the response.
     */
    positionSec: number;
    /** The item's bounded duration, or null for an unbounded hold. */
    durationSec: number | null;
    /**
     * ISO — the server-stamped `screen.lastSeenAt` of the beat that carried
     * the sample (the sample's own `lastAdvanceAtMs` is player wall-clock).
     * Display/debug ONLY: clients must never compare it against their own
     * clock (skew would hide or distort the progress UI) — gate freshness
     * and extrapolate from the local response-receipt timestamp instead.
     */
    reportedAt: string;
  } | null;
}
