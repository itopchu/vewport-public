/**
 * Shared canvas snapping — the bounded-canvas alignment system used by the
 * Composition editor, the Designer, and any other editor that drags/resizes
 * rectangles on a fixed-size canvas. Extracted verbatim from the
 * Composition editor's original `snap.ts` so every canvas page snaps with
 * the SAME behaviour; the only addition is a `minSize` parameter (default
 * 16) so the module owns no store coupling.
 *
 * Pure geometry. Everything works in the canvas's own pixel space; the
 * caller converts a screen-pixel tolerance to canvas px (`screenPx / scale`)
 * so snapping feels identical at every zoom level.
 *
 * Snap targets are sibling rectangles PLUS the canvas frame edges and
 * centre lines (the bounded canvas gives us those anchors). The closest
 * anchor within `tolerance` wins (ties keep the first found), the whole
 * (or dragged-edge) rect shifts onto it — a crisp HARD snap, no easing.
 */

/** A `{x,y,w,h}` rectangle in canvas pixels. */
export interface SnapRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SnapGuide {
  axis: 'x' | 'y';
  /** Canvas-px position of the guide on its axis. */
  pos: number;
}

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** Canvas dimensions used to add frame edges + centre as snap targets. */
export interface CanvasBounds {
  w: number;
  h: number;
}

export interface SnapResult {
  rect: SnapRect;
  guides: SnapGuide[];
}

/** Default minimum extent a resize may collapse a rect to (composition's
 *  MIN_ITEM_SIZE). Callers may pass their own. */
export const DEFAULT_MIN_SIZE = 16;

interface Hit {
  delta: number;
  pos: number;
}

/**
 * Multiplier applied to `tolerance` to get the CROSSING catch radius (how far
 * PAST an alignment line a fast drag may overshoot and still get caught). The
 * proximity zone (`tolerance`) only fires when a sampled frame lands inside the
 * narrow band; at real drag speed the pointer jumps OVER a thin band between
 * frames and never snaps. Crossing detection fixes that: if the anchor's path
 * since the previous frame straddled a target, it's a hit — but only when the
 * anchor ended within `tolerance * CROSS_TOL_FACTOR` of the line, so a
 * deliberate fast drag ACROSS the canvas (which overshoots far) doesn't stick
 * to every line it blows past.
 */
const CROSS_TOL_FACTOR = 3;

/**
 * Find the closest target to any anchor, within `tolerance` (proximity) — OR,
 * when `moveDelta` is supplied (the anchor's displacement since the previous
 * frame), a target the anchor's path [a - moveDelta, a] CROSSED, provided the
 * anchor ended within `crossTol` of it. Proximity always wins ties since it has
 * the smaller |delta|. `moveDelta === 0` (no movement / no history) → proximity
 * only, identical to the original behaviour.
 */
function bestHit(
  anchors: number[],
  targets: number[],
  tol: number,
  moveDelta = 0,
  crossTol = 0,
): Hit | null {
  let best: Hit | null = null;
  for (const a of anchors) {
    for (const t of targets) {
      const d = t - a;
      const ad = Math.abs(d);
      let ok = ad <= tol;
      if (!ok && moveDelta !== 0 && crossTol > tol) {
        const prevA = a - moveDelta;
        const lo = prevA < a ? prevA : a;
        const hi = prevA < a ? a : prevA;
        if (t >= lo && t <= hi && ad <= crossTol) ok = true;
      }
      if (ok && (best === null || ad < Math.abs(best.delta))) {
        best = { delta: d, pos: t };
      }
    }
  }
  return best;
}

function xTargets(siblings: SnapRect[], canvas: CanvasBounds): number[] {
  const t: number[] = [0, canvas.w / 2, canvas.w];
  for (const s of siblings) t.push(s.x, s.x + s.w / 2, s.x + s.w);
  return t;
}

function yTargets(siblings: SnapRect[], canvas: CanvasBounds): number[] {
  const t: number[] = [0, canvas.h / 2, canvas.h];
  for (const s of siblings) t.push(s.y, s.y + s.h / 2, s.y + s.h);
  return t;
}

/**
 * Snap a freely-moved rectangle (leading edge / centre / trailing edge per axis).
 *
 * `prev` is the UNSNAPPED proposed rect from the previous drag frame. When
 * supplied it enables segment-crossing snapping (see `bestHit`): a fast drag
 * whose pointer jumps over a thin proximity band between frames still catches
 * the alignment line its path crossed. Omit `prev` (or pass the same rect) for
 * the original proximity-only behaviour — existing callers are unaffected.
 */
export function snapForMove(
  proposed: SnapRect,
  siblings: SnapRect[],
  canvas: CanvasBounds,
  tolerance: number,
  prev?: SnapRect,
): SnapResult {
  const guides: SnapGuide[] = [];
  let { x, y } = proposed;
  const { w, h } = proposed;

  // Per-axis anchor displacement since the previous frame (all three x-anchors
  // shift by the same dx during a move, since w/h are frozen). Drives crossing.
  const crossTol = tolerance * CROSS_TOL_FACTOR;
  const dxMove = prev ? proposed.x - prev.x : 0;
  const dyMove = prev ? proposed.y - prev.y : 0;

  const xHit = bestHit(
    [proposed.x, proposed.x + w / 2, proposed.x + w],
    xTargets(siblings, canvas),
    tolerance,
    dxMove,
    crossTol,
  );
  if (xHit) {
    x = proposed.x + xHit.delta;
    guides.push({ axis: 'x', pos: xHit.pos });
  }

  const yHit = bestHit(
    [proposed.y, proposed.y + h / 2, proposed.y + h],
    yTargets(siblings, canvas),
    tolerance,
    dyMove,
    crossTol,
  );
  if (yHit) {
    y = proposed.y + yHit.delta;
    guides.push({ axis: 'y', pos: yHit.pos });
  }

  return { rect: { x, y, w, h }, guides };
}

/** Snap a resized rectangle. Only the edges the handle drags snap. */
export function snapForResize(
  proposed: SnapRect,
  handle: ResizeHandle,
  siblings: SnapRect[],
  canvas: CanvasBounds,
  tolerance: number,
  minSize: number = DEFAULT_MIN_SIZE,
  prev?: SnapRect,
): SnapResult {
  const guides: SnapGuide[] = [];
  let { x, y, w, h } = proposed;

  const movesLeft = handle.includes('w');
  const movesRight = handle.includes('e');
  const movesTop = handle.includes('n');
  const movesBottom = handle.includes('s');

  // Crossing support for the dragged edge (see snapForMove / bestHit): the
  // moving edge's displacement since the previous frame lets a fast resize
  // still catch an alignment line it overshot.
  const crossTol = tolerance * CROSS_TOL_FACTOR;
  const pl = prev ? prev.x : x;
  const pr = prev ? prev.x + prev.w : x + w;
  const pt = prev ? prev.y : y;
  const pb = prev ? prev.y + prev.h : y + h;

  if (movesLeft) {
    const hit = bestHit([x], xTargets(siblings, canvas), tolerance, prev ? x - pl : 0, crossTol);
    if (hit) {
      const right = x + w;
      x = hit.pos;
      w = right - x;
      guides.push({ axis: 'x', pos: hit.pos });
    }
  }
  if (movesRight) {
    const hit = bestHit([x + w], xTargets(siblings, canvas), tolerance, prev ? x + w - pr : 0, crossTol);
    if (hit) {
      w = hit.pos - x;
      guides.push({ axis: 'x', pos: hit.pos });
    }
  }
  if (movesTop) {
    const hit = bestHit([y], yTargets(siblings, canvas), tolerance, prev ? y - pt : 0, crossTol);
    if (hit) {
      const bottom = y + h;
      y = hit.pos;
      h = bottom - y;
      guides.push({ axis: 'y', pos: hit.pos });
    }
  }
  if (movesBottom) {
    const hit = bestHit([y + h], yTargets(siblings, canvas), tolerance, prev ? y + h - pb : 0, crossTol);
    if (hit) {
      h = hit.pos - y;
      guides.push({ axis: 'y', pos: hit.pos });
    }
  }

  if (w < minSize) {
    if (movesLeft) x = x + w - minSize;
    w = minSize;
  }
  if (h < minSize) {
    if (movesTop) y = y + h - minSize;
    h = minSize;
  }

  return { rect: { x, y, w, h }, guides };
}

export function enforceMinSize(
  rect: SnapRect,
  minSize: number = DEFAULT_MIN_SIZE,
): SnapRect {
  return {
    x: rect.x,
    y: rect.y,
    w: Math.max(minSize, rect.w),
    h: Math.max(minSize, rect.h),
  };
}
