'use client';

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

export interface CanvasWheelZoomOptions {
  /** The scrollable viewport element (`overflow-auto`). */
  scrollRef: RefObject<HTMLElement | null>;
  /**
   * The content element whose `getBoundingClientRect()` defines where world
   * coordinate `origin` sits on screen. For a fixed-frame canvas this is the
   * frame; for a scroll-world canvas it is the translated inner layer.
   */
  innerRef: RefObject<HTMLElement | null>;
  /** Current zoom (screen-px per world-px). */
  zoom: number;
  /** Store setter — expected to clamp; the hook also guards `[min,max]`. */
  setZoom: (zoom: number) => void;
  /** Clamp bounds (also short-circuits a no-op wheel at an extreme). */
  min?: number;
  max?: number;
  /**
   * World-space coordinate that maps to the inner element's top-left. A
   * fixed-frame canvas leaves this `{x:0,y:0}`; a scroll-world canvas passes
   * its `{originX, originY}` so the cursor anchor math accounts for it.
   */
  origin?: { x: number; y: number };
  /** Multiplicative step per wheel tick (default 1.1 = ±10%). */
  factor?: number;
  /**
   * Optional escape hatch for hosts whose zoom is NOT a DOM/CSS scale of
   * `innerRef` (e.g. the Fabric designer, which zooms via the canvas's
   * internal `viewportTransform` and keeps the `<canvas>` element
   * viewport-sized). When provided, the hook still owns the SHARED input
   * mechanics — capture-phase listener, Ctrl/Cmd/Alt detection, `factor`
   * step, `[min,max]` clamp — but instead of the default `setZoom` + DOM
   * scroll re-anchor it hands the computed next-zoom and cursor client
   * coords to this callback, which applies the zoom in the host's own model
   * (anchoring the world point under the cursor itself). `setZoom`,
   * `innerRef`, `origin` and the re-anchor layout-effect are unused on this
   * path, so existing DOM-scale callers (composition, video-wall) are
   * completely unaffected.
   */
  applyZoomAtCursor?: (
    nextZoom: number,
    clientX: number,
    clientY: number,
  ) => void;
}

/**
 * Reusable "zoom the canvas around the cursor" wheel mechanic for the
 * scroll-viewport editors (composition composer + video-wall editor).
 *
 * Why a native capture-phase listener instead of React's `onWheel`: React's
 * synthetic wheel event is passive, so `preventDefault()` is a no-op and the
 * browser's native Ctrl+wheel **page zoom** still fires. Attaching a native
 * `wheel` listener with `{ passive: false, capture: true }` intercepts the
 * event before the browser (and the container's own scroll) act on it.
 *
 * Zoom-around-cursor: the world point under the cursor is captured before the
 * zoom changes, then a layout-effect re-anchors `scrollLeft/scrollTop` so that
 * point stays glued to the cursor after the content re-lays-out. When the
 * content is smaller than the viewport (no scroll room) the adjustment clamps
 * to 0 and the canvas simply scales in place — correct for both states.
 *
 * The hook owns ONLY wheel-zoom + the re-anchor; button zoom, fit-to-view,
 * panning and selection stay with the host. Modifier: Ctrl / Cmd / Alt.
 */
export function useCanvasWheelZoom({
  scrollRef,
  innerRef,
  zoom,
  setZoom,
  min = 0.05,
  max = 4,
  origin,
  factor = 1.1,
  applyZoomAtCursor,
}: CanvasWheelZoomOptions): void {
  const ox = origin?.x ?? 0;
  const oy = origin?.y ?? 0;

  // Live view state for the once-attached native listener to read without
  // re-attaching every render.
  const stateRef = useRef({ zoom, ox, oy });
  stateRef.current = { zoom, ox, oy };
  // Same live-ref treatment for the optional host applier, so the once-
  // attached listener always calls the latest closure without re-binding.
  const applyRef = useRef(applyZoomAtCursor);
  applyRef.current = applyZoomAtCursor;

  const anchorRef = useRef<{
    worldX: number;
    worldY: number;
    clientX: number;
    clientY: number;
  } | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    // Stabilize the manual scroll re-anchor below. Two browser behaviours
    // otherwise make zoom "vibrate"/jitter — and they get worse when the user
    // has hardware acceleration OFF (software compositing repaints the reflow
    // slower, so the oscillation is visible):
    //   1. `overflow-anchor` — the browser's automatic scroll anchoring tries
    //      to keep its OWN reference element in place and fights our explicit
    //      `scrollLeft/scrollTop` adjustment, producing an oscillation.
    //   2. `scroll-behavior: smooth` — would animate our re-anchor over several
    //      frames, so the content visibly slides/judders during a rapid zoom.
    // Forcing anchor off + instant scroll makes the re-anchor land in the same
    // frame as the resize. Both are hardware-acceleration-independent.
    el.style.setProperty('overflow-anchor', 'none');
    el.style.setProperty('scroll-behavior', 'auto');

    function onWheel(e: WheelEvent): void {
      if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
      // Suppress native page zoom + the container's sideways scroll.
      e.preventDefault();
      e.stopPropagation();
      const { zoom: z, ox: cx, oy: cy } = stateRef.current;
      const next = Math.min(
        max,
        Math.max(min, z * (e.deltaY < 0 ? factor : 1 / factor)),
      );
      if (next === z) return;
      // Host-applied path (Fabric designer): let the host anchor + apply.
      const apply = applyRef.current;
      if (apply) {
        apply(next, e.clientX, e.clientY);
        return;
      }
      // Default DOM-scale path: capture the world point under the cursor,
      // bump zoom, then re-anchor scroll in the layout-effect below.
      const inner = innerRef.current;
      if (!inner) return;
      const rect = inner.getBoundingClientRect();
      const worldX = (e.clientX - rect.left) / z + cx;
      const worldY = (e.clientY - rect.top) / z + cy;
      anchorRef.current = {
        worldX,
        worldY,
        clientX: e.clientX,
        clientY: e.clientY,
      };
      setZoom(next);
    }

    el.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () =>
      el.removeEventListener('wheel', onWheel, {
        capture: true,
      } as EventListenerOptions);
  }, [scrollRef, innerRef, setZoom, min, max, factor]);

  // After the zoom change re-lays-out the content, scroll so the captured
  // world point sits back under the cursor.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const container = scrollRef.current;
    const inner = innerRef.current;
    if (!anchor || !container || !inner) return;
    anchorRef.current = null;
    const rect = inner.getBoundingClientRect();
    const anchorClientX = rect.left + (anchor.worldX - ox) * zoom;
    const anchorClientY = rect.top + (anchor.worldY - oy) * zoom;
    container.scrollLeft += anchorClientX - anchor.clientX;
    container.scrollTop += anchorClientY - anchor.clientY;
  }, [scrollRef, innerRef, zoom, ox, oy]);
}
