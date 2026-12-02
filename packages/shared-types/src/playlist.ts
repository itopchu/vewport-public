import type { ResolvedComposition } from './composition';
import { TransitionType } from './enums';

/**
 * Transition effects the player renderer animates. Every entry maps to a
 * real animation in `@vewport/renderer` (`transitions.ts`) — none fall back
 * to FADE. `TransitionType.NONE` (instant cut) is also renderer-backed but is
 * intentionally omitted here: it is the "no transition" sentinel, not a
 * selectable effect, so it stays out of operator transition pickers.
 */
export const SUPPORTED_TRANSITIONS = [
  TransitionType.FADE,
  TransitionType.DISSOLVE,
  TransitionType.SLIDE_LEFT,
  TransitionType.SLIDE_RIGHT,
  TransitionType.SLIDE_UP,
  TransitionType.SLIDE_DOWN,
  TransitionType.ZOOM_IN,
  TransitionType.ZOOM_OUT,
  TransitionType.WIPE_LEFT,
  TransitionType.WIPE_RIGHT,
  TransitionType.FLIP,
] as const;

export type SupportedTransition = (typeof SUPPORTED_TRANSITIONS)[number];

export interface TransitionConfig {
  type: TransitionType;
  durationMs: number;
}

export interface PlaylistDefaults {
  itemDurationSeconds: number;
  transition: TransitionConfig;
}

/**
 * How a playlist item decides when to advance to the next item.
 *
 *  - `'duration'`   — advance after `durationSeconds` (today's behaviour;
 *                      also what an item with `advance: null` does).
 *  - `'onEnd'`      — advance when the item's video fires `ended`. The
 *                      `durationSeconds` is retained as a SAFETY-NET timer so
 *                      a non-endable composition (image / design / embed —
 *                      which never fire `ended`) still moves on, and a
 *                      stalled / errored video can't freeze the channel.
 *  - `'replays'`    — advance after the video has played `replays` times
 *                      end-to-end. Safety net = `durationSeconds * replays`.
 *  - `'maxTimeOrReplays'` — run until EITHER `maxSeconds` elapses OR the video
 *                      has replayed `replays` times, whichever comes first.
 *
 * `onEnd` / `replays` / `maxTimeOrReplays` only make sense for a composition
 * that contains an endable VIDEO; the operator UI disables them otherwise. On
 * the player they always fall back to the duration safety-net timer when no
 * `ended` event ever arrives, so an accidental config on a non-video item
 * degrades gracefully to duration behaviour rather than holding forever.
 */
export type AdvanceMode =
  | 'duration'
  | 'onEnd'
  | 'replays'
  | 'maxTimeOrReplays';

/** All advance modes, for runtime validation / iteration (exhaustive). */
export const ADVANCE_MODES: readonly AdvanceMode[] = [
  'duration',
  'onEnd',
  'replays',
  'maxTimeOrReplays',
] as const;

/**
 * Per-item advance configuration. Stored on a PlaylistItem; `null` means
 * "no advance config → behave exactly as today (advance after the resolved
 * duration)". Each mode reads only the fields it needs:
 *
 *  - `duration`         → `durationSeconds`
 *  - `onEnd`            → `durationSeconds` (safety net)
 *  - `replays`          → `replays`
 *  - `maxTimeOrReplays` → `maxSeconds` + `replays`
 *
 * The fields not used by the chosen mode may be omitted. The API DTO
 * enforces which fields are required per mode.
 */
export interface PlaylistItemAdvance {
  mode: AdvanceMode;
  /** Seconds to hold (duration mode) or the safety-net timeout (onEnd). */
  durationSeconds?: number;
  /** Number of end-to-end video replays before advancing (replays / maxTimeOrReplays). */
  replays?: number;
  /** Max seconds before advancing regardless of replays (maxTimeOrReplays). */
  maxSeconds?: number;
}

export const DEFAULT_TRANSITION: TransitionConfig = {
  type: TransitionType.FADE,
  durationMs: 400,
};

export const DEFAULT_PLAYLIST_DEFAULTS: PlaylistDefaults = {
  itemDurationSeconds: 10,
  transition: DEFAULT_TRANSITION,
};

export interface Playlist {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  defaults: PlaylistDefaults;
  itemCount: number;
  totalDurationSeconds: number;
  /** True when seeded by first-run onboarding (badged "Sample" in the UI,
   *  excluded from storage usage, removable via "Clear samples"). */
  isSample: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlaylistItem {
  id: string;
  playlistId: string;
  /**
   * The Composition this item plays (the content unit since Phase 3 of
   * the composition redesign). Nullable only during the migration window
   * for not-yet-backfilled legacy rows; new items always carry it.
   */
  compositionId: string | null;
  position: number;
  durationSecondsOverride: number | null;
  transitionOverride: TransitionConfig | null;
  /**
   * When this item advances to the next. `null` ⇒ legacy behaviour
   * (advance after the resolved duration). See {@link PlaylistItemAdvance}.
   */
  advance: PlaylistItemAdvance | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlaylistWithItems extends Playlist {
  items: PlaylistItem[];
}

/** Resolved playlist item for the player — the item's Composition is
 * resolved (placements embedded) and fallbacks already computed
 * (duration = override ?? playlist defaults; transition = override ??
 * defaults.transition).
 *
 * Phase 4: a PlaylistItem's content unit is a Composition (Phase 3 moved
 * `PlaylistItem.designId` → `compositionId`). Each item therefore resolves
 * to a {@link ResolvedComposition} the player renders via its
 * CompositionRenderer — a legacy single-design item is wrapped in a
 * one-placement composition server-side, so the player sees a single
 * uniform shape. */
export interface ResolvedPlaylistItem {
  id: string;
  compositionId: string;
  composition: ResolvedComposition;
  /** Seconds to hold this item, or `null` for an unbounded item —
   *  "hold until the program changes" (a livestream / play-until-
   *  replaced design has no inherent end). The player schedules no
   *  auto-advance for a null/≤0 duration; the next schedule or
   *  playlist edit moves it on. */
  durationSeconds: number | null;
  transition: TransitionConfig;
  /**
   * The item's advance configuration, or `null` for legacy duration-only
   * behaviour. RESOLVER INVARIANT: even in `onEnd` / `replays` /
   * `maxTimeOrReplays` mode, `durationSeconds` above is ALWAYS populated
   * (override ?? playlist default) so the runner always has a safety-net
   * timer — a non-endable composition (image / design / embed) or a
   * stalled video never freezes the channel. The runner reads `advance`
   * to decide which timer/counter machinery to arm and reads
   * `durationSeconds` for the safety net.
   */
  advance: PlaylistItemAdvance | null;
}

export interface ResolvedPlaylist {
  id: string;
  name: string;
  defaults: PlaylistDefaults;
  items: ResolvedPlaylistItem[];
  /**
   * Global-clock anchor (ms since the Unix epoch) for deterministic, fleet-wide
   * playback alignment — the playlist's immutable `createdAt`. Every screen
   * computes the same current item + in-item offset from this anchor (via
   * `playlistPositionAt`), so two screens on the same playlist stay phase-aligned
   * and a late-joiner resumes at the current position instead of restarting at
   * item 0. `null`/absent → the player free-runs from item 0 (legacy behaviour,
   * and the fallback whenever the playlist can't be globally positioned).
   */
  syncEpochMs?: number | null;
}
