'use client';

import { nextSortState } from '@/lib/sort';
import { useUIStore, type SortState } from '@/stores/uiStore';

/**
 * Per-section sortable-collection state, mirroring {@link useViewMode}'s
 * persistence pattern. Each `section` id (`'playlists'`, `'schedules'`, …)
 * keeps its own choice in `uiStore.sortStates` (persisted to localStorage),
 * so sorting Playlists by name doesn't touch Schedules.
 *
 * `hydrated` is false during the pre-hydration paint; callers should render
 * the section's default (unsorted) order until then to avoid an SSR/CSR
 * layout flip, same as `useViewMode`.
 */
export function useSectionSort(section: string): {
  sort: SortState | null;
  hydrated: boolean;
  /** Cycle the given column: none → asc → desc → none (clears to default). */
  toggleSort: (column: string) => void;
} {
  const hydrated = useUIStore((s) => s.hydrated);
  const stored = useUIStore((s) => s.sortStates[section]);
  const setSortState = useUIStore((s) => s.setSortState);
  const sort = hydrated ? stored ?? null : null;

  return {
    sort,
    hydrated,
    toggleSort: (column) => setSortState(section, nextSortState(sort, column)),
  };
}
