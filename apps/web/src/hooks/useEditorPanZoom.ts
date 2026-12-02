'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * useEditorPanZoom — Space-hold + middle-mouse drag panning for the
 * scroll-container canvas editors (composition composer + video-wall
 * layout editor). Brings their navigation up to parity with the
 * designer's CanvasViewport, which implements the same two gestures
 * against its engine-backed scroll model:
 *
 *   - Hold Space → grab cursor; left-drag pans by scrolling the container.
 *   - Middle-mouse drag pans regardless of Space (with the capture-phase
 *     `mousedown`/`auxclick` preventDefault that stops Windows browsers'
 *     native autoscroll gizmo and middle-click paste).
 *
 * Space is ignored while focus is in an input / textarea / select /
 * contenteditable so typing never arms a pan. Pan-initiating presses are
 * intercepted in the CAPTURE phase with `stopPropagation`, so the host's
 * selection / drag handlers on the canvas never fire mid-pan.
 *
 * The hook owns the container's cursor (grab/grabbing) while a gesture
 * is possible/active and restores it after. Wheel-zoom stays with
 * `useCanvasWheelZoom`; this hook is panning only.
 */

interface EditorPanZoomOptions {
  /** The scrollable viewport element (`overflow-auto`). */
  scrollRef: RefObject<HTMLElement | null>;
  /** Master switch (e.g. while a modal owns the pointer). Default on. */
  enabled?: boolean;
}

export interface EditorPanZoomState {
  /** True while Space is held (outside text inputs). */
  spaceHeld: boolean;
  /** True while a pan drag is in flight. */
  isPanning: boolean;
}

type PanTrigger = 'space' | 'middle';

interface PanState {
  trigger: PanTrigger;
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function useEditorPanZoom({
  scrollRef,
  enabled = true,
}: EditorPanZoomOptions): EditorPanZoomState {
  const [spaceHeld, setSpaceHeld] = useState<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const panRef = useRef<PanState | null>(null);
  // Mirror for the once-attached native listeners.
  const spaceHeldRef = useRef<boolean>(false);
  spaceHeldRef.current = spaceHeld;

  // ── Space tracking (window-level) ──────────────────────────────────
  useEffect(() => {
    if (!enabled) return undefined;

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.code !== 'Space') return;
      if (isTypingTarget(e.target)) return;
      setSpaceHeld(true);
    };
    const endSpace = (): void => {
      setSpaceHeld(false);
      if (panRef.current?.trigger === 'space') {
        panRef.current = null;
        setIsPanning(false);
      }
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code !== 'Space') return;
      endSpace();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    // Reset if the window loses focus mid-press (alt-tab, devtools).
    window.addEventListener('blur', endSpace);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', endSpace);
    };
  }, [enabled]);

  // ── Pan start (container, capture phase) ───────────────────────────
  useEffect(() => {
    if (!enabled) return undefined;
    const el = scrollRef.current;
    if (!el) return undefined;

    const beginPan = (trigger: PanTrigger, e: PointerEvent): void => {
      panRef.current = {
        trigger,
        startX: e.clientX,
        startY: e.clientY,
        startScrollLeft: el.scrollLeft,
        startScrollTop: el.scrollTop,
      };
      setIsPanning(true);
    };

    const onPointerDown = (e: PointerEvent): void => {
      // Middle-mouse drag pans regardless of Space state.
      if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
        beginPan('middle', e);
        return;
      }
      if (e.button === 0 && spaceHeldRef.current) {
        e.preventDefault();
        e.stopPropagation();
        beginPan('space', e);
      }
    };

    // Windows Chrome/Firefox arm a native "autoscroll" gizmo on a
    // middle-button mousedown over a scrollable container — a NON-PASSIVE,
    // CAPTURE-phase preventDefault is what reliably cancels it. The
    // matching `auxclick` preventDefault stops middle-click paste /
    // open-in-new-tab on release. (Same guard as the designer viewport.)
    const onMouseDownCapture = (e: MouseEvent): void => {
      if (e.button === 1) e.preventDefault();
    };
    const onAuxClick = (e: MouseEvent): void => {
      if (e.button === 1) e.preventDefault();
    };

    el.addEventListener('pointerdown', onPointerDown, { capture: true });
    el.addEventListener('mousedown', onMouseDownCapture, {
      capture: true,
      passive: false,
    });
    el.addEventListener('auxclick', onAuxClick);
    return () => {
      el.removeEventListener('pointerdown', onPointerDown, { capture: true });
      el.removeEventListener('mousedown', onMouseDownCapture, {
        capture: true,
      });
      el.removeEventListener('auxclick', onAuxClick);
    };
  }, [enabled, scrollRef]);

  // ── Pan drag (document-level while in flight) ──────────────────────
  // Document listeners so a drag that leaves the viewport (or releases
  // over an iframe / DevTools) still completes cleanly.
  useEffect(() => {
    if (!isPanning) return undefined;

    const onPointerMove = (e: PointerEvent): void => {
      const state = panRef.current;
      const el = scrollRef.current;
      if (!state || !el) return;
      el.scrollLeft = state.startScrollLeft - (e.clientX - state.startX);
      el.scrollTop = state.startScrollTop - (e.clientY - state.startY);
    };

    const stop = (): void => {
      panRef.current = null;
      setIsPanning(false);
    };

    const onPointerUp = (e: PointerEvent): void => {
      const trigger = panRef.current?.trigger;
      if (trigger === 'middle' && e.button !== 1) return;
      stop();
    };

    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    window.addEventListener('blur', stop);
    return () => {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('blur', stop);
    };
  }, [isPanning, scrollRef]);

  // ── Cursor ownership ────────────────────────────────────────────────
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    if (isPanning) el.style.cursor = 'grabbing';
    else if (spaceHeld) el.style.cursor = 'grab';
    else el.style.cursor = '';
    return () => {
      el.style.cursor = '';
    };
  }, [scrollRef, spaceHeld, isPanning]);

  return { spaceHeld, isPanning };
}
