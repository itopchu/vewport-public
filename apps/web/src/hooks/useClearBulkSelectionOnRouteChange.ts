'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { useBulkSelectionStore } from '@/stores/bulkSelectionStore';

/**
 * Clears every bulk selection whenever the route pathname changes.
 *
 * Bulk selection is intentionally ephemeral: a set of checked screens on
 * `/screens` must not survive a jump to `/designs` (the ids belong to a
 * different resource and the toolbar there would show a stale count).
 * Mounted once in the dashboard shell so it covers all list pages.
 *
 * The first render is skipped — there is nothing to clear on initial
 * mount, and clearing then would race a list page that selected an id
 * during its own first render.
 */
export function useClearBulkSelectionOnRouteChange(): void {
  const pathname = usePathname();
  const clearAll = useBulkSelectionStore((state) => state.clearAll);
  const previousPathname = useRef<string | null>(pathname);

  useEffect(() => {
    if (previousPathname.current === pathname) return;
    previousPathname.current = pathname;
    clearAll();
  }, [pathname, clearAll]);
}
