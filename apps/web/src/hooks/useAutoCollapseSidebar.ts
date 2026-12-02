'use client';

import { useEffect, useRef } from 'react';
import { useUIStore } from '@/stores/uiStore';

/**
 * Auto-collapse the main app sidebar to its 72-px rail mode on tablet
 * widths so the main content gets more horizontal room. iPad-class
 * viewports (768–1023 px) currently show a 260-px expanded sidebar
 * leaving only ~460–520 px of content — too cramped for tables and
 * the designer canvas to feel comfortable.
 *
 * Behavior — mirrors `useAutoCollapseDesignerPanels`:
 *   - Phones (< PHONE_BREAKPOINT_PX) use the slide-in drawer pattern
 *     and never see the desktop sidebar. We do NOT touch
 *     `sidebarCollapsed` in that range — leaving it alone preserves
 *     whatever state the user had on a previous desktop session.
 *   - Tablet range (PHONE ≤ w < NARROW): force collapsed (rail mode).
 *   - Wide range (w ≥ RESTORE): force expanded.
 *   - Hysteresis between NARROW and RESTORE prevents flicker when a
 *     user resizes a window across the 1024 px boundary.
 *   - Once the user manually toggles the sidebar (footer button),
 *     `userTouched` flips and the hook stops intervening for the
 *     rest of the session — page reload re-arms it.
 */
const PHONE_BREAKPOINT_PX = 768;
const NARROW_BREAKPOINT_PX = 1024;
const RESTORE_BREAKPOINT_PX = 1280;

export function useAutoCollapseSidebar(): void {
  const setSidebarCollapsed = useUIStore((s) => s.setSidebarCollapsed);
  const userTouched = useRef(false);
  const lastAppliedCollapsed = useRef<boolean | null>(null);

  // Watch for user-driven flips so we know to back off. Echoes from
  // our own onResize set are detected by comparing the new value to
  // what we just applied — anything else is a manual toggle.
  useEffect(() => {
    const unsub = useUIStore.subscribe((state, prev) => {
      if (state.sidebarCollapsed === prev.sidebarCollapsed) return;

      if (typeof window === 'undefined') {
        userTouched.current = true;
        return;
      }

      const w = window.innerWidth;
      // Outside the auto-managed range — any change is by definition
      // user-driven (we wouldn't have touched it).
      if (w < PHONE_BREAKPOINT_PX) {
        userTouched.current = true;
        return;
      }

      const expected =
        w < NARROW_BREAKPOINT_PX ? true : w >= RESTORE_BREAKPOINT_PX ? false : null;
      if (expected === null) {
        // Neutral band (1024–1279) — we never auto-set here, so any
        // flip is the user.
        userTouched.current = true;
        return;
      }
      if (state.sidebarCollapsed !== expected) {
        userTouched.current = true;
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    const apply = (initial: boolean): void => {
      const w = window.innerWidth;

      // Phones use the drawer; sidebarCollapsed is irrelevant there.
      // Skip without marking lastApplied so a later resize into the
      // tablet range still triggers a fresh apply.
      if (w < PHONE_BREAKPOINT_PX) return;

      const narrow = w < NARROW_BREAKPOINT_PX;
      const wide = w >= RESTORE_BREAKPOINT_PX;

      // Initial mount always applies (so a fresh load on a tablet
      // collapses immediately, no flash). Resize callbacks only
      // apply if the user has not manually toggled.
      if (!initial && userTouched.current) return;

      if (narrow && lastAppliedCollapsed.current !== true) {
        setSidebarCollapsed(true);
        lastAppliedCollapsed.current = true;
      } else if (wide && lastAppliedCollapsed.current !== false) {
        setSidebarCollapsed(false);
        lastAppliedCollapsed.current = false;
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
  }, [setSidebarCollapsed]);
}
