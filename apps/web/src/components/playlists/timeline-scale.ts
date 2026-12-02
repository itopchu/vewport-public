/**
 * Single source of truth for the playlist timeline's horizontal scale.
 *
 * The timeline ruler, clips, resize math, and playhead all convert
 * between seconds and pixels through this module so a zoom change is
 * applied everywhere consistently. `pxPerSec` is the only knob — the
 * ruler is full-width and horizontally scrollable, so we can afford a
 * generous px/sec for an After-Effects feel without cramping short
 * clips.
 */

/** Discrete zoom levels in px-per-second. Index 5 is the historical
 *  default (the old fixed `PX_PER_SEC = 14`). The sub-4 levels exist so
 *  hour-scale playlists can fit on screen: at 0.5 px/s a full hour is
 *  1800px — scrollable on any laptop instead of 50,000px at the old
 *  4 px/s floor. Clamped at both ends so long playlists stay usable
 *  without the strip becoming unreadable. */
export const ZOOM_LEVELS: readonly number[] = [0.5, 1, 2, 4, 8, 14, 24, 40, 64] as const;

/** Index into {@link ZOOM_LEVELS} used on first render. */
export const DEFAULT_ZOOM_INDEX = 5;

/** Smallest / largest px-per-second the user can reach. */
export const MIN_PX_PER_SEC = ZOOM_LEVELS[0]!;
export const MAX_PX_PER_SEC = ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!;

/** Resolve a zoom index (possibly out of range) to a px-per-second value. */
export function pxPerSecForZoom(zoomIndex: number): number {
  const clamped = Math.min(ZOOM_LEVELS.length - 1, Math.max(0, zoomIndex));
  return ZOOM_LEVELS[clamped]!;
}

/** Clamp a zoom index into the valid {@link ZOOM_LEVELS} range. */
export function clampZoomIndex(zoomIndex: number): number {
  return Math.min(ZOOM_LEVELS.length - 1, Math.max(0, zoomIndex));
}

/**
 * Pick the zoom index whose px-per-second makes `totalSeconds` fit inside
 * `containerPx` as closely as possible without overflowing. Used by the
 * "fit to width" control. Falls back to the smallest level when even
 * that overflows (the strip then scrolls, which is expected).
 */
export function fitZoomIndex(totalSeconds: number, containerPx: number): number {
  if (totalSeconds <= 0 || containerPx <= 0) return DEFAULT_ZOOM_INDEX;
  const target = containerPx / totalSeconds;
  // Largest level that still fits; default to the smallest level.
  let best = 0;
  for (let i = 0; i < ZOOM_LEVELS.length; i += 1) {
    if (ZOOM_LEVELS[i]! <= target) best = i;
  }
  return best;
}

/**
 * Hard ceiling on how many ruler ticks we ever render. The ruler draws one
 * absolutely-positioned element per tick, so without a cap a long playlist
 * explodes the DOM and freezes the editor — a 2000-minute playlist at the old
 * 60s floor produced ~2000 tick nodes (re-built on every render/tab switch).
 * Capping the COUNT (not just the per-length floor) bounds the tick DOM to a
 * small constant at any duration, which is what makes ruler virtualization
 * unnecessary.
 */
export const MAX_TICKS = 240;

/**
 * Coarsen the ruler's label step as the playlist gets long so labels
 * never collide AND the total tick count stays bounded. The step widens
 * when the playlist is long, when the user zooms out (fewer px per second),
 * and — crucially — enough to keep at most {@link MAX_TICKS} ticks across the
 * whole timeline so very long playlists never bloat the DOM.
 */
export function tickStep(totalSeconds: number, pxPerSec: number): number {
  const minSpacingPx = 44;
  const minStepBySpacing = Math.ceil(minSpacingPx / Math.max(pxPerSec, 0.0001));
  const byLength =
    totalSeconds <= 30 ? 5 : totalSeconds <= 120 ? 15 : totalSeconds <= 600 ? 30 : 60;
  // Smallest step that keeps the tick count at or under MAX_TICKS.
  const byMaxCount = Math.ceil(Math.max(totalSeconds, 0) / MAX_TICKS);
  const floor = Math.max(minStepBySpacing, byLength, byMaxCount, 1);
  // Extend the ladder well past 300s so multi-hour / multi-day playlists land
  // on a sensible round step (5m, 15m, 30m, 1h, 2h, 6h, 12h, 1d) instead of
  // falling back to a too-small step and overflowing MAX_TICKS.
  const candidates = [
    1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600, 43200,
    86400,
  ];
  for (const c of candidates) {
    if (c >= floor) return c;
  }
  return candidates[candidates.length - 1]!;
}

/**
 * The unit the ruler labels (and the playhead's time label) are written
 * in. `auto` picks per tick-step: coarse hour-scale steps read as h:mm,
 * minute-scale steps as m:ss, fine steps as plain seconds. The explicit
 * options exist for operators who think of a playlist in one unit
 * regardless of how far they are zoomed.
 */
export type TimelineUnit = 'auto' | 'seconds' | 'minutes' | 'hours';

/** All selectable units, in menu order. */
export const TIMELINE_UNITS: readonly TimelineUnit[] = [
  'auto',
  'seconds',
  'minutes',
  'hours',
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Format a time (seconds) for the ruler / playhead in the chosen unit.
 *
 * - `seconds` → `90s`
 * - `minutes` → `1:30` (m:ss)
 * - `hours`   → `1:05` (h:mm), extending to `1:05:30` when the time is
 *   not a whole minute so the playhead label never silently drops
 *   precision.
 * - `auto`    → resolves from the current tick `step`: ≥1h steps read as
 *   hours, ≥1min steps as minutes, fine steps as raw seconds.
 *
 * Numeric `h:mm` / `m:ss` notation is locale-neutral, so this helper
 * stays pure (no i18n dependency) and is shared by tick labels, the
 * playhead title, and its `aria-valuetext`.
 */
export function formatTickLabel(
  seconds: number,
  unit: TimelineUnit,
  step: number,
): string {
  const s = Math.max(0, Math.round(seconds));
  const resolved: Exclude<TimelineUnit, 'auto'> =
    unit === 'auto'
      ? step >= 3600
        ? 'hours'
        : step >= 60
          ? 'minutes'
          : 'seconds'
      : unit;
  if (resolved === 'seconds') return `${s}s`;
  if (resolved === 'minutes') {
    return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const base = `${h}:${pad2(m)}`;
  return rem === 0 ? base : `${base}:${pad2(rem)}`;
}

/** Pixels within which a dragged edge magnetically jumps to a target. */
export const SNAP_THRESHOLD_PX = 6;

/**
 * Snap a candidate time (seconds) to the nearest magnetic target,
 * measured in screen pixels so the feel is constant at every zoom.
 *
 * Targets are passed in seconds; the closest one within
 * {@link SNAP_THRESHOLD_PX} wins. Returns the original `candidate`
 * unchanged when nothing is close enough (or snapping is disabled by
 * passing an empty `targets` array).
 */
export function snapSeconds(
  candidate: number,
  targets: readonly number[],
  pxPerSec: number,
): number {
  if (targets.length === 0 || pxPerSec <= 0) return candidate;
  const thresholdSec = SNAP_THRESHOLD_PX / pxPerSec;
  let best = candidate;
  let bestDist = thresholdSec;
  for (const target of targets) {
    const dist = Math.abs(target - candidate);
    if (dist <= bestDist) {
      bestDist = dist;
      best = target;
    }
  }
  return best;
}
