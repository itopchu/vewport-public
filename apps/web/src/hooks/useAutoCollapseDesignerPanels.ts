'use client';

import { useEffect, useRef } from 'react';
import { useUIStore } from '@/stores/uiStore';

/**
 * Auto-fold the designer's left + right panels to thin icon rails when
 * the viewport is too narrow for them to coexist with a usable canvas.
 * Below the `NARROW_BREAKPOINT_PX` threshold the canvas would otherwise
 * be squeezed to ~400 px, which is unusable for a 1920×1080 design.
 *
 * Behaviour:
 *   - The panels never fully disappear — they collapse to a ~3rem icon
 *     rail with a chevron so the user can re-expand with one click.
 *   - Runs ONCE on mount, applying the auto-state for the current width.
 *   - Then watches resizes; widening past `RESTORE_BREAKPOINT_PX`
 *     re-expands; narrowing below `NARROW_BREAKPOINT_PX` folds.
 *   - As soon as the user manually toggles (via the rail chevron),
 *     `userTouched` flips and the hook stops intervening for this
 *     session — letting people who want narrow panels keep them.
 */
const NARROW_BREAKPOINT_PX = 1100;
const RESTORE_BREAKPOINT_PX = 1280;

export function useAutoCollapseDesignerPanels(): void {
  const setLeftFolded = useUIStore((s) => s.setDesignerLeftPanelFolded);
  const setRightFolded = useUIStore((s) => s.setDesignerRightPanelFolded);
  const userTouched = useRef(false);
  const lastWasNarrow = useRef<boolean | null>(null);

  // Watch for any user-driven flip after mount so we stop overriding.
  useEffect(() => {
    const unsub = useUIStore.subscribe((state, prev) => {
      if (
        state.designerLeftPanelFolded !== prev.designerLeftPanelFolded ||
        state.designerRightPanelFolded !== prev.designerRightPanelFolded
      ) {
        // The user-touched flag guards against echoes of OUR own
        // sets; we only flip it when the change comes from outside
        // this hook's onResize.
        const w = typeof window === 'undefined' ? 0 : window.innerWidth;
        const expected =
          w < NARROW_BREAKPOINT_PX ? true : w >= RESTORE_BREAKPOINT_PX ? false : null;
        if (expected === null) {
          userTouched.current = true;
          return;
        }
        if (
          state.designerLeftPanelFolded !== expected ||
          state.designerRightPanelFolded !== expected
        ) {
          userTouched.current = true;
        }
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    const apply = (initial: boolean): void => {
      const w = window.innerWidth;
      const narrow = w < NARROW_BREAKPOINT_PX;
      const wide = w >= RESTORE_BREAKPOINT_PX;

      // Initial mount always applies (so a fresh load on a narrow
      // window folds immediately, no flash). Resize callbacks only
      // apply if the user has not manually toggled.
      if (!initial && userTouched.current) return;

      if (narrow && lastWasNarrow.current !== true) {
        setLeftFolded(true);
        setRightFolded(true);
        lastWasNarrow.current = true;
      } else if (wide && lastWasNarrow.current !== false) {
        setLeftFolded(false);
        setRightFolded(false);
        lastWasNarrow.current = false;
      }
    };

    apply(true);

    let raf = 0;
    const onResize = (): void => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => apply(false));
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [setLeftFolded, setRightFolded]);
}
