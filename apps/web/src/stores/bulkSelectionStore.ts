'use client';

import { useMemo } from 'react';
import { create } from 'zustand';

/**
 * Resource keys for the bulk-selection store. Each list page owns one
 * key; selection is namespaced by key so two lists can't collide.
 */
export type BulkResource = 'screens' | 'designs' | 'playlists';

interface BulkSelectionState {
  /**
   * Selected ids, one Set per resource. Keeping resources separate (vs.
   * one flat Set) means navigating Screens → Designs leaves no stale
   * Screen selection bleeding into the Designs toolbar.
   */
  selectionByResource: Record<BulkResource, ReadonlySet<string>>;
  /** Add or remove a single id from a resource's selection. */
  toggle: (resource: BulkResource, id: string, selected: boolean) => void;
  /** Replace a resource's selection wholesale (e.g. select-all / a subset). */
  setSelection: (resource: BulkResource, ids: Iterable<string>) => void;
  /** Drop ids that are no longer present in the list (e.g. after a refetch). */
  retainOnly: (resource: BulkResource, validIds: Iterable<string>) => void;
  /** Clear one resource's selection. */
  clear: (resource: BulkResource) => void;
  /** Clear every resource's selection — called on route change. */
  clearAll: () => void;
}

function emptySelection(): Record<BulkResource, ReadonlySet<string>> {
  return {
    screens: new Set<string>(),
    designs: new Set<string>(),
    playlists: new Set<string>(),
  };
}

/**
 * Route-keyed bulk-selection store. Selection lives here (not in page
 * component state) so the shared <BulkActionBar> can read it without
 * prop-drilling, and so {@link useClearBulkSelectionOnRouteChange} can
 * wipe it the moment the user navigates away.
 */
export const useBulkSelectionStore = create<BulkSelectionState>()((set) => ({
  selectionByResource: emptySelection(),
  toggle: (resource, id, selected) =>
    set((state) => {
      const current = state.selectionByResource[resource];
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      return {
        selectionByResource: {
          ...state.selectionByResource,
          [resource]: next,
        },
      };
    }),
  setSelection: (resource, ids) =>
    set((state) => ({
      selectionByResource: {
        ...state.selectionByResource,
        [resource]: new Set(ids),
      },
    })),
  retainOnly: (resource, validIds) =>
    set((state) => {
      const valid = new Set(validIds);
      const current = state.selectionByResource[resource];
      const next = new Set<string>();
      for (const id of current) {
        if (valid.has(id)) next.add(id);
      }
      // Reference-stable when nothing was dropped — avoids a needless
      // re-render of every consumer on an inconsequential refetch.
      if (next.size === current.size) return state;
      return {
        selectionByResource: {
          ...state.selectionByResource,
          [resource]: next,
        },
      };
    }),
  clear: (resource) =>
    set((state) => {
      if (state.selectionByResource[resource].size === 0) return state;
      return {
        selectionByResource: {
          ...state.selectionByResource,
          [resource]: new Set<string>(),
        },
      };
    }),
  clearAll: () =>
    set((state) => {
      const allEmpty =
        state.selectionByResource.screens.size === 0 &&
        state.selectionByResource.designs.size === 0 &&
        state.selectionByResource.playlists.size === 0;
      if (allEmpty) return state;
      return { selectionByResource: emptySelection() };
    }),
}));

/** Selected-id Set for one resource. Reference-stable per store update. */
export function useBulkSelection(resource: BulkResource): ReadonlySet<string> {
  return useBulkSelectionStore((state) => state.selectionByResource[resource]);
}

/** Selected ids for one resource as an array (memoized against the Set). */
export function useBulkSelectionIds(resource: BulkResource): string[] {
  const set = useBulkSelection(resource);
  return useMemo(() => Array.from(set), [set]);
}

/** Number of selected ids for one resource. */
export function useBulkSelectionCount(resource: BulkResource): number {
  return useBulkSelectionStore(
    (state) => state.selectionByResource[resource].size,
  );
}
