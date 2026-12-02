'use client';

import { useEffect } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import { useDesignerStore } from '@/stores/designerStore';
import {
  snapForMove,
  snapForResize,
  type ResizeHandle,
  type SnapGuide,
  type SnapRect,
} from '@/components/shared/editor/canvas-snap';

// Snap tolerance in SCREEN pixels. A touch wider than the Composition
// editor's 6px so element-to-element alignment engages more readily during
// real (faster) designer drags; combined with the segment-crossing in
// canvas-snap.ts (which catches drags that jump OVER this band between
// frames), this is what makes border/corner snapping reliably "grab".
// Converted to canvas px per-event via the live zoom so the pull feels the
// same at every zoom level.
const SNAP_SCREEN_PX = 8;
// Minimum box extent (canvas px) a resize snap may collapse an edge to.
const MIN_RESIZE_PX = 8;
const GUIDE_COLOR = '#22d3ee'; // canvas paint (theme-independent), high-contrast cyan

interface FabricRect {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface FabricObjectLike {
  getBoundingRect: (absolute?: boolean, calculate?: boolean) => FabricRect;
  left?: number;
  top?: number;
  scaleX?: number;
  scaleY?: number;
  visible?: boolean;
  selectable?: boolean;
  excludeFromExport?: boolean;
  setCoords: () => void;
  set: (o: Record<string, unknown>) => void;
}
/** Superset event shape covering both `object:moving` (target only) and
 *  `object:scaling` (which also carries the dragged `transform.corner`). */
interface FabricTransformEvent {
  target?: FabricObjectLike;
  transform?: { corner?: string };
}
interface FabricCanvasLike {
  getObjects: () => FabricObjectLike[];
  contextTop: CanvasRenderingContext2D | null;
  /** Set by Fabric while a group-select (rubber-band) drag is in
   *  progress; null otherwise. Used to yield contextTop to the marquee. */
  _groupSelector?: unknown;
  viewportTransform?: number[];
  getRetinaScaling?: () => number;
  clearContext: (ctx: CanvasRenderingContext2D) => void;
  requestRenderAll: () => void;
  on: (evt: string, cb: (e: FabricTransformEvent) => void) => void;
  off: (evt: string, cb: (e: FabricTransformEvent) => void) => void;
}

/** Map a Fabric resize handle (`transform.corner`) to a shared ResizeHandle. */
function cornerToHandle(corner: string | undefined): ResizeHandle | null {
  switch (corner) {
    case 'tl':
      return 'nw';
    case 'tr':
      return 'ne';
    case 'bl':
      return 'sw';
    case 'br':
      return 'se';
    case 'ml':
      return 'w';
    case 'mr':
      return 'e';
    case 'mt':
      return 'n';
    case 'mb':
      return 's';
    default:
      return null;
  }
}

/**
 * Designer snapping — now the SAME system as the Composition canvas. While
 * dragging OR resizing (and only when the magnet, default ON, is enabled)
 * the moving element's edges/centre hard-snap to the other elements AND the
 * page edges/centre within a zoom-invariant tolerance, the result is
 * ROUNDED to whole canvas px, and transient guide lines are painted on the
 * canvas's `contextTop` (the selection overlay — never enters the object
 * model, history, serialization or the exported design).
 *
 * The geometry is the shared, pure `snapForMove` / `snapForResize`
 * (`components/shared/editor/canvas-snap`); this hook is the thin Fabric
 * glue that mirrors how `PlacementItem` applies the same functions in the
 * Composition editor.
 */
export function useAlignmentGuides(engine: DesignEngine | null): void {
  useEffect(() => {
    if (!engine) return;
    const canvas = engine.getCanvas() as unknown as FabricCanvasLike;
    let guides: SnapGuide[] = [];
    // Previous-frame UNSNAPPED proposal per gesture — feeds segment-crossing
    // so a fast drag that jumps over an alignment line still snaps. Reset when
    // the dragged/scaled target changes or the gesture ends (see clear()).
    let prevMoveRect: SnapRect | null = null;
    let prevResizeRect: SnapRect | null = null;
    let moveTarget: FabricObjectLike | null = null;
    let resizeTarget: FabricObjectLike | null = null;

    const boxOf = (o: FabricObjectLike): FabricRect =>
      o.getBoundingRect(true, true);

    // Screen-px tolerance → canvas px at the current zoom (matches the
    // Composition editor's `SNAP_SCREEN_PX / scale`).
    const tolerance = (): number => {
      const scale = canvas.viewportTransform?.[0] ?? 1;
      return SNAP_SCREEN_PX / (scale > 0 ? scale : 1);
    };

    // Sibling rects = every OTHER selectable, exported, visible object's
    // bounding box as a {x,y,w,h}. The page frame edges/centre are added by
    // snapForMove/snapForResize from the canvas bounds, so they aren't
    // pooled here.
    const siblingsOf = (target: FabricObjectLike): SnapRect[] =>
      canvas
        .getObjects()
        .filter(
          (o) =>
            o !== target &&
            o.selectable !== false &&
            o.excludeFromExport !== true &&
            o.visible !== false,
        )
        .map((o) => {
          const b = boxOf(o);
          return { x: b.left, y: b.top, w: b.width, h: b.height };
        });

    const onMoving = (e: FabricTransformEvent): void => {
      const target = e.target;
      if (!target) return;
      if (!useDesignerStore.getState().smartSnapEnabled) {
        guides = [];
        return;
      }
      // ── Refresh the bounding-box cache BEFORE reading it (parity fix). ──
      // Fabric's drag handler sets target.left/top FRESH each frame to the
      // raw pointer position (`x - offsetX`, the offset frozen at drag
      // start) and fires `object:moving` WITHOUT calling setCoords() first.
      // `getBoundingRect()` returns the cached `aCoords`, which still holds
      // the PREVIOUS frame's box — and that box already carries the previous
      // frame's snap (our own setCoords below baked it in). Snapping that
      // stale, already-snapped box feeds the last snap back into this frame's
      // proposal: the magnet lags one frame, pulls mushily and releases late.
      // setCoords() here recomputes aCoords from the freshly-set (unsnapped)
      // left/top, so `proposed` becomes the pure pointer-intended position —
      // exactly the `startRect + total-pointer-delta` the Composition editor
      // feeds its snapper. Result: crisp, lag-free engage/release at parity.
      target.setCoords();
      const b = boxOf(target);
      const proposed: SnapRect = { x: b.left, y: b.top, w: b.width, h: b.height };
      const { width: cw, height: ch } = engine.getCanvasSize();
      // New gesture (target changed) → drop stale crossing history so the
      // first frame of a fresh drag can't snap to where the LAST drag was.
      if (target !== moveTarget) {
        moveTarget = target;
        prevMoveRect = null;
      }
      const { rect, guides: g } = snapForMove(
        proposed,
        siblingsOf(target),
        { w: cw, h: ch },
        tolerance(),
        prevMoveRect ?? undefined,
      );
      // Remember THIS frame's pure (pre-snap) proposal for next frame's
      // crossing test.
      prevMoveRect = proposed;
      // Round to whole canvas px (Composition parity), then shift the
      // object so its bounding box lands on the snapped rect.
      const dx = Math.round(rect.x) - b.left;
      const dy = Math.round(rect.y) - b.top;
      if (dx !== 0 || dy !== 0) {
        target.set({
          left: (target.left ?? 0) + dx,
          top: (target.top ?? 0) + dy,
        });
        target.setCoords();
      }
      guides = g;
    };

    // Resize snapping. Fabric scales by mutating scaleX/scaleY (and shifts
    // left/top by the grabbed corner), so we snap the dragged edge in
    // canvas space via the shared snapForResize, then convert the snapped
    // bounding box back into scale + position. The leftover scale is baked
    // into fontSize/width on `object:modified` for Textboxes (DesignEngine).
    const onScaling = (e: FabricTransformEvent): void => {
      const target = e.target;
      if (!target) return;
      if (!useDesignerStore.getState().smartSnapEnabled) {
        guides = [];
        return;
      }
      const handle = cornerToHandle(e.transform?.corner);
      if (!handle) return;

      // Same stale-aCoords refresh as onMoving (see the comment there): read
      // the freshly-scaled box, not the previous frame's already-snapped one.
      target.setCoords();
      const b = boxOf(target);
      const proposed: SnapRect = { x: b.left, y: b.top, w: b.width, h: b.height };
      const { width: cw, height: ch } = engine.getCanvasSize();
      if (target !== resizeTarget) {
        resizeTarget = target;
        prevResizeRect = null;
      }
      const { rect, guides: g } = snapForResize(
        proposed,
        handle,
        siblingsOf(target),
        { w: cw, h: ch },
        tolerance(),
        MIN_RESIZE_PX,
        prevResizeRect ?? undefined,
      );
      prevResizeRect = proposed;

      const nw = Math.max(MIN_RESIZE_PX, Math.round(rect.w));
      const nh = Math.max(MIN_RESIZE_PX, Math.round(rect.h));
      const ratioX = b.width > 0 ? nw / b.width : 1;
      const ratioY = b.height > 0 ? nh / b.height : 1;
      const dx = Math.round(rect.x) - b.left;
      const dy = Math.round(rect.y) - b.top;
      if (ratioX !== 1 || ratioY !== 1 || dx !== 0 || dy !== 0) {
        target.set({
          scaleX: (target.scaleX ?? 1) * ratioX,
          scaleY: (target.scaleY ?? 1) * ratioY,
          left: (target.left ?? 0) + dx,
          top: (target.top ?? 0) + dy,
        });
        target.setCoords();
      }
      guides = g;
    };

    const draw = (): void => {
      const ctx = canvas.contextTop;
      const vt = canvas.viewportTransform;
      if (!ctx || !vt) return;
      // Yield contextTop to Fabric while a group-select (rubber-band) drag
      // is active — Fabric paints the marquee there and fires `after:render`
      // afterwards, so clearing here would erase it every frame. Guides
      // never coincide with a marquee (they need a moving/scaling object,
      // when no group selector is set), so skipping is safe.
      if (canvas._groupSelector) return;
      // Always erase first so an empty-guides state leaves a clean overlay.
      canvas.clearContext(ctx);
      if (guides.length === 0) return;
      const { width: cw, height: ch } = engine.getCanvasSize();
      const r = canvas.getRetinaScaling ? canvas.getRetinaScaling() : 1;
      const sx = (x: number): number => (x * vt[0]! + vt[4]!) * r;
      const sy = (y: number): number => (y * vt[3]! + vt[5]!) * r;
      ctx.save();
      ctx.lineWidth = 1;
      ctx.strokeStyle = GUIDE_COLOR;
      for (const g of guides) {
        ctx.beginPath();
        if (g.axis === 'x') {
          // Full-height vertical line across the page (Composition parity).
          ctx.moveTo(sx(g.pos), sy(0));
          ctx.lineTo(sx(g.pos), sy(ch));
        } else {
          ctx.moveTo(sx(0), sy(g.pos));
          ctx.lineTo(sx(cw), sy(g.pos));
        }
        ctx.stroke();
      }
      ctx.restore();
    };

    const clear = (): void => {
      guides = [];
      // End of gesture — forget the crossing history so the next drag starts
      // clean (no snap to the previous drag's path).
      prevMoveRect = null;
      prevResizeRect = null;
      moveTarget = null;
      resizeTarget = null;
      // Wipe the overlay immediately so stale guide lines never persist past
      // drag-end, then request a render to repaint the rest.
      const ctx = canvas.contextTop;
      if (ctx) canvas.clearContext(ctx);
      canvas.requestRenderAll();
    };

    canvas.on('object:moving', onMoving);
    canvas.on('object:scaling', onScaling);
    canvas.on('after:render', draw);
    canvas.on('mouse:up', clear);
    canvas.on('object:modified', clear);
    canvas.on('selection:cleared', clear);
    return () => {
      canvas.off('object:moving', onMoving);
      canvas.off('object:scaling', onScaling);
      canvas.off('after:render', draw);
      canvas.off('mouse:up', clear);
      canvas.off('object:modified', clear);
      canvas.off('selection:cleared', clear);
    };
  }, [engine]);
}
