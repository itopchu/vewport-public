'use client';

import { useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { useDesignsStore } from '@/stores/designsStore';
import { usePlaylistsStore } from '@/stores/playlistsStore';
import { useScreensStore } from '@/stores/screensStore';
import { useCompositionsStore } from '@/stores/compositionsStore';
import { useMediaStore } from '@/stores/mediaStore';
import { useDesignerStore } from '@/stores/designerStore';
import type { TourBehaviourContext } from '@/lib/tours';

/**
 * Builds the live {@link TourBehaviourContext} the TourEngine feeds to each
 * step's `isComplete` predicate. Subscribes to the route + the loaded-entity
 * counts across the dashboard stores so a step can auto-advance the moment
 * the user actually navigates or creates the thing it describes.
 *
 * The designer slice is included unconditionally but is cheap — it reads two
 * already-mirrored fields from the designer store (0 / false outside the
 * designer). Counting via `Object.keys(...).length` is O(n) over the loaded
 * page only, recomputed via useMemo when the underlying map identity changes.
 */
export function useTourBehaviorContext(): TourBehaviourContext {
  const pathname = usePathname();
  const designsById = useDesignsStore((s) => s.designsById);
  const playlistsById = usePlaylistsStore((s) => s.playlistsById);
  const screensById = useScreensStore((s) => s.screensById);
  const compositionsById = useCompositionsStore((s) => s.compositionsById);
  const assetsById = useMediaStore((s) => s.assetsById);
  const elementCount = useDesignerStore((s) => s.elementCount);
  const selectionLength = useDesignerStore((s) => s.selectedIds.length);

  return useMemo<TourBehaviourContext>(
    () => ({
      pathname,
      designCount: Object.keys(designsById).length,
      playlistCount: Object.keys(playlistsById).length,
      screenCount: Object.keys(screensById).length,
      compositionCount: Object.keys(compositionsById).length,
      mediaCount: Object.keys(assetsById).length,
      designer: {
        elementCount,
        hasSelection: selectionLength > 0,
      },
    }),
    [
      pathname,
      designsById,
      playlistsById,
      screensById,
      compositionsById,
      assetsById,
      elementCount,
      selectionLength,
    ],
  );
}
