import type { VideoWallRect } from '@vewport/shared-types';
import { MIN_ITEM_SIZE } from '@/stores/videoWallEditorStore';

/**
 * Pure snapping geometry for the layout editor. Everything here works in
 * the layout's logical pixel space; the caller converts a screen-pixel
 * tolerance to logical px (`screenPx / scale`) so snapping feels the
 * same at every zoom level.
 *
 * The layout canvas is an unbounded playground, so snap targets are
 * whatever rects the caller pools: every other item's edges and centres
 * PLUS the bounded virtual-canvas frame, which `VideoWallCanvas` appends
 * to the sibling pool so items snap to the camera area's edges, centre
 * lines and corners too. Items can sit anywhere — including at negative
 * coordinates — so nothing here clamps geometry.
 */

/** A single alignment guide line to draw while dragging. */
export interface SnapGuide {
  axis: 'x' | 'y';
  /** Logical-px position of the guide on its axis. */
  pos: number;
}

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface Hit {
  delta: number;
  pos: number;
}

/** The best (closest, within tolerance) snap of any anchor onto any target. */
function bestHit(anchors: number[], targets: number[], tol: number): Hit | null {
  let best: Hit | null = null;
  for (const a of anchors) {
    for (const t of targets) {
      const d = t - a;
      if (
        Math.abs(d) <= tol &&
        (best === null || Math.abs(d) < Math.abs(best.delta))
      ) {
        best = { delta: d, pos: t };
      }
    }
  }
  return best;
}

/** X-axis snap targets: every sibling's left, centre, and right. */
function xTargets(siblings: VideoWallRect[]): number[] {
  const t: number[] = [];
  for (const s of siblings) {
    t.push(s.x, s.x + s.w / 2, s.x + s.w);
  }
  return t;
}

/** Y-axis snap targets: every sibling's top, centre, and bottom. */
function yTargets(siblings: VideoWallRect[]): number[] {
  const t: number[] = [];
  for (const s of siblings) {
    t.push(s.y, s.y + s.h / 2, s.y + s.h);
  }
  return t;
}

export interface SnapResult {
  rect: VideoWallRect;
  guides: SnapGuide[];
}

/**
 * Snap a freely-dragged (moved, not resized) rectangle. All three
 * anchors per axis — leading edge, centre, trailing edge — compete; the
 * closest match wins and shifts the whole rect.
 */
export function snapForMove(
  proposed: VideoWallRect,
  siblings: VideoWallRect[],
  tolerance: number,
): SnapResult {
  const guides: SnapGuide[] = [];
  let { x, y } = proposed;
  const { w, h } = proposed;

  const xHit = bestHit(
    [proposed.x, proposed.x + w / 2, proposed.x + w],
    xTargets(siblings),
    tolerance,
  );
  if (xHit) {
    x = proposed.x + xHit.delta;
    guides.push({ axis: 'x', pos: xHit.pos });
  }

  const yHit = bestHit(
    [proposed.y, proposed.y + h / 2, proposed.y + h],
    yTargets(siblings),
    tolerance,
  );
  if (yHit) {
    y = proposed.y + yHit.delta;
    guides.push({ axis: 'y', pos: yHit.pos });
  }

  return { rect: { x, y, w, h }, guides };
}

/**
 * Snap a resized rectangle. Only the edges the `handle` actually drags
 * snap — a south-east handle snaps the right and bottom edges, a north
 * handle only the top edge, etc. Minimum size is enforced after snap.
 */
export function snapForResize(
  proposed: VideoWallRect,
  handle: ResizeHandle,
  siblings: VideoWallRect[],
  tolerance: number,
): SnapResult {
  const guides: SnapGuide[] = [];
  let { x, y, w, h } = proposed;

  const movesLeft = handle.includes('w');
  const movesRight = handle.includes('e');
  const movesTop = handle.includes('n');
  const movesBottom = handle.includes('s');

  if (movesLeft) {
    const hit = bestHit([x], xTargets(siblings), tolerance);
    if (hit) {
      const right = x + w;
      x = hit.pos;
      w = right - x;
      guides.push({ axis: 'x', pos: hit.pos });
    }
  }
  if (movesRight) {
    const hit = bestHit([x + w], xTargets(siblings), tolerance);
    if (hit) {
      w = hit.pos - x;
      guides.push({ axis: 'x', pos: hit.pos });
    }
  }
  if (movesTop) {
    const hit = bestHit([y], yTargets(siblings), tolerance);
    if (hit) {
      const bottom = y + h;
      y = hit.pos;
      h = bottom - y;
      guides.push({ axis: 'y', pos: hit.pos });
    }
  }
  if (movesBottom) {
    const hit = bestHit([y + h], yTargets(siblings), tolerance);
    if (hit) {
      h = hit.pos - y;
      guides.push({ axis: 'y', pos: hit.pos });
    }
  }

  // Enforce a minimum size; a snap that collapsed the rect anchors back
  // to the non-moving edge.
  if (w < MIN_ITEM_SIZE) {
    if (movesLeft) x = x + w - MIN_ITEM_SIZE;
    w = MIN_ITEM_SIZE;
  }
  if (h < MIN_ITEM_SIZE) {
    if (movesTop) y = y + h - MIN_ITEM_SIZE;
    h = MIN_ITEM_SIZE;
  }

  return { rect: { x, y, w, h }, guides };
}

/** Enforce only the minimum size; the playground has no outer bounds. */
export function enforceMinSize(rect: VideoWallRect): VideoWallRect {
  return {
    x: rect.x,
    y: rect.y,
    w: Math.max(MIN_ITEM_SIZE, rect.w),
    h: Math.max(MIN_ITEM_SIZE, rect.h),
  };
}
