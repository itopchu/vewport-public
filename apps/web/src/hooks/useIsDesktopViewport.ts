'use client';

import { useEffect, useState } from 'react';

/** Matches Tailwind's `lg` breakpoint — the same rung `DataCardStack` /
 *  `DataTableScroller` split on (touch gets cards, pointer gets the table). */
const DESKTOP_VIEWPORT_MIN_WIDTH_PX = 1024;

/**
 * Whether the viewport is currently at/above the `lg` breakpoint.
 * SSR-safe: returns `false` (mobile-first) until the client `matchMedia`
 * effect resolves the real value, mirroring `EditorDeviceGate`'s pattern.
 *
 * Exists so a component that renders BOTH a mobile card and a desktop table
 * representation of the same row (the documented `DataCardStack` +
 * `DataTableScroller` split, which mounts both and lets CSS pick one) can
 * still guarantee that a live-fetching child — e.g.
 * `ScreenActivityTimeline` — mounts in exactly ONE of the two, never both.
 */
export function useIsDesktopViewport(
  minWidth: number = DESKTOP_VIEWPORT_MIN_WIDTH_PX,
): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(false);

  useEffect(() => {
    const query = window.matchMedia(`(min-width: ${minWidth}px)`);
    const apply = (): void => setIsDesktop(query.matches);
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, [minWidth]);

  return isDesktop;
}
