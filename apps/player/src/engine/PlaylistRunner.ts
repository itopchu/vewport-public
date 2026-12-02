import type {
  PlaylistItemAdvance,
  ResolvedPlaylist,
  ResolvedPlaylistItem,
} from '@vewport/shared-types';
import { TransitionType, playlistPositionAt } from '@vewport/shared-types';
import {
  isAutoplayBlockedError,
  runTransition,
  type RenderOptions,
} from '@vewport/renderer';
import {
  CompositionRenderer,
  type CompositionScreenResolution,
} from './CompositionRenderer';
import { MediaPrefetcher } from './MediaPrefetcher';
import { logger } from '../utils/logger';

/**
 * Sequences a `ResolvedPlaylist` on the player: renders item N, waits
 * `durationSeconds`, runs the configured transition, renders item N+1.
 * Uses `setTimeout` (not `setInterval`) to avoid timer drift across
 * long plays. When the playlist carries a shared `syncEpochMs` (bound via
 * {@link setSyncEpoch}), each advance is instead armed on the shared epoch
 * grid — see {@link computeGridArmMs} — so same-playlist screens stay
 * boundary-aligned indefinitely; without an epoch the free-run behaviour is
 * byte-identical to before.
 *
 * Reconciliation: `apply(next)` keeps the currently-playing item mounted
 * if its id is still in the next items array; otherwise advances
 * immediately. Default-setting changes take effect on the *next* cut,
 * not mid-item. Exception (Sprint 4.5 W5): when the kept item's own
 * composition BYTES changed — a rotated presign or a live edit of the
 * on-screen item — the same index is re-committed in place so the fresh
 * bytes reach the visible layer, preserving the item's elapsed phase.
 *
 * Phase 4: each item resolves to a {@link ResolvedComposition}; the runner
 * renders it through a {@link CompositionRenderer} (one per item layer)
 * instead of a single design. The layer/crossfade/advance/reconcile logic
 * is unchanged — only the per-item render swapped.
 */
export interface PlaylistRunnerOptions {
  mount: HTMLElement;
  getRenderOptions?: () => Partial<RenderOptions>;
  /**
   * Physical pixel size the composition canvas is scaled to. When omitted,
   * the runner measures the item layer's own box (it fills the mount via
   * `inset: 0`), which is correct both at top-level (mount = whole screen)
   * and per-zone (mount = the zone rectangle).
   */
  getScreenResolution?: () => CompositionScreenResolution;
  /**
   * Live estimate of the server-clock offset in ms (serverTime − localTime),
   * read at every epoch-grid arm so a drifting local clock never accumulates
   * into playback phase error. Defaults to 0 (no offset known) — a runner
   * without a sync epoch never reads it.
   */
  getClockOffsetMs?: () => number;
  /**
   * Live "the screen is offline" signal (the caller's socket-lifecycle
   * state — e.g. ContentRenderer's offline flag). Read before each
   * next-item media prefetch so a disconnected screen never burns its link
   * on warm-ups; `navigator.onLine` is additionally checked inside the
   * prefetcher. Defaults to "never offline". Playback/timer logic never
   * reads this.
   */
  isOffline?: () => boolean;
  /**
   * Modes 18/19 — the CURRENT item's primary asset is dead (a 404'd image, a
   * video that will not decode), so the slot is painting nothing. Called with
   * `true` the first time a commit reports such a failure and with `false` on
   * every subsequent commit, so the caller can paint a designed placeholder
   * behind the slot while the hole exists. Optional; wall zone runners omit it
   * (a zone-sized card would be noise) and still get the skip behaviour.
   */
  onAssetGap?: (gap: boolean) => void;
}

/**
 * Floor for an epoch-grid advance arm. A boundary that computes closer than
 * this is deferred by up to this much rather than firing a near-zero timer;
 * the NEXT arm recomputes from the live grid and absorbs the overshoot, so
 * the clamp can never accumulate.
 */
const MIN_GRID_ARM_MS = 250;
/**
 * Clock-offset shift below this is measurement noise — never act on it
 * (mirrors the video wall's ignore band).
 */
const CLOCK_SHIFT_IGNORE_MS = 100;
/**
 * Clock-offset shift beyond this re-aligns the runner immediately. Between
 * the two bands the runner "rides": each grid arm already reads the live
 * offset, so a moderate shift is absorbed at the next item boundary without
 * mid-item churn (mirrors the video wall's ride band).
 */
const CLOCK_SHIFT_REALIGN_MS = 500;
/** Crossfade applied when a clock-jump realign lands on a different item. */
const SYNC_CROSSFADE_MS = 250;
/**
 * ADVANCE SAFETY (modes 18/19). Rolling window over which asset-failure
 * skips are counted. A skip burst older than this is forgotten, so a screen
 * that has been playing healthily for a minute gets a fresh budget and can
 * skip past a newly-broken asset — while a playlist whose items ALL fail
 * cannot spin: it burns at most {@link assetSkipBudget} instant skips, then
 * falls back to normal timer cadence until the window elapses.
 */
const ASSET_SKIP_WINDOW_MS = 60_000;

/**
 * Outcome of a grid-arm computation ({@link PlaylistRunner.computeGridArmMs}):
 * either arm the advance timer for `delayMs`, or converge NOW by seeking to
 * the grid-current item (`index`, already `offsetMs` into its slot) through
 * the runner's own transition path — used when a timer stall left playback
 * more than one slot out of phase and holding would freeze the screen.
 */
type GridArm =
  | { readonly kind: 'timer'; readonly delayMs: number }
  | { readonly kind: 'seek'; readonly index: number; readonly offsetMs: number };

/**
 * Point-in-time view of the runner's playhead (Sprint 4.1). Read by the
 * PlayerEngine on every heartbeat: shipped as telemetry inside the beat's
 * free-form `deviceInfo` bag AND fed to the playback watchdog's stall check.
 * Pure introspection — building it never mutates playback state.
 */
export interface PlaylistPlayheadSnapshot {
  /** Id of the item currently on screen, or null before the first commit. */
  itemId: string | null;
  /** Index of the current item within the live playlist. */
  index: number;
  /** Total items in the live playlist. */
  itemCount: number;
  /** Wall-clock ms at which the current item committed (the last advance). */
  startedAtMs: number | null;
  /** Ms elapsed since the current item committed, or null pre-commit. */
  elapsedMs: number | null;
  /**
   * The current item's bounded duration in ms, or null when the item is
   * unbounded (livestream / play-until-replaced) and legitimately holds
   * forever with no advance timer armed.
   */
  durationMs: number | null;
  /**
   * True when the item advances on a timer (`advance` null / `'duration'`).
   * End-based modes (`onEnd` / `replays` / `maxTimeOrReplays`) advance on
   * non-deterministic video `ended` events, so elapsed-vs-duration is not a
   * stall signal for them.
   */
  timerDriven: boolean;
  /**
   * Sprint 4.5 (W3) — true while a commit has been INITIATED but has not
   * landed yet (the mount/transition is in flight). During normal playback
   * this flickers true for the milliseconds a transition takes and the
   * committed `itemId` fields above stay authoritative; the field matters
   * when `itemId` is null — the FIRST commit never landed, which without
   * this flag is indistinguishable from idle: a wedge during the initial
   * mount would leave the screen black forever while heartbeating ONLINE.
   */
  mounting: boolean;
  /**
   * Wall-clock ms at which the oldest still-pending commit was initiated,
   * or null when no commit is in flight. Earliest-initiation wins across
   * superseding play runs, so it measures "how long has the screen had no
   * committed frame" — the watchdog's mounting-stall observation anchor.
   */
  mountingStartedAtMs: number | null;
}

export class PlaylistRunner {
  private readonly mount: HTMLElement;
  private readonly getRenderOptions: () => Partial<RenderOptions>;
  private readonly getScreenResolution:
    | (() => CompositionScreenResolution)
    | null;
  private readonly getClockOffsetMs: () => number;
  private readonly onAssetGap: ((gap: boolean) => void) | null;

  private playlist: ResolvedPlaylist | null = null;
  private currentIndex = 0;
  private currentItemId: string | null = null;
  private currentRenderer: CompositionRenderer | null = null;
  private currentLayer: HTMLElement | null = null;
  private advanceTimer: number | null = null;
  private disposed = false;
  private transitioning = false;
  /**
   * Wall-clock instant (ms, `Date.now()`) at which the currently-mounted
   * item began playing. Used by clock-sync to compute how far into the
   * current item this screen is, so a `videowall:tick` can decide whether
   * the zone has drifted from the shared timeline. `null` before the first
   * item commits.
   */
  private currentItemStartedAtMs: number | null = null;
  /**
   * Sprint 4.5 (W3) — wall-clock instant the oldest still-pending commit was
   * initiated (`playItemAt` entered), cleared when a commit LANDS (and on
   * dispose). While non-null, a commit is in flight; before the FIRST commit
   * this is the only evidence the runner isn't idle, which the playhead
   * snapshot exposes so the engine's watchdog can see a wedged initial mount
   * (transition promise that never settles → black screen, healthy
   * heartbeat). Earliest initiation wins: a superseding play run keeps the
   * original anchor so the observed blind-spot time is never reset by
   * playlist edits landing on top of the wedge.
   */
  private mountingStartedAtMs: number | null = null;
  /**
   * Sprint 4.5 (W5) — byte-identity of the composition the CURRENTLY
   * COMMITTED layer was rendered from (`JSON.stringify(item.composition)`,
   * captured at commit). The reconcile branch of {@link apply} compares the
   * incoming playlist's same-id item against this: identical bytes keep the
   * live layer verbatim (the zero-re-render skip), while different bytes —
   * a rotated presign after a long offline stretch, or a live edit of the
   * on-screen item — re-commit the same index in place so the fresh URLs
   * reach the VISIBLE layer instead of only future mounts.
   */
  private currentItemCompositionKey: string | null = null;
  /**
   * PLAYLIST ADVANCE CONDITIONS: how many times the current item's video has
   * fired `ended` since it committed. Read by the `replays` /
   * `maxTimeOrReplays` machinery; reset to 0 in `playItemAt` on every commit.
   * A stale `ended` from a torn-down item is rejected by the play-generation
   * guard before it ever reaches this counter.
   */
  private endedCount = 0;
  /**
   * The index a clock-synced caller wants playback to start at on the very
   * first `apply()` (computed from the shared epoch). `null` means "start
   * at 0" — the unsynced default. Consumed once, on the initial mount.
   */
  private pendingStartIndex: number | null = null;
  /**
   * Companion to {@link pendingStartIndex}: how many ms INTO the seeded start
   * item this screen already is, per the shared epoch. Back-dates the first
   * item's notional start and shortens its advance timer so a late-joiner
   * advances on the SAME global grid as its peers. Consumed once, on mount.
   */
  private pendingStartOffsetMs: number | null = null;
  /**
   * Shared wall-clock anchor of the CURRENT playlist (`playlist.syncEpochMs`),
   * kept in lockstep by the caller via {@link setSyncEpoch} on every apply.
   * When set (and the playlist is deterministic — every item bounded), each
   * advance timer is armed on the epoch grid: the remainder of the current
   * item per `playlistPositionAt(items, epoch, now + clockOffset)` instead of
   * a relative full duration. Late fires, transition time, and timer jitter
   * therefore shorten the NEXT arm rather than accumulating, so same-playlist
   * screens stay boundary-aligned indefinitely. `null` → legacy free-run,
   * byte-identical to pre-grid behaviour.
   */
  private syncEpochMs: number | null = null;
  /**
   * The clock offset (ms) the last epoch-grid arm / realign was computed
   * with. Item 2.2 compares the live filtered offset against this: a shift
   * beyond {@link CLOCK_SHIFT_REALIGN_MS} mid-item re-aligns immediately;
   * smaller shifts ride until the next boundary arm absorbs them. `null`
   * until the first grid arm.
   */
  private lastSyncClockOffsetMs: number | null = null;
  /**
   * Re-entrancy guard. `playItemAt` awaits the (async) transition, but
   * `apply()` is called synchronously by ContentRenderer on every socket
   * `content:updated` / `config:updated`. If a playlist edit that drops
   * the on-screen item lands mid-transition, `apply()` starts a second
   * `playItemAt` while the first is still awaiting — they then both
   * commit, disposing each other's handle and leaving an orphaned
   * `playlist-item` layer in the mount that nothing ever removes (a DOM
   * leak that accumulates on a 24/7 screen). Every play-initiation bumps
   * this; a run whose generation is stale at the post-transition
   * checkpoint tears down only what it built and never commits.
   */
  private playGeneration = 0;
  /**
   * NEXT-ITEM MEDIA PREFETCH (Stabilization 3.2). After an item COMMITS,
   * the NEXT item's media URLs are fetched so they land in the service
   * worker's runtime caches while the current item plays — the advance-time
   * request is then a disk hit instead of a first-loop-pass late decode.
   * Strictly one item ahead; aborted at every play initiation and on
   * dispose; entirely orthogonal to the advance-timer machinery.
   */
  private readonly prefetcher: MediaPrefetcher;
  /**
   * ADVANCE SAFETY (modes 18/19) — the play generation whose commit has
   * already reported a dead asset. One skip per commit: a multi-placement
   * item whose image AND video both 404 must move the playlist exactly once,
   * never once per broken placement.
   */
  private assetFailedGen: number | null = null;
  /**
   * ADVANCE SAFETY (modes 18/19) — a skip that was decided BEFORE its commit
   * landed and must be taken by the commit tail instead.
   *
   * A dead asset almost always errors while the mount transition is still in
   * flight (the `<img>`/`<video>` is built synchronously inside
   * `renderer.apply()`, which runs before `playItemAt` awaits the transition).
   * Skipping from there is not possible directly: `scheduleAdvance()` at
   * commit clears `advanceTimer`, so any advance armed mid-transition would be
   * silently clobbered and the dead slot would hold for its full dwell — the
   * exact failure this fix exists to remove.
   */
  private pendingAssetSkipGen: number | null = null;
  /** Asset-failure skips taken inside the current {@link ASSET_SKIP_WINDOW_MS}. */
  private assetSkips = 0;
  /** `Date.now()` of the most recent asset-failure skip; 0 before the first. */
  private lastAssetSkipAtMs = 0;
  /** True while the caller has been told the slot is showing a hole. */
  private assetGapActive = false;

  constructor(options: PlaylistRunnerOptions) {
    this.mount = options.mount;
    this.getRenderOptions = options.getRenderOptions ?? ((): Partial<RenderOptions> => ({}));
    this.getScreenResolution = options.getScreenResolution ?? null;
    this.getClockOffsetMs = options.getClockOffsetMs ?? ((): number => 0);
    this.onAssetGap = options.onAssetGap ?? null;
    this.prefetcher = new MediaPrefetcher({ isOffline: options.isOffline });
    this.mount.style.position = this.mount.style.position || 'relative';
  }

  /**
   * Bind (or clear) the shared epoch grid for the CURRENT playlist. The
   * caller passes `playlist.syncEpochMs ?? null` on EVERY apply — including
   * reconciles — so a playlist swap can never leave a stale anchor arming
   * advances against another playlist's grid. Unlike the one-shot
   * `setInitialIndex`/`setInitialOffset` seeds, the epoch persists: every
   * subsequent advance re-arms on it.
   */
  setSyncEpoch(epochMs: number | null): void {
    if (this.disposed) return;
    this.syncEpochMs =
      typeof epochMs === 'number' && Number.isFinite(epochMs) ? epochMs : null;
  }

  /**
   * Clock-sync seed. When a video wall carries a shared `syncEpochMs`, the
   * VideoWallRenderer computes which item should be on-screen right now and
   * calls this BEFORE `apply()` so the very first mount lands on the synced
   * item rather than item 0. A no-op once playback has started (the live
   * `videowall:tick` stream drives corrections from there via `seekTo`).
   */
  setInitialIndex(index: number): void {
    if (this.disposed) return;
    if (!Number.isFinite(index)) return;
    this.pendingStartIndex = index;
  }

  /**
   * Clock-sync seed companion to {@link setInitialIndex}: how far INTO the
   * seeded start item playback already is (ms, from the shared epoch). The
   * first mounted item's notional start is back-dated by this and its advance
   * timer shortened to match, so a late-joining screen re-aligns to its peers'
   * global advance grid rather than holding the item for its full duration.
   * No-op once playback has started.
   */
  setInitialOffset(offsetMs: number): void {
    if (this.disposed) return;
    if (!Number.isFinite(offsetMs) || offsetMs < 0) return;
    this.pendingStartOffsetMs = offsetMs;
  }

  /** Mount or reconcile the given playlist. */
  apply(playlist: ResolvedPlaylist): void {
    if (this.disposed) return;
    const prev = this.playlist;
    this.playlist = playlist;

    if (playlist.items.length === 0) {
      this.dispose();
      return;
    }

    // If we were already playing and the current item is still present,
    // keep it mounted; the next cut will pick up the new sequence.
    if (prev && this.currentItemId) {
      const stillPresent = playlist.items.some(
        (item) => item.id === this.currentItemId,
      );
      if (stillPresent) {
        // Re-point currentIndex at the new position of the item.
        this.currentIndex = playlist.items.findIndex(
          (item) => item.id === this.currentItemId,
        );
        // Detached-layer safety net (Sprint 4.4). If a caller wiped the mount
        // before this reconcile (ContentRenderer used to clear
        // `contentRoot.innerHTML` ahead of EVERY apply), the kept
        // `currentLayer` would be a detached node — on-screen state: black —
        // until the next advance. Re-attach the SAME instance rather than
        // re-mounting (no rebuild, no flash). The root fix is that
        // ContentRenderer no longer wipes ahead of a reconcile at all, so
        // this is normally a no-op; it exists so no future caller can
        // reintroduce the black screen.
        if (
          this.currentLayer !== null &&
          this.currentLayer.parentElement !== this.mount
        ) {
          this.mount.appendChild(this.currentLayer);
          // Sprint 4.5 (W6a): a detached <video> is paused by the browser,
          // so a bare re-append trades the black screen for a frozen frame.
          // Best-effort resume every video in the recovered layer — a
          // rejected play() (autoplay policy, jsdom stub) is swallowed; the
          // advance timer machinery was never touched and still cuts on
          // schedule either way.
          this.resumeLayerVideos(this.currentLayer);
        }
        // Sprint 4.5 (W5) — rotation-only refresh must reach the VISIBLE
        // layer. This reconcile keeps the live layer verbatim, which is
        // exactly right while the mounted item's composition bytes are
        // unchanged — but after a long offline stretch (presigns in the DOM
        // expired, SW cache evicted) the forced URL-rotation refresh lands
        // here with fresh signed URLs that would otherwise reach only FUTURE
        // mounts, leaving the visible slot broken until its own advance.
        // When the same-id item's composition bytes differ from what the
        // committed layer was rendered from (URL rotation — or equally a
        // live edit of the on-screen item), re-commit the SAME index in
        // place through the runner's own seek machinery: the item keeps its
        // elapsed phase (initialOffsetMs back-dates the notional start, so
        // grid/timer arms are unchanged) and a short crossfade swaps in the
        // layer that carries the fresh URLs. Byte-identical bytes keep the
        // zero-re-render skip untouched.
        const incomingItem = playlist.items[this.currentIndex]!;
        const incomingKey = JSON.stringify(incomingItem.composition);
        if (
          this.currentItemCompositionKey !== null &&
          incomingKey !== this.currentItemCompositionKey
        ) {
          this.seekTo(this.currentIndex, {
            crossfade: SYNC_CROSSFADE_MS,
            initialOffsetMs: this.getItemElapsedMs() ?? 0,
          });
          return;
        }
        // The edit may have changed WHICH item comes next — re-arm the
        // one-ahead warm-up for the new neighbour so the upcoming cut is a
        // cache hit, not a cold fetch. prefetch() aborts the stale in-flight
        // batch internally; a same-neighbour re-arm just re-warms URLs the
        // SW already holds. The in-flight advance timer is untouched.
        this.prefetchNextItem(
          this.currentIndex,
          playlist.items[this.currentIndex]!,
        );
        return;
      }

      // The on-screen item was removed from the playlist. A signage
      // wall is a channel: the program can change but the stream must
      // never visibly restart. Continue from the slot the deleted item
      // vacated (the following item now occupies it) instead of
      // snapping back to item 0. Crossfade from the current layer so
      // the cut is graceful rather than abrupt.
      const resumeIndex = Math.min(
        this.currentIndex,
        playlist.items.length - 1,
      );
      this.currentIndex = resumeIndex;
      const gen = ++this.playGeneration;
      void this.playItemAt(resumeIndex, this.currentLayer, gen);
      return;
    }

    // Initial mount. A clock-synced caller may have seeded a start index (and
    // an in-item offset) via setInitialIndex()/setInitialOffset(); consume them
    // once (clamped) so the first frame is aligned with its peers and the first
    // advance lands on the shared global grid, then fall back to 0 forever after.
    const seeded = this.pendingStartIndex;
    this.pendingStartIndex = null;
    const seededOffsetMs = this.pendingStartOffsetMs;
    this.pendingStartOffsetMs = null;
    const startIndex =
      seeded !== null
        ? ((seeded % playlist.items.length) + playlist.items.length) %
          playlist.items.length
        : 0;
    this.currentIndex = startIndex;
    const gen = ++this.playGeneration;
    void this.playItemAt(startIndex, null, gen, undefined, seededOffsetMs ?? 0);
  }

  dispose(): void {
    // Drop any asset-gap backdrop the caller is holding for us BEFORE the
    // disposed latch, so a torn-down runner never leaves a placeholder behind
    // for the next content to paint under.
    this.emitAssetGap(false);
    this.pendingAssetSkipGen = null;
    this.disposed = true;
    // A torn-down runner must not keep warming media in the background.
    this.prefetcher.abort();
    // Invalidate any in-flight playItemAt so its post-transition
    // checkpoint bails instead of committing into a disposed runner.
    this.playGeneration += 1;
    if (this.advanceTimer !== null) {
      window.clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
    if (this.currentRenderer) {
      try {
        this.currentRenderer.dispose();
      } catch {
        // ignore
      }
      this.currentRenderer = null;
    }
    if (this.currentLayer && this.currentLayer.parentElement === this.mount) {
      this.mount.removeChild(this.currentLayer);
    }
    this.currentLayer = null;
    this.currentItemId = null;
    this.currentItemStartedAtMs = null;
    this.currentItemCompositionKey = null;
    this.mountingStartedAtMs = null;
    this.playlist = null;
  }

  /** Test-only: introspect the active item id. */
  getCurrentItemId(): string | null {
    return this.currentItemId;
  }

  /** Test-only: current index into `playlist.items`. */
  getCurrentIndex(): number {
    return this.currentIndex;
  }

  /**
   * Milliseconds elapsed since the currently-mounted item began playing, or
   * `null` if nothing is on screen yet. Clock-sync uses this to estimate how
   * far into its item this zone is and compare against the server's tick.
   */
  getItemElapsedMs(): number | null {
    if (this.currentItemStartedAtMs === null) return null;
    return Math.max(0, Date.now() - this.currentItemStartedAtMs);
  }

  /**
   * Playback-watchdog introspection (Sprint 4.1): where the playhead is right
   * now, plus enough item metadata (bounded duration, advance mode, playlist
   * size) for the caller to decide whether "no advance for a long time" is a
   * wedge or by design (unbounded / end-based items hold legitimately).
   * Returns null when nothing is mounted (disposed / no playlist) so idle
   * states can never be judged stalled.
   */
  getPlayheadSnapshot(): PlaylistPlayheadSnapshot | null {
    if (this.disposed || !this.playlist || this.playlist.items.length === 0) {
      return null;
    }
    const len = this.playlist.items.length;
    const index = ((this.currentIndex % len) + len) % len;
    const item = this.playlist.items[index] ?? null;
    const secs = item?.durationSeconds ?? null;
    const advance = item?.advance ?? null;
    return {
      itemId: this.currentItemId,
      index,
      itemCount: len,
      startedAtMs: this.currentItemStartedAtMs,
      elapsedMs: this.getItemElapsedMs(),
      durationMs: secs !== null && secs > 0 ? secs * 1000 : null,
      timerDriven: advance === null || advance.mode === 'duration',
      mounting: this.mountingStartedAtMs !== null,
      mountingStartedAtMs: this.mountingStartedAtMs,
    };
  }

  /**
   * Clock-sync correction. Jump playback to `index` (clamped into the
   * playlist) and reschedule the auto-advance from that item's start. Reuses
   * the same generation-guard / crossfade machinery as a normal advance so a
   * burst of rapid ticks can never leave an orphaned layer or stack timers.
   *
   * Idempotent under repeated calls and a no-op when nothing has changed
   * worth correcting — the caller (VideoWallRenderer) only invokes this once
   * it has decided the zone has drifted past tolerance.
   *
   * `initialOffsetMs` back-dates the sought item's notional start (playback
   * is already that far into it on the shared timeline), so a corrective
   * seek leaves the same `currentItemStartedAtMs` bookkeeping as the
   * same-item realign path. Omitted (wall zone runners) → 0, unchanged.
   */
  seekTo(
    index: number,
    opts?: { crossfade?: number; initialOffsetMs?: number },
  ): void {
    if (this.disposed || !this.playlist || this.playlist.items.length === 0) {
      return;
    }
    if (!Number.isFinite(index)) return;
    const len = this.playlist.items.length;
    const target = ((Math.trunc(index) % len) + len) % len;

    // Cancel any pending advance — the new item reschedules its own.
    if (this.advanceTimer !== null) {
      window.clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }

    // Crossfade from the current layer so the correction is graceful rather
    // than a hard cut. `playItemAt` builds the incoming layer, runs the
    // transition against `outgoing`, then disposes the outgoing renderer.
    const crossfade = opts?.crossfade;
    const outgoing = this.currentLayer;
    const gen = ++this.playGeneration;
    void this.playItemAt(target, outgoing, gen, crossfade, opts?.initialOffsetMs ?? 0);
  }

  private async playItemAt(
    index: number,
    outgoing: HTMLElement | null,
    gen: number,
    crossfadeMs?: number,
    initialOffsetMs = 0,
  ): Promise<void> {
    if (this.disposed || !this.playlist) return;
    if (this.playlist.items.length === 0) return;
    // Sprint 4.5 (W3) — a commit is now in flight. Earliest initiation wins
    // (`??=`-style guard): a superseding run keeps the original anchor so
    // the playhead snapshot's mounting window measures the full time the
    // screen has had no committed frame. Cleared only when a commit lands
    // (below) or on dispose.
    if (this.mountingStartedAtMs === null) {
      this.mountingStartedAtMs = Date.now();
    }
    // A new play run supersedes any in-flight next-item warm-up: from this
    // instant the incoming item's REAL media fetches own the bandwidth. The
    // commit tail below re-arms the prefetcher for the new next item.
    this.prefetcher.abort();
    const safeIndex = index % this.playlist.items.length;
    const item = this.playlist.items[safeIndex]!;

    // PLAYLIST ADVANCE CONDITIONS: an end-based advance mode forces the
    // item's video to NOT loop (so it fires `ended`) and routes that event to
    // this runner. `advance: null` or 'duration' mode keeps today's looping
    // behaviour and never wires the callback. The callback is generation-
    // guarded: a stale `ended` from a torn-down item (gen mismatch) is
    // ignored so it can never advance the live one.
    const endBased = this.isEndBased(item.advance);
    const layer = this.buildLayer();
    const renderer = new CompositionRenderer({
      mount: layer,
      getRenderOptions: this.getRenderOptions,
      forceNoLoop: endBased,
      onItemMediaEnded: endBased
        ? (): void => this.handleMediaEnded(item, gen)
        : undefined,
      // Modes 18/19: a dead asset used to leave the slot invisible for the
      // item's FULL dwell (nothing painted, no advance). Route it here so the
      // runner can skip past it and flag the hole. Generation-guarded inside.
      onAssetError: (placementId: string, error: unknown): void =>
        this.handleItemAssetError(item, gen, placementId, error),
    });
    renderer.apply(item.composition, this.resolveScreenResolution(layer, item));

    // A clock-sync seek can override the item's own transition with a short
    // fixed crossfade so resyncs feel like a smooth nudge rather than the
    // item's (possibly hard-cut) configured transition.
    const transition =
      crossfadeMs !== undefined && crossfadeMs > 0
        ? { ...item.transition, type: TransitionType.FADE, durationMs: crossfadeMs }
        : item.transition;

    this.transitioning = true;
    try {
      await runTransition(outgoing, layer, transition);
    } catch {
      // transitions run best-effort
    }
    this.transitioning = false;

    // Superseded while transitioning (a playlist edit dropped the
    // on-screen item, or dispose() ran). The latest run owns the screen
    // — tear down only what THIS run built and bail without committing
    // or scheduling, so no orphan layer is left behind.
    if (this.disposed || gen !== this.playGeneration) {
      try {
        renderer.dispose();
      } catch {
        // ignore
      }
      if (layer.parentElement === this.mount) {
        this.mount.removeChild(layer);
      }
      return;
    }

    // Dispose the outgoing layer's renderer after the transition.
    if (outgoing !== null && outgoing !== layer) {
      if (this.currentRenderer) {
        try {
          this.currentRenderer.dispose();
        } catch {
          // ignore
        }
      }
      if (outgoing.parentElement === this.mount) {
        this.mount.removeChild(outgoing);
      }
    }

    this.currentRenderer = renderer;
    this.currentLayer = layer;
    this.currentItemId = item.id;
    this.currentIndex = safeIndex;
    // Clock-sync seed: back-date the notional start so this screen's advance
    // grid matches peers that mounted at a different real time. `initialOffsetMs`
    // is 0 for a normal mount / advance / seek.
    this.currentItemStartedAtMs = Date.now() - Math.max(0, initialOffsetMs);
    // Commit landed: the mounting window closes and the byte-identity of
    // what is NOW visible is captured for the reconcile comparison (W5).
    this.mountingStartedAtMs = null;
    this.currentItemCompositionKey = JSON.stringify(item.composition);
    // Fresh item committed: reset the replay counter so a previous item's
    // `ended` count can never leak into this one's advance decision.
    this.endedCount = 0;
    // A new slot is on screen, so any hole the previous one was showing is
    // gone — UNLESS this very commit already reported a dead asset (the
    // mount-time race: the asset errors while the transition is still in
    // flight), in which case the slot that just landed IS the hole.
    if (this.assetFailedGen !== gen) {
      this.emitAssetGap(false);
    }

    // Schedule the next advance (mode-aware: timer / safety-net / counter).
    this.scheduleAdvance(item, gen, initialOffsetMs);

    // MODES 18/19 — a dead asset was detected during this item's mount. Take
    // the skip HERE, after scheduleAdvance: arming it any earlier would have
    // been clobbered by the scheduleAdvance() call above. The skip bumps the
    // play generation, so the prefetch below is correctly skipped too — the
    // new run re-arms it for its own neighbour.
    if (this.pendingAssetSkipGen === gen) {
      this.pendingAssetSkipGen = null;
      this.commitAssetSkip();
      return;
    }

    // NEXT-ITEM MEDIA PREFETCH (Stabilization 3.2) — commit tail. Warm the
    // upcoming item's media into the SW runtime caches while this one plays.
    // Guarded on the generation because scheduleAdvance may itself initiate
    // a corrective grid seek (a new play run that bumped the generation and
    // aborted the prefetcher); only the still-live commit prefetches — the
    // seek's own commit will re-arm for ITS next item. Timer logic above is
    // untouched: prefetch is fire-and-forget and schedules nothing.
    if (gen === this.playGeneration) {
      this.prefetchNextItem(safeIndex, item);
    }
  }

  /**
   * Warm the media of the item AFTER `currentIndex` — strictly one ahead.
   * A single-item playlist (or a wrap onto the same item) never prefetches:
   * the currently-playing item's own URLs are already streaming, and the
   * current item's URL set is additionally excluded inside the prefetcher
   * so shared assets between neighbours are not re-fetched either.
   */
  private prefetchNextItem(
    currentIndex: number,
    currentItem: ResolvedPlaylistItem,
  ): void {
    if (!this.playlist) return;
    const items = this.playlist.items;
    if (items.length < 2) return; // next === current — nothing to warm
    const next = items[(currentIndex + 1) % items.length]!;
    if (next.id === currentItem.id) return;
    this.prefetcher.prefetch(next.composition, currentItem.composition);
  }

  /**
   * Whether an advance config relies on a video `ended` event (and so must
   * force the video's loop off + wire the runner's `ended` handler).
   * `null` / `'duration'` are timer-only and return false.
   */
  private isEndBased(advance: PlaylistItemAdvance | null): boolean {
    if (!advance) return false;
    return (
      advance.mode === 'onEnd' ||
      advance.mode === 'replays' ||
      advance.mode === 'maxTimeOrReplays'
    );
  }

  /**
   * PLAYLIST ADVANCE CONDITIONS state machine. Keyed on `item.advance`:
   *
   *  - `'duration'` or `advance == null` (LEGACY): a single
   *    `setTimeout(durationSeconds)` — UNCHANGED from before this feature. A
   *    null / ≤0 duration holds forever (livestream / play-until-replaced).
   *  - `'onEnd'`: arm the `durationSeconds` timer as a SAFETY NET (so a
   *    non-endable composition — image / design / embed — or a stalled video
   *    still advances); the video's `ended` (loop forced off) clears the
   *    timer and advances first when it arrives.
   *  - `'replays'`: count `ended`s; advance after N; the video re-plays each
   *    time (loop off ⇒ we replay it manually). Safety net =
   *    `durationSeconds` (resolver already set it to base × N).
   *  - `'maxTimeOrReplays'`: arm BOTH a `maxSeconds` timer (the resolved
   *    `durationSeconds`) and the replay counter; whichever fires first
   *    advances and the other is cleared.
   *
   * `gen` is the play generation at commit; the safety-net/timer callbacks
   * re-check it via `advance()` (which is itself generation-safe) so a stale
   * timer from a superseded item can't move the live one. The `ended`-driven
   * paths are guarded upstream in `handleMediaEnded`.
   */
  private scheduleAdvance(
    item: ResolvedPlaylistItem,
    gen: number,
    startOffsetMs = 0,
  ): void {
    if (this.advanceTimer !== null) {
      window.clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
    void gen; // timer paths route through advance(), which re-checks the gen

    // Unbounded item: a livestream / play-until-replaced design has no
    // inherent end. Hold it on screen with NO auto-advance timer — the
    // next schedule or playlist edit (apply()) moves the program on.
    // `null` and any non-positive value both mean "hold". This is the
    // legacy / duration path and also the safety net for end-based modes:
    // an end-based item whose resolver invariant guarantees a positive
    // durationSeconds always arms a timer here.
    const secs = item.durationSeconds;
    if (secs === null || !(secs > 0)) {
      // For an end-based mode with no positive safety net (shouldn't happen
      // given the resolver invariant, but be defensive) we still hold —
      // the `ended` handler can advance if a video plays.
      return;
    }
    // EPOCH-GRID SELF-CORRECTING ADVANCE (Sprint 2.1). When the playlist
    // carries a shared sync epoch and this item is timer-driven, arm the
    // timer for the REMAINDER of the current item on the shared grid instead
    // of a relative full duration. Every arm reads the live clock offset, so
    // transition time, late fires, and timer jitter shorten the NEXT arm
    // rather than accumulating — same-playlist screens stay aligned
    // indefinitely. The plan is null (→ legacy relative arm below) when the
    // item is event-driven, the playlist has any unbounded/zero-duration
    // item, or the total cycle is zero. A 'seek' plan means playback is more
    // than one slot out of phase (a timer stall): converge NOW through the
    // runner's own transition path instead of holding the current item.
    const gridArm = this.computeGridArmMs(item);
    if (gridArm !== null) {
      this.lastSyncClockOffsetMs = this.getClockOffsetMs();
      if (gridArm.kind === 'seek') {
        this.seekTo(gridArm.index, {
          crossfade: SYNC_CROSSFADE_MS,
          initialOffsetMs: gridArm.offsetMs,
        });
        return;
      }
      this.advanceTimer = window.setTimeout(() => {
        this.advance();
      }, gridArm.delayMs);
      return;
    }

    // A clock-sync seed lands the first item partway through; shorten its timer
    // so the advance fires on the shared global grid. 0 for every later item.
    const ms = Math.max(500, secs * 1000 - Math.max(0, startOffsetMs));
    this.advanceTimer = window.setTimeout(() => {
      // The timer is the duration (legacy), the safety net (onEnd / replays)
      // or the max-time cap (maxTimeOrReplays) — all resolve to "advance".
      this.advance();
    }, ms);
  }

  /**
   * Grid-arm plan for the NEXT epoch-grid advance, or `null` when grid
   * scheduling does not apply and the legacy relative arm must be used
   * instead. Grid scheduling applies only when ALL of the following hold
   * (the FALLBACK condition — otherwise behaviour is byte-identical to
   * free-run):
   *
   *   - a sync epoch is bound ({@link setSyncEpoch});
   *   - the committed item is timer-driven (`advance` null / `'duration'`) —
   *     end-based modes (`onEnd` / `replays` / `maxTimeOrReplays`) advance on
   *     non-deterministic video `ended` events, so their safety-net timers
   *     keep legacy relative semantics;
   *   - `playlistPositionAt` can position the playlist: every item has a
   *     positive bounded duration and the total cycle is > 0. An unbounded
   *     item (livestream / play-until-replaced) has no deterministic period
   *     — the playlist holds/free-runs exactly as before.
   *
   * The grid is CYCLIC, so a raw position reading cannot distinguish "the
   * boundary is slightly AHEAD of us" (we committed early: the arm that just
   * fired was computed with a larger clock offset than we read now) from
   * "we are almost a whole loop LATE" — on short playlists the two collapse
   * onto the same `pos.index`. Disambiguation principle: a commit CONSUMES
   * the boundary that triggered it, earliness is bounded by the passive ride
   * band (an offset shift ≤ {@link CLOCK_SHIFT_REALIGN_MS} is absorbed at
   * arms; anything larger goes through the explicit 2.2 realign, which
   * recomputes coherently), while lateness (timer stalls) is unbounded. So,
   * evaluated in order:
   *
   *   1. EARLY — the grid reads at most {@link CLOCK_SHIFT_REALIGN_MS}
   *      BEFORE the start of the committed item's slot AND the item was only
   *      just committed (elapsed within the same band: an item that has been
   *      playing for a while cannot have "just consumed" that boundary).
   *      The approaching boundary is the one this commit already consumed —
   *      arm past it to the END of our own slot (`earlyBy + duration`, which
   *      equals the out-of-phase delta to the start of our next slot). This
   *      catches the short-playlist aliases the plain index checks would
   *      misread: with len=2 the slot BEHIND us is literally `nextIndex`
   *      (misread as LATE → re-commit of the previous item, a visible
   *      backwards flash), and with len=1 it is our own slot with a
   *      near-zero remainder (misread as a {@link MIN_GRID_ARM_MS} arm →
   *      re-commit churn).
   *   2. Normal — the grid agrees the committed item is current: arm for the
   *      remainder of its slot.
   *   3. Late — the grid is already inside our NEXT slot (the fire slipped
   *      past the whole boundary): arm {@link MIN_GRID_ARM_MS}, i.e. advance
   *      ASAP and let the next arm absorb the residual.
   *   4. Out of phase (an apply-reconcile resume or a long timer stall): if
   *      the grid reaches the start of our next slot within ONE slot of the
   *      current item, hold it that long — index and phase converge in a
   *      single arm. Beyond one slot the hold would freeze the just-committed
   *      item for up to a whole loop (an OS suspend/resume on a long
   *      playlist), so return a `seek` plan instead: the caller jumps
   *      straight to the grid-current item through the runner's own
   *      transition path, back-dating its start by the grid offset.
   */
  private computeGridArmMs(item: ResolvedPlaylistItem): GridArm | null {
    if (this.syncEpochMs === null || !this.playlist) return null;
    if (item.advance && item.advance.mode !== 'duration') return null;
    const items = this.playlist.items;
    const nowServerMs = Date.now() + this.getClockOffsetMs();
    const pos = playlistPositionAt(items, this.syncEpochMs, nowServerMs);
    if (pos === null) return null; // unbounded item / zero cycle → free-run

    const len = items.length;
    const currentIndex = ((this.currentIndex % len) + len) % len;
    const nextIndex = (currentIndex + 1) % len;

    // Slot geometry: start of every slot within the loop + total loop length.
    let loopMs = 0;
    const startsMs: number[] = [];
    for (const it of items) {
      startsMs.push(loopMs);
      loopMs += (it.durationSeconds ?? 0) * 1000;
    }
    const gridPosMs = startsMs[pos.index]! + pos.offsetMs;
    const slotStartMs = startsMs[currentIndex]!;
    const durMs = (items[currentIndex]!.durationSeconds ?? 0) * 1000;

    // (1) EARLY: how far BEFORE our slot start the grid reads, cyclically.
    // Bounded earliness (≤ ride band) + a fresh commit ⇒ the boundary ahead
    // was already consumed by this commit — arm to the end of our own slot.
    const earlyByMs = (((slotStartMs - gridPosMs) % loopMs) + loopMs) % loopMs;
    const elapsedMs =
      this.currentItemStartedAtMs === null
        ? 0
        : Date.now() - this.currentItemStartedAtMs;
    if (
      earlyByMs > 0 &&
      earlyByMs <= CLOCK_SHIFT_REALIGN_MS &&
      elapsedMs <= CLOCK_SHIFT_REALIGN_MS
    ) {
      return {
        kind: 'timer',
        delayMs: Math.max(MIN_GRID_ARM_MS, Math.ceil(earlyByMs + durMs)),
      };
    }

    if (pos.index === currentIndex) {
      // (2) Normal: the grid agrees the committed item is current — arm for
      // the remainder of its slot. Covers the single-item playlist too
      // (one full-cycle arm per loop, same cadence as legacy, no churn).
      return {
        kind: 'timer',
        delayMs: Math.max(MIN_GRID_ARM_MS, Math.ceil(durMs - pos.offsetMs)),
      };
    }

    if (pos.index === nextIndex) {
      // (3) Late: the grid has already entered our NEXT slot (the fire
      // slipped past the whole boundary). Advance ASAP — the next arm
      // recomputes from the grid and absorbs the residual into the next item.
      return { kind: 'timer', delayMs: MIN_GRID_ARM_MS };
    }

    // (4) Out of phase (an apply-reconcile resume or a long timer stall):
    // wait for the grid to next reach the START of our next slot, converging
    // index and phase in a single arm — but only when that hold fits within
    // ONE slot of the current item. A longer hold (post-stall) would freeze
    // the just-committed item for up to a whole loop: converge NOW instead
    // by seeking to the grid-current item (mirrors the 2.2 realign).
    let deltaMs = startsMs[nextIndex]! - gridPosMs;
    deltaMs = ((deltaMs % loopMs) + loopMs) % loopMs;
    if (deltaMs > durMs) {
      return { kind: 'seek', index: pos.index, offsetMs: pos.offsetMs };
    }
    return {
      kind: 'timer',
      delayMs: Math.max(MIN_GRID_ARM_MS, Math.ceil(deltaMs)),
    };
  }

  /**
   * CLOCK-JUMP RESEED (Sprint 2.2). Invoked (via ContentRenderer) whenever
   * the SocketManager's filtered clock offset updates. Banded exactly like
   * the video wall so it can never thrash:
   *
   *   - shift < 100ms since the last grid arm → noise, ignore;
   *   - 100–500ms → ride: every grid arm reads the live offset, so the next
   *     item boundary absorbs it without mid-item churn;
   *   - > 500ms → re-align NOW from the epoch grid: wrong item → `seekTo`
   *     with a short crossfade (the runner's own transition machinery),
   *     back-dating the item's notional start by the grid offset so both
   *     realign branches leave identical bookkeeping; right item but
   *     off-phase → back-date the notional start and re-arm the pending
   *     timer on the grid.
   *
   * No-op for a non-synced runner, before the first item commits, while a
   * transition is in flight (the post-commit arm reads the fresh offset
   * anyway), and while an event-driven (end-based) item owns the screen.
   */
  onClockOffsetChanged(): void {
    if (this.disposed || this.syncEpochMs === null || !this.playlist) return;
    if (this.playlist.items.length === 0) return;
    if (this.currentItemStartedAtMs === null) return; // nothing committed yet
    if (this.transitioning) return; // upcoming commit re-arms with the fresh offset
    if (this.lastSyncClockOffsetMs === null) return; // no grid arm has run yet
    const item =
      this.playlist.items[this.currentIndex % this.playlist.items.length];
    if (!item) return;
    if (item.advance && item.advance.mode !== 'duration') return;

    const offsetMs = this.getClockOffsetMs();
    const shiftMs = Math.abs(offsetMs - this.lastSyncClockOffsetMs);
    if (shiftMs < CLOCK_SHIFT_IGNORE_MS) return; // noise — ignore
    if (shiftMs <= CLOCK_SHIFT_REALIGN_MS) return; // ride — next arm absorbs it

    const pos = playlistPositionAt(
      this.playlist.items,
      this.syncEpochMs,
      Date.now() + offsetMs,
    );
    if (pos === null) return; // playlist can't be grid-positioned — free-run
    this.lastSyncClockOffsetMs = offsetMs;

    if (pos.index !== this.currentIndex) {
      // Wrong item entirely — correct with the runner's own transition path,
      // threading the grid offset through so the sought item's notional
      // start is back-dated exactly like the same-item branch below.
      this.seekTo(pos.index, {
        crossfade: SYNC_CROSSFADE_MS,
        initialOffsetMs: pos.offsetMs,
      });
      return;
    }

    // Right item, wrong phase: back-date the notional start to the grid
    // position and re-arm the pending advance on the grid.
    this.currentItemStartedAtMs = Date.now() - pos.offsetMs;
    this.scheduleAdvance(item, this.playGeneration);
  }

  /**
   * PLAYLIST ADVANCE CONDITIONS: a video placement of the current item fired
   * `ended`. `item` / `gen` are captured at the time the renderer was built;
   * a mismatch with the live `currentItemId` / `playGeneration` means this is
   * a stale event from a torn-down item — drop it so it can never advance the
   * item that replaced it.
   */
  private handleMediaEnded(item: ResolvedPlaylistItem, gen: number): void {
    if (this.disposed) return;
    // Generation guard: only the live run may act on its `ended`.
    if (gen !== this.playGeneration) return;
    if (this.currentItemId !== item.id) return;
    const advance = item.advance;
    if (!advance) return;

    this.endedCount += 1;

    switch (advance.mode) {
      case 'onEnd': {
        // First end wins — clear the safety-net timer and advance.
        if (this.advanceTimer !== null) {
          window.clearTimeout(this.advanceTimer);
          this.advanceTimer = null;
        }
        this.advance();
        return;
      }
      case 'replays': {
        const target = advance.replays ?? 1;
        if (this.endedCount >= target) {
          if (this.advanceTimer !== null) {
            window.clearTimeout(this.advanceTimer);
            this.advanceTimer = null;
          }
          this.advance();
        } else {
          // Not yet at the target — replay the same video for the next pass.
          this.replayCurrentVideo();
        }
        return;
      }
      case 'maxTimeOrReplays': {
        const target = advance.replays ?? 1;
        if (this.endedCount >= target) {
          // Replays hit first — clear the max-time timer and advance.
          if (this.advanceTimer !== null) {
            window.clearTimeout(this.advanceTimer);
            this.advanceTimer = null;
          }
          this.advance();
        } else {
          // Max-time timer still running; play the next pass.
          this.replayCurrentVideo();
        }
        return;
      }
      case 'duration': {
        // A 'duration'-mode item should never be end-based (loop stays on,
        // no `ended` fires), but if one slips through, ignore the event and
        // let the duration timer drive the advance.
        return;
      }
      default: {
        // Exhaustiveness guard — a new mode without a case here is a compile
        // error rather than a silent freeze.
        const exhaustive: never = advance.mode;
        void exhaustive;
        return;
      }
    }
  }

  /**
   * MODES 18/19 — the on-screen item's primary asset is dead.
   *
   * Before this, a 404'd image / undecodable video was diagnostics-only: no
   * renderer painted a fallback and the advance machinery is time/`ended`
   * driven, so the slot stayed EMPTY for the item's full dwell — a blank panel
   * in a shop window for minutes at a time. Now the runner skips past it at
   * once and flags the hole so the caller can paint the designed placeholder
   * behind the slot.
   *
   * ADVANCE SAFETY — four independent bounds make a spin impossible:
   *   1. GENERATION. Only the LIVE run may act. Every new play run bumps
   *      `playGeneration`, and a superseded run's renderer is disposed, so a
   *      stale error from a torn-down layer can never move the live item.
   *      (Identity is NOT additionally required: the asset usually errors
   *      while the mount transition is still in flight, so `currentItemId`
   *      still names the OUTGOING item — requiring a landed commit dropped
   *      the most common case, which is what a live run exposed.)
   *   2. ONE SKIP PER COMMIT ({@link assetFailedGen}). An item with several
   *      broken placements moves the playlist exactly once.
   *   3. NOWHERE TO GO. A playlist with fewer than two items is never
   *      advanced — `advance()` would re-mount the SAME item, whose asset
   *      fails again, which is the tight loop this guard exists to prevent.
   *   4. ROLLING BUDGET. At most `items.length` skips per
   *      {@link ASSET_SKIP_WINDOW_MS}. So an all-failing playlist walks its
   *      items ONCE at speed, then stops skipping entirely and falls back to
   *      the normal timer cadence (the placeholder stays up), and the budget
   *      only refills after a full quiet window.
   */
  private handleItemAssetError(
    item: ResolvedPlaylistItem,
    gen: number,
    placementId: string,
    error: unknown,
  ): void {
    if (this.disposed) return;
    // (0) Blocked autoplay is NOT a dead asset. The poster frame is on screen
    // and the video is merely paused, so skipping would replace working
    // content with a gap — and on a kiosk launched without
    // `--autoplay-policy=no-user-gesture-required` it would fire for EVERY
    // video, walking the whole playlist. Log it (it is a real deployment
    // fault worth diagnosing) but never degrade the slot. Checked before the
    // generation and once-per-commit guards so it can never consume the
    // single skip a genuinely broken placement in the same item needs.
    if (isAutoplayBlockedError(error)) {
      logger.warn(
        '[sc-player] playlist item ' +
          item.id +
          ' placement ' +
          placementId +
          ' autoplay blocked — content is visible but paused, NOT skipping. ' +
          'Launch the browser with --autoplay-policy=no-user-gesture-required.',
      );
      return;
    }
    // (1) Only the live run may act on its own failure.
    if (gen !== this.playGeneration) return;
    // (2) One skip per commit, however many placements are broken.
    if (this.assetFailedGen === gen) return;
    this.assetFailedGen = gen;

    logger.warn(
      '[sc-player] playlist item ' +
        item.id +
        ' placement ' +
        placementId +
        ' asset failed — slot is blank: ' +
        (error instanceof Error ? error.message : String(error)),
    );

    // The slot is showing a hole right now — flag it before anything else so
    // the placeholder is up even when every bound below refuses to skip.
    this.emitAssetGap(true);

    if (!this.canSkipOnAssetFailure()) return;

    if (this.currentItemId === item.id) {
      // The commit already landed — skip immediately.
      this.commitAssetSkip();
      return;
    }
    // Still mounting: hand the skip to the commit tail, which takes it AFTER
    // scheduleAdvance() (see {@link pendingAssetSkipGen}).
    this.pendingAssetSkipGen = gen;
  }

  /**
   * Bounds (3) and (4) of ADVANCE SAFETY, evaluated without consuming budget:
   * a playlist with somewhere to go, and a skip burst that has not already
   * walked the whole playlist inside {@link ASSET_SKIP_WINDOW_MS}. A burst
   * older than the window is forgotten here, so a screen that has been playing
   * healthily gets a fresh budget for a newly-broken asset.
   */
  private canSkipOnAssetFailure(): boolean {
    const items = this.playlist?.items ?? [];
    if (items.length < 2) return false;
    if (Date.now() - this.lastAssetSkipAtMs > ASSET_SKIP_WINDOW_MS) {
      this.assetSkips = 0;
    }
    return this.assetSkips < items.length;
  }

  /** Consume one unit of skip budget and advance past the dead slot. */
  private commitAssetSkip(): void {
    this.assetSkips += 1;
    this.lastAssetSkipAtMs = Date.now();
    if (this.advanceTimer !== null) {
      window.clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
    this.advance();
  }

  /**
   * Tell the caller whether the on-screen slot is currently a hole. Edge-
   * triggered (a repeat of the current state is a no-op) and defensive: a
   * throwing listener must never break playback.
   */
  private emitAssetGap(gap: boolean): void {
    if (this.assetGapActive === gap) return;
    this.assetGapActive = gap;
    if (!this.onAssetGap) return;
    try {
      this.onAssetGap(gap);
    } catch {
      // A broken listener must never stop the playlist.
    }
  }

  /**
   * Replay the current item's (non-looping) video for another pass. Used by
   * `replays` / `maxTimeOrReplays` between ends. The CompositionRenderer owns
   * the `<video>`; we ask it to restart its media in place rather than
   * rebuilding the layer (a rebuild would re-fire transitions and reset the
   * ended counter). Best-effort: if there is no current renderer the next
   * safety-net timer still advances.
   */
  private replayCurrentVideo(): void {
    if (this.currentRenderer) {
      try {
        this.currentRenderer.replayMedia();
      } catch {
        // best-effort — the safety-net timer remains armed.
      }
    }
  }

  /**
   * Sprint 4.5 (W6a) — best-effort playback resume after the detached-layer
   * safety net re-attaches a layer. Detaching an element pauses its
   * `<video>`s at the browser level, so without this the recovered layer
   * shows a frozen frame until its own advance. Every failure mode is
   * swallowed: a rejected play() (autoplay policy) or an environment whose
   * media stub returns no promise (jsdom) must never break the reconcile.
   */
  private resumeLayerVideos(layer: HTMLElement): void {
    const videos = layer.querySelectorAll('video');
    videos.forEach((video) => {
      try {
        const maybePromise: unknown = video.play();
        if (maybePromise instanceof Promise) {
          void maybePromise.catch(() => {
            // best-effort — autoplay policy or teardown race.
          });
        }
      } catch {
        // best-effort — a throwing play() must not break the reconcile.
      }
    });
  }

  private advance(): void {
    if (this.disposed || !this.playlist || this.playlist.items.length === 0) return;
    if (this.transitioning) {
      // Defer — retry in a tick to avoid overlapping transitions.
      this.advanceTimer = window.setTimeout(() => this.advance(), 50);
      return;
    }
    const nextIndex = (this.currentIndex + 1) % this.playlist.items.length;
    const gen = ++this.playGeneration;
    void this.playItemAt(nextIndex, this.currentLayer, gen);
  }

  private buildLayer(): HTMLElement {
    const el = document.createElement('div');
    el.dataset['scRole'] = 'playlist-item';
    el.style.position = 'absolute';
    el.style.inset = '0';
    el.style.transformOrigin = '0 0';
    el.style.opacity = '0';
    // Every item layer sits on the SAME step, so DOM order still decides
    // stacking between an outgoing and an incoming layer exactly as before.
    // The step exists so the caller's asset-gap backdrop (z-index 0) can sit
    // BEHIND live content instead of on top of it.
    el.style.zIndex = '1';
    this.mount.appendChild(el);
    return el;
  }

  /**
   * The physical pixel box the composition canvas is scaled into. Prefers
   * an explicit provider; otherwise measures the layer (it fills the mount
   * via `inset: 0`, so its box equals the screen/zone rectangle). When the
   * layer has not been laid out yet (a 0×0 box — common for an off-screen
   * or test-jsdom mount), falls back to the composition's own canvas so the
   * scale is 1:1 rather than collapsing to zero.
   */
  private resolveScreenResolution(
    layer: HTMLElement,
    item: ResolvedPlaylistItem,
  ): CompositionScreenResolution {
    if (this.getScreenResolution) {
      return this.getScreenResolution();
    }
    const width = layer.clientWidth || this.mount.clientWidth;
    const height = layer.clientHeight || this.mount.clientHeight;
    if (width > 0 && height > 0) {
      return { width, height };
    }
    return {
      width: item.composition.canvasW,
      height: item.composition.canvasH,
    };
  }
}
