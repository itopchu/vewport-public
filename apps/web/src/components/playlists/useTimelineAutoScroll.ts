'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';

/** Distance (px) from a container edge inside which a drag auto-scrolls. */
export const AUTO_SCROLL_EDGE_PX = 40;
/** Fastest auto-scroll speed, in px per animation frame (pointer at/past the edge). */
export const AUTO_SCROLL_MAX_STEP_PX = 24;

export interface TimelineAutoScrollHandle {
  /** Call on pointerdown (with pointer capture) to begin edge tracking. */
  start: (clientX: number) => void;
  /** Call on every pointermove so the loop knows where the pointer is. */
  update: (clientX: number) => void;
  /** Call on pointerup / pointercancel; also runs on unmount. */
  stop: () => void;
}

interface AutoScrollState {
  clientX: number;
  raf: number;
}

/**
 * Edge auto-scroll for pointer-captured drags inside the playlist
 * timeline's horizontal scroll container (playhead scrub, ruler seek,
 * clip resize). dnd-kit's reorder drags have their own auto-scroll and
 * do NOT go through this hook.
 *
 * While a drag is active, a rAF loop measures the container each frame;
 * when the last-known pointer x is within {@link AUTO_SCROLL_EDGE_PX} of
 * either edge it nudges `scrollLeft` proportionally to the overshoot AND
 * re-invokes `onFrame(lastClientX)`. That second part matters: pointer
 * events do not fire while the pointer is stationary, so without the
 * re-invoke the playhead/clip edge would freeze at the viewport edge
 * while the content scrolled out from under it. `onFrame` callbacks
 * (e.g. `seekFromClientX`) re-measure their reference rect fresh, so the
 * scrolled distance is picked up automatically.
 */
export function useTimelineAutoScroll(
  scrollRef: React.RefObject<HTMLElement | null>,
  onFrame: (clientX: number) => void,
): TimelineAutoScrollHandle {
  const stateRef = useRef<AutoScrollState | null>(null);
  // Latest onFrame without restarting the loop when the callback identity
  // changes mid-drag (its deps — snap targets, zoom — can change under us).
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  const stop = useCallback((): void => {
    const st = stateRef.current;
    if (st) cancelAnimationFrame(st.raf);
    stateRef.current = null;
  }, []);

  const tick = useCallback((): void => {
    const st = stateRef.current;
    const el = scrollRef.current;
    if (!st) return;
    if (el) {
      const rect = el.getBoundingClientRect();
      const leftOver = rect.left + AUTO_SCROLL_EDGE_PX - st.clientX;
      const rightOver = st.clientX - (rect.right - AUTO_SCROLL_EDGE_PX);
      let delta = 0;
      if (rightOver > 0) {
        delta =
          (Math.min(rightOver, AUTO_SCROLL_EDGE_PX) / AUTO_SCROLL_EDGE_PX) *
          AUTO_SCROLL_MAX_STEP_PX;
      } else if (leftOver > 0) {
        delta =
          (-Math.min(leftOver, AUTO_SCROLL_EDGE_PX) / AUTO_SCROLL_EDGE_PX) *
          AUTO_SCROLL_MAX_STEP_PX;
      }
      if (delta !== 0) {
        const before = el.scrollLeft;
        el.scrollLeft = before + delta;
        // Only re-derive positions when we actually moved — at the scroll
        // range's ends the browser clamps and nothing changed.
        if (el.scrollLeft !== before) onFrameRef.current(st.clientX);
      }
    }
    st.raf = requestAnimationFrame(tick);
  }, [scrollRef]);

  const start = useCallback(
    (clientX: number): void => {
      stop();
      stateRef.current = { clientX, raf: requestAnimationFrame(tick) };
    },
    [stop, tick],
  );

  const update = useCallback((clientX: number): void => {
    const st = stateRef.current;
    if (st) st.clientX = clientX;
  }, []);

  // Never leave a rAF loop running past unmount.
  useEffect(() => stop, [stop]);

  // Stable handle identity so consumers can list it in useCallback deps
  // without their handlers churning every render.
  return useMemo(() => ({ start, update, stop }), [start, update, stop]);
}
