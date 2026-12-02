'use client';

import { useEffect, useState } from 'react';

export interface ColumnBreakpoint {
  /** `min-width` (px) this rung activates at. */
  readonly minWidth: number;
  /** Column count once this rung's `min-width` matches. */
  readonly columns: number;
}

/**
 * Matches the Tailwind breakpoints the screens static grid used
 * (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`): 1 below 640px, 2 from
 * 640px, 3 from 1024px. Kept as the hook's default so the existing screens
 * caller (no argument passed) is unaffected by the multi-grid generalization
 * below.
 */
const DEFAULT_BREAKPOINTS: readonly ColumnBreakpoint[] = [
  { minWidth: 1024, columns: 3 },
  { minWidth: 640, columns: 2 },
];

/**
 * Active column count for a virtualized card grid, matched to a set of
 * Tailwind-style `min-width` rungs — pass a MODULE-LEVEL constant array (not
 * an inline literal) so its identity is stable across renders; the effect
 * re-subscribes its `matchMedia` listeners whenever the reference changes.
 *
 * Returns 1 on the server / first paint (mobile-first), then settles to the
 * real value after mount. Callers gate the virtualized grid behind loaded data
 * (which only resolves post-mount), so there is no hydration flash.
 */
export function useResponsiveColumns(
  breakpoints: readonly ColumnBreakpoint[] = DEFAULT_BREAKPOINTS,
): number {
  const [columns, setColumns] = useState<number>(1);

  useEffect(() => {
    // Widest rung first so the initial scan below picks the largest matching
    // column count when several `min-width` queries match at once.
    const sorted = [...breakpoints].sort((a, b) => b.minWidth - a.minWidth);
    const queries = sorted.map((bp) => window.matchMedia(`(min-width: ${bp.minWidth}px)`));
    const update = (): void => {
      const index = queries.findIndex((q) => q.matches);
      setColumns(index === -1 ? 1 : sorted[index]!.columns);
    };
    update();
    for (const q of queries) q.addEventListener('change', update);
    return () => {
      for (const q of queries) q.removeEventListener('change', update);
    };
  }, [breakpoints]);

  return columns;
}
