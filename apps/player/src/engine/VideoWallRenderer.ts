import type {
  ResolvedPlaylist,
  ResolvedVideoWall,
  ResolvedZone,
  VideoWallTick,
  VideoWallRect,
} from '@vewport/shared-types';
import type { RenderOptions } from '@vewport/renderer';
import { PlaylistRunner } from './PlaylistRunner';
import { logger } from '../utils/logger';

/**
 * The physical pixel resolution of the screen this renderer paints onto —
 * sourced from the player config's `screen.resolutionW/H`.
 */
export interface ScreenResolution {
  w: number;
  h: number;
}

/**
 * DOM renderer for a video-wall-owned screen — Phase 8 CAMERA model.
 *
 * Every screen bound to a video wall renders the SAME logical canvas
 * (`virtualW × virtualH`, with every zone at its raw canvas coordinates)
 * but views it through its own `viewport` rectangle, exactly like a camera
 * cropping a larger scene. The renderer builds two nested divs:
 *
 *   - a **clip** div sized to the physical screen (`overflow: hidden`), and
 *   - a **stage** div sized `virtualW × virtualH` logical px, holding every
 *     zone positioned at `zone.rect.{x,y,w,h}` (canvas coordinates — NO
 *     per-zone viewport math).
 *
 * The stage is transformed so the `viewport` sub-rectangle exactly fills the
 * clip:
 *
 *   scale = screen.w / viewport.w
 *   transform = translate(-viewport.x * scale, -viewport.y * scale) scale(scale)
 *   transform-origin = top left
 *
 * Because every screen shares the identical stage and only its viewport
 * differs, adjacent screens show seamlessly aligned slices of one image —
 * the whole point of the camera model. This renders correctly with NO ticks
 * at all (a static crop); clock-sync is a separate, additive layer.
 *
 * Disposal mirrors the other player renderers: `dispose()` tears down every
 * per-zone `PlaylistRunner` and clears the DOM. Safe to call twice.
 */
export interface VideoWallRendererOptions {
  mount: HTMLElement;
  /** Optional per-zone render-option provider, forwarded to each runner. */
  getRenderOptions?: () => Partial<RenderOptions>;
  /**
   * Returns the current estimated clock offset in ms (serverTime − localTime).
   * Used to translate server `syncEpochMs` / tick `serverTimeMs` into the
   * player's local clock. Defaults to 0 (no offset known yet).
   */
  getClockOffsetMs?: () => number;
  /**
   * Live "the screen is offline" signal (the caller's socket-lifecycle
   * state), forwarded to every zone's PlaylistRunner so next-item media
   * prefetch is skipped while disconnected. Defaults to "never offline".
   */
  isOffline?: () => boolean;
}

/** The CSS transform that crops the virtual stage down to a screen viewport. */
export interface CropTransform {
  /** Uniform scale applied to the logical stage. */
  scale: number;
  /** Horizontal translate of the stage, physical px (already scaled). */
  translateX: number;
  /** Vertical translate of the stage, physical px (already scaled). */
  translateY: number;
}

/**
 * Pure crop math. Given the screen's physical width and the viewport
 * sub-rectangle of the canvas this screen renders, returns the scale +
 * translate that make `viewport` exactly fill the screen.
 *
 * Scale is derived from width alone (`screen.w / viewport.w`) so the camera
 * model preserves the canvas aspect ratio — a screen whose own aspect ratio
 * differs from its viewport's letterboxes via the clip's `overflow: hidden`
 * rather than non-uniformly stretching the shared image (which would break
 * alignment across adjacent screens).
 */
export function computeCropTransform(
  screenW: number,
  viewport: VideoWallRect,
): CropTransform {
  const scale = viewport.w > 0 ? screenW / viewport.w : 1;
  // `-0 * scale` yields `-0`, which renders as `translate(-0px, …)` and trips
  // strict equality in tests — normalize the sign so a zero offset is `+0`.
  const norm = (n: number): number => (n === 0 ? 0 : n);
  return {
    scale,
    translateX: norm(-viewport.x * scale),
    translateY: norm(-viewport.y * scale),
  };
}

/**
 * Total loop length of a playlist in ms — the sum of every item's duration.
 * An unbounded item (`durationSeconds` null or ≤ 0) has no inherent end, so
 * the loop is treated as unbounded too: the function returns `null`, and the
 * caller should hold item 0 (or whichever item is current) indefinitely.
 */
export function playlistLoopMs(playlist: ResolvedPlaylist): number | null {
  let total = 0;
  for (const item of playlist.items) {
    const secs = item.durationSeconds;
    if (secs === null || !(secs > 0)) return null;
    total += secs * 1000;
  }
  return total > 0 ? total : null;
}

/**
 * Index of the item that should be on-screen at `serverNowMs` for a playlist
 * anchored to the shared `epochMs`. Walks the cumulative item durations of
 * one loop iteration. Returns 0 for an empty / unbounded / pre-epoch playlist
 * (the safe "start at the beginning" default).
 */
export function indexAtServerTime(
  playlist: ResolvedPlaylist,
  epochMs: number,
  serverNowMs: number,
): number {
  if (playlist.items.length === 0) return 0;
  const loop = playlistLoopMs(playlist);
  if (loop === null) return 0; // unbounded — hold the first item
  const elapsed = serverNowMs - epochMs;
  if (!(elapsed > 0)) return 0;
  let offset = elapsed % loop;
  for (let i = 0; i < playlist.items.length; i += 1) {
    const secs = playlist.items[i]!.durationSeconds ?? 0;
    const itemMs = secs * 1000;
    if (offset < itemMs) return i;
    offset -= itemMs;
  }
  // Floating-point edge: offset consumed the whole loop — wrap to 0.
  return 0;
}

interface ZoneEntry {
  zoneId: string;
  playlistId: string | null;
  /** The zone's resolved playlist, retained so {@link VideoWallRenderer.reseed}
   * can recompute the shared-clock index without re-resolving the wall. */
  playlist: ResolvedPlaylist | null;
  /** The zone's raw canvas rectangle at mount time, compared field-by-field
   * by the reconcile gate — ANY geometry change falls back to a full rebuild
   * (a reconciled zone would keep stale absolute positioning). */
  rect: VideoWallRect;
  element: HTMLDivElement;
  runner: PlaylistRunner | null;
}

/** Drift beyond this many ms triggers a resync seek. */
const DRIFT_CORRECT_MS = 500;
/** Drift below this many ms is ignored as noise. */
const DRIFT_IGNORE_MS = 100;
/** Crossfade duration applied to a clock-sync correction seek. */
const SYNC_CROSSFADE_MS = 250;

export class VideoWallRenderer {
  private readonly mount: HTMLElement;
  private readonly getRenderOptions: (() => Partial<RenderOptions>) | undefined;
  private readonly getClockOffsetMs: () => number;
  private readonly isOffline: (() => boolean) | undefined;
  private root: HTMLDivElement | null = null;
  private stage: HTMLDivElement | null = null;
  private zones: ZoneEntry[] = [];
  /** Id of the video wall currently mounted — guards tick routing. */
  private videoWallId: string | null = null;
  /** Whether the mounted wall opted into clock-sync (`syncEpochMs != null`). */
  private syncEnabled = false;
  /** The shared clock anchor of the mounted wall (`syncEpochMs`), retained so
   * {@link reseed} can recompute zone positions once a real offset lands. Null
   * when no wall is mounted or the wall isn't clock-synced. */
  private epochMs: number | null = null;
  /** Logical stage size of the mounted wall — part of the reconcile geometry
   * gate. Null when no stage is mounted (fresh renderer / degenerate wall). */
  private virtualW: number | null = null;
  private virtualH: number | null = null;
  private disposed = false;

  constructor(options: VideoWallRendererOptions) {
    this.mount = options.mount;
    this.getRenderOptions = options.getRenderOptions;
    this.getClockOffsetMs = options.getClockOffsetMs ?? ((): number => 0);
    this.isOffline = options.isOffline;
  }

  /**
   * Mount (or re-mount / reconcile) the given resolved video wall.
   *
   * A re-apply of the SAME wall with identical geometry — same wall id,
   * same zone ids + rects, same virtual canvas size — reconciles in place
   * (Sprint 4.3 follow-up): every live zone `PlaylistRunner` survives and
   * routes the fresh playlist through its own reconcile, so the forced
   * URL-rotation refresh (6h presign renewal / reconnect) no longer
   * flashes and restarts the whole wall. Anything else — a different
   * wall, a zone layout change, a virtual resize — takes the full rebuild
   * below: the per-zone `PlaylistRunner`s own their crossfade continuity,
   * so a clean rebuild stays the safe default for real wall edits.
   */
  apply(videoWall: ResolvedVideoWall, screenResolution: ScreenResolution): void {
    if (this.disposed) return;

    // In-place reconcile when the geometry is provably unchanged. Any doubt
    // (gate below) falls through to the rebuild, which is always safe.
    if (this.tryReconcile(videoWall, screenResolution)) return;

    // Tear down any previous render so zones never leak across applies.
    this.teardownZones();

    this.videoWallId = videoWall.id;
    this.syncEnabled =
      typeof videoWall.syncEpochMs === 'number' &&
      Number.isFinite(videoWall.syncEpochMs);
    // Cleared up-front so a re-apply to a non-synced (or degenerate) wall can't
    // leave a stale anchor behind for reseed().
    this.epochMs = null;

    const root = this.root ?? this.buildRoot();
    this.root = root;
    // Detached-root safety net (Sprint 4.5 — the wall sibling of the
    // PlaylistRunner reconcile net). The root is CACHED across applies; if a
    // caller wiped the mount between applies, rebuilding zones into the
    // detached root would paint an off-DOM tree — a black wall until the
    // next full re-mount. ContentRenderer no longer wipes ahead of a wall
    // re-apply (Sprint 4.3), so this is normally a no-op; it exists so no
    // future caller can reintroduce the black wall.
    if (root.parentElement !== this.mount) {
      this.mount.appendChild(root);
    }
    root.innerHTML = '';

    const viewport = videoWall.viewport;
    if (!(viewport.w > 0) || !(viewport.h > 0)) {
      logger.warn(
        '[sc-player] VideoWallRenderer: video wall ' +
          videoWall.id +
          ' has a degenerate viewport (' +
          String(viewport.w) +
          'x' +
          String(viewport.h) +
          ') — nothing to render',
      );
      this.stage = null;
      this.virtualW = null;
      this.virtualH = null;
      return;
    }

    // The logical stage holds every zone at its raw canvas coordinates.
    const virtualW = videoWall.virtualW > 0 ? videoWall.virtualW : viewport.w;
    const virtualH = videoWall.virtualH > 0 ? videoWall.virtualH : viewport.h;
    this.virtualW = virtualW;
    this.virtualH = virtualH;
    const stage = document.createElement('div');
    stage.dataset['scRole'] = 'videowall-stage';
    stage.style.position = 'absolute';
    stage.style.left = '0';
    stage.style.top = '0';
    stage.style.width = virtualW + 'px';
    stage.style.height = virtualH + 'px';
    stage.style.transformOrigin = 'top left';

    const crop = computeCropTransform(screenResolution.w, viewport);
    stage.style.transform =
      'translate(' +
      crop.translateX +
      'px, ' +
      crop.translateY +
      'px) scale(' +
      crop.scale +
      ')';

    root.appendChild(stage);
    this.stage = stage;

    // Server clock estimate for the initial-position seeding.
    const epochMs = this.syncEnabled
      ? (videoWall.syncEpochMs as number)
      : null;
    this.epochMs = epochMs;
    const serverNowMs = Date.now() + this.getClockOffsetMs();

    for (const zone of videoWall.zones) {
      const entry = this.buildZone(zone, epochMs, serverNowMs);
      stage.appendChild(entry.element);
      this.zones.push(entry);
    }
  }

  /**
   * Apply a `videowall:tick` from the server. For each region, find the
   * matching zone and resync its runner if it has drifted past tolerance or
   * sits on the wrong item. Never throws — a clock-sync correction must never
   * be able to crash the render loop on a 24/7 screen.
   */
  applyTick(tick: VideoWallTick): void {
    if (this.disposed) return;
    // Ignore ticks for a different wall (a stale room membership) or a wall
    // that never opted into sync.
    if (!this.syncEnabled) return;
    if (this.videoWallId !== null && tick.videoWallId !== this.videoWallId) {
      return;
    }

    const offsetMs = this.getClockOffsetMs();
    for (const region of tick.regions) {
      try {
        this.correctZone(region, tick.serverTimeMs, offsetMs);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn(
          '[sc-player] VideoWallRenderer: tick correction for zone ' +
            region.zoneId +
            ' failed: ' +
            err.message,
        );
      }
    }
  }

  /**
   * Re-seed every synced zone's runner to the item the shared clock implies
   * NOW. Called once the first real heartbeat clock-offset lands: the wall's
   * initial mount ran with `getClockOffsetMs() === 0` (no ack yet), so on a
   * device whose local clock is skewed the zones may have started on the wrong
   * item, leaving adjacent wall screens visibly out of phase until a tick
   * corrects them. Only seeks a zone whose implied index actually differs from
   * where its runner sits, so a well-synced device is a no-op and there is no
   * per-beat crossfade churn. Never throws.
   */
  reseed(): void {
    if (this.disposed || !this.syncEnabled || this.epochMs === null) return;
    const serverNowMs = Date.now() + this.getClockOffsetMs();
    for (const entry of this.zones) {
      if (!entry.runner || !entry.playlist) continue;
      try {
        const idx = indexAtServerTime(entry.playlist, this.epochMs, serverNowMs);
        if (idx !== entry.runner.getCurrentIndex()) {
          entry.runner.seekTo(idx, { crossfade: SYNC_CROSSFADE_MS });
        }
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn(
          '[sc-player] VideoWallRenderer: reseed of zone ' +
            entry.zoneId +
            ' failed: ' +
            err.message,
        );
      }
    }
  }

  /** Tear down every per-zone runner and remove the renderer DOM. */
  dispose(): void {
    this.disposed = true;
    this.teardownZones();
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
    this.root = null;
    this.stage = null;
    this.videoWallId = null;
    this.syncEnabled = false;
    this.epochMs = null;
    this.virtualW = null;
    this.virtualH = null;
  }

  // ---------------- Private ----------------

  /**
   * Attempt an in-place reconcile of a re-applied wall. Taken ONLY when
   * every geometry fact is unchanged: same wall id, a live root + stage,
   * identical virtual canvas size, and a 1:1 zone match by id (any order)
   * with field-equal rects. Everything else returns `false` and the caller
   * runs the full teardown+rebuild — the gate is deliberately strict
   * because a stale absolute position is worse than a rebuild flash.
   *
   * Inside the branch:
   *  - the sync bookkeeping (`syncEnabled`/`epochMs`) is refreshed from the
   *    payload so {@link reseed}/{@link applyTick} keep working;
   *  - the crop transform is recomputed in place (viewport / resolution
   *    drift needs no zone rebuild — zones sit at raw canvas coordinates);
   *  - each zone routes its playlist through {@link reconcileZone}: an
   *    unchanged playlist id reconciles via `PlaylistRunner.apply()` (the
   *    runner keeps the live layer; its W5 byte-compare re-commits the
   *    visible item in place when only rotated URL material changed), while
   *    a swapped playlist gets a fresh runner mounted INTO the existing
   *    element so only that zone restarts.
   *
   * Zone runners NEVER get `setSyncEpoch` — walls stay corrected by
   * `videowall:tick` + the one-shot reseed (Sprint 2.2 deliberately
   * excluded walls from the epoch grid; mixing both would double-correct).
   */
  private tryReconcile(
    videoWall: ResolvedVideoWall,
    screenResolution: ScreenResolution,
  ): boolean {
    if (this.videoWallId !== videoWall.id) return false;
    const root = this.root;
    const stage = this.stage;
    if (root === null || stage === null) return false;

    const viewport = videoWall.viewport;
    if (!(viewport.w > 0) || !(viewport.h > 0)) return false;
    const virtualW = videoWall.virtualW > 0 ? videoWall.virtualW : viewport.w;
    const virtualH = videoWall.virtualH > 0 ? videoWall.virtualH : viewport.h;
    if (virtualW !== this.virtualW || virtualH !== this.virtualH) return false;

    if (videoWall.zones.length !== this.zones.length) return false;
    const pairs: Array<{ entry: ZoneEntry; zone: ResolvedZone }> = [];
    const seen = new Set<string>();
    for (const zone of videoWall.zones) {
      // A duplicate incoming zone id would pair one entry twice and leave
      // another orphaned — treat as a layout change and rebuild.
      if (seen.has(zone.id)) return false;
      seen.add(zone.id);
      const entry = this.zones.find((z) => z.zoneId === zone.id);
      if (!entry) return false;
      if (
        zone.rect.x !== entry.rect.x ||
        zone.rect.y !== entry.rect.y ||
        zone.rect.w !== entry.rect.w ||
        zone.rect.h !== entry.rect.h
      ) {
        return false;
      }
      pairs.push({ entry, zone });
    }

    // ── Geometry proven identical: reconcile in place. ──────────────────

    // Detached-root net (mirror of the rebuild path's W6b guard): if a
    // caller wiped the mount between applies, re-append the cached root —
    // the zones are still its children, so the whole tree returns at once.
    if (root.parentElement !== this.mount) {
      this.mount.appendChild(root);
    }

    this.syncEnabled =
      typeof videoWall.syncEpochMs === 'number' &&
      Number.isFinite(videoWall.syncEpochMs);
    const epochMs = this.syncEnabled
      ? (videoWall.syncEpochMs as number)
      : null;
    this.epochMs = epochMs;

    const crop = computeCropTransform(screenResolution.w, viewport);
    stage.style.transform =
      'translate(' +
      crop.translateX +
      'px, ' +
      crop.translateY +
      'px) scale(' +
      crop.scale +
      ')';

    const serverNowMs = Date.now() + this.getClockOffsetMs();
    for (const { entry, zone } of pairs) {
      try {
        this.reconcileZone(entry, zone, epochMs, serverNowMs);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn(
          '[sc-player] VideoWallRenderer: reconcile of zone ' +
            zone.id +
            ' failed: ' +
            err.message,
        );
      }
    }
    logger.info(
      '[sc-player] VideoWallRenderer: wall ' +
        videoWall.id +
        ' reconciled in place (' +
        String(pairs.length) +
        ' zone(s), no rebuild)',
    );
    return true;
  }

  /**
   * Reconcile ONE zone during a same-geometry wall re-apply. Keeps
   * `entry.playlist`/`entry.playlistId` fresh in every branch —
   * {@link correctZone}'s stale-guard compares `entry.playlistId` against
   * tick regions, so a swapped-playlist zone whose entry went stale would
   * silently reject every subsequent drift correction.
   */
  private reconcileZone(
    entry: ZoneEntry,
    zone: ResolvedZone,
    epochMs: number | null,
    serverNowMs: number,
  ): void {
    const playlist = zone.playlist ?? null;
    const playlistId = playlist?.id ?? null;

    if (!playlist || playlist.items.length === 0) {
      // The zone lost its playlist (or it emptied): drop the runner and
      // keep the clipped — now intentionally blank — element.
      if (entry.runner) {
        try {
          entry.runner.dispose();
        } catch {
          // best-effort teardown
        }
        entry.runner = null;
      }
    } else if (entry.runner && entry.playlistId === playlistId) {
      // Same playlist identity: the runner's own reconcile keeps the live
      // layer; its W5 byte-compare re-commits the visible item in place
      // when its composition bytes rotated, and the one-ahead prefetch
      // re-arms. NO setSyncEpoch here — see tryReconcile's contract.
      entry.runner.apply(playlist);
    } else {
      // Playlist swapped (or the zone previously had none): a fresh runner
      // INTO the existing element — only this zone restarts, seeded to the
      // shared clock when the wall is synced.
      if (entry.runner) {
        try {
          entry.runner.dispose();
        } catch {
          // best-effort teardown
        }
        entry.runner = null;
      }
      entry.runner = this.mountZoneRunner(
        entry.element,
        zone.id,
        playlist,
        epochMs,
        serverNowMs,
      );
    }
    entry.playlist = playlist;
    entry.playlistId = playlistId;
  }

  /**
   * Resync a single zone toward the server's expected position. Compares the
   * zone runner's local index + elapsed-in-item against the tick's
   * `currentItemIndex` + (serverTimeMs − itemStartedAtMs, clock-adjusted):
   *
   *   - index mismatch, or drift > 500ms  → seekTo(index, crossfade 250ms)
   *   - drift < 100ms                      → ignore (noise)
   *   - 100ms ≤ drift ≤ 500ms on the right item → leave it; it will converge
   */
  private correctZone(
    region: VideoWallTick['regions'][number],
    serverTimeMs: number,
    offsetMs: number,
  ): void {
    const entry = this.zones.find((z) => z.zoneId === region.zoneId);
    if (!entry || !entry.runner) return;
    // Guard against a stale region pointing at a playlist this zone no longer
    // plays (a wall edit between ticks).
    if (entry.playlistId !== null && entry.playlistId !== region.playlistId) {
      return;
    }

    const localIndex = entry.runner.getCurrentIndex();
    const localElapsedMs = entry.runner.getItemElapsedMs();
    if (localElapsedMs === null) return; // nothing mounted yet

    // Where the server says this item should be, in LOCAL clock terms:
    //   serverItemStartedLocal = itemStartedAtMs − offset
    //   expectedElapsed = localNow − serverItemStartedLocal
    // We approximate the server's "started at" from the tick: the item the
    // server reports as current started at `region.itemStartedAtMs` (server
    // clock). Convert to local clock by subtracting the offset.
    const serverItemStartedLocalMs = region.itemStartedAtMs - offsetMs;
    const expectedElapsedMs = Date.now() - serverItemStartedLocalMs;

    if (localIndex !== region.currentItemIndex) {
      // Wrong item entirely — jump to the server's item.
      entry.runner.seekTo(region.currentItemIndex, {
        crossfade: SYNC_CROSSFADE_MS,
      });
      return;
    }

    const driftMs = Math.abs(localElapsedMs - expectedElapsedMs);
    if (driftMs < DRIFT_IGNORE_MS) return; // within tolerance — noise
    if (driftMs > DRIFT_CORRECT_MS) {
      // Same item but materially out of phase — re-seat it so the crossfade
      // restarts the item from the synced point. (Sub-item phase alignment
      // beyond an item restart is out of scope for the camera model.)
      entry.runner.seekTo(region.currentItemIndex, {
        crossfade: SYNC_CROSSFADE_MS,
      });
    }
    // else: 100..500ms on the right item — let it ride.
  }

  /** Build the `position: relative` clipping root that hosts the stage. */
  private buildRoot(): HTMLDivElement {
    const root = document.createElement('div');
    root.dataset['scRole'] = 'videowall-root';
    root.style.position = 'relative';
    root.style.overflow = 'hidden';
    root.style.width = '100%';
    root.style.height = '100%';
    this.mount.appendChild(root);
    return root;
  }

  /**
   * Build one zone: an absolutely-positioned div placed at the zone's RAW
   * canvas rectangle inside the logical stage, with a `PlaylistRunner`
   * mounted into it when the zone has a playlist. A `playlist: null` zone
   * renders an empty div.
   *
   * When the wall is clock-synced (`epochMs != null`) the runner is seeded to
   * the item the shared clock implies before `apply()` mounts item 0.
   */
  private buildZone(
    zone: ResolvedZone,
    epochMs: number | null,
    serverNowMs: number,
  ): ZoneEntry {
    const el = document.createElement('div');
    el.dataset['scRole'] = 'videowall-zone';
    el.dataset['scZoneId'] = zone.id;
    el.style.position = 'absolute';
    el.style.left = zone.rect.x + 'px';
    el.style.top = zone.rect.y + 'px';
    el.style.width = zone.rect.w + 'px';
    el.style.height = zone.rect.h + 'px';
    el.style.overflow = 'hidden';

    const rect: VideoWallRect = {
      x: zone.rect.x,
      y: zone.rect.y,
      w: zone.rect.w,
      h: zone.rect.h,
    };

    if (!zone.playlist || zone.playlist.items.length === 0) {
      // Laid-out-but-unassigned zone (or empty playlist): an empty, clipped
      // div — intentionally blank, no runner allocated.
      return {
        zoneId: zone.id,
        playlistId: zone.playlist?.id ?? null,
        playlist: zone.playlist ?? null,
        rect,
        element: el,
        runner: null,
      };
    }

    const runner = this.mountZoneRunner(
      el,
      zone.id,
      zone.playlist,
      epochMs,
      serverNowMs,
    );

    return {
      zoneId: zone.id,
      playlistId: zone.playlist.id,
      playlist: zone.playlist,
      rect,
      element: el,
      runner,
    };
  }

  /**
   * Construct a `PlaylistRunner` for `playlist` mounted into `mount`, seeded
   * to the shared-clock index when the wall is synced. Factored out of
   * {@link buildZone} so the reconcile path can (re)mount a runner into an
   * EXISTING zone element on a per-zone playlist swap. Returns `null` (with
   * the failure logged) when the runner could not start — the zone renders
   * blank, exactly like a build-time failure.
   */
  private mountZoneRunner(
    mount: HTMLDivElement,
    zoneId: string,
    playlist: ResolvedPlaylist,
    epochMs: number | null,
    serverNowMs: number,
  ): PlaylistRunner | null {
    let runner: PlaylistRunner | null = null;
    try {
      runner = new PlaylistRunner({
        mount,
        getRenderOptions: this.getRenderOptions,
        // Next-item media prefetch skips while the socket is offline.
        isOffline: this.isOffline,
      });
      if (epochMs !== null) {
        const startIndex = indexAtServerTime(playlist, epochMs, serverNowMs);
        runner.setInitialIndex(startIndex);
      }
      runner.apply(playlist);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error(
        '[sc-player] VideoWallRenderer: zone ' +
          zoneId +
          ' failed to start its playlist: ' +
          err.message,
      );
      if (runner) {
        try {
          runner.dispose();
        } catch {
          // best-effort teardown
        }
        runner = null;
      }
    }
    return runner;
  }

  /** Dispose every per-zone runner and drop the zone DOM. Idempotent. */
  private teardownZones(): void {
    for (const entry of this.zones) {
      if (entry.runner) {
        try {
          entry.runner.dispose();
        } catch {
          // best-effort teardown
        }
      }
      if (entry.element.parentNode) {
        entry.element.parentNode.removeChild(entry.element);
      }
    }
    this.zones = [];
  }
}
