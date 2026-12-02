import type { SortDirection, SortState } from '@/stores/uiStore';

/**
 * Ordering comparator for the primitive value shapes a collection's sort
 * columns resolve to (string / number / Date). Unlike-typed or unresolved
 * pairs collate as equal rather than throwing, so a bad accessor degrades to
 * "no-op sort" instead of a runtime error.
 */
export function compareValues(a: unknown, b: unknown): number {
  if (typeof a === 'string' && typeof b === 'string') {
    // Explicit BCP-47 tag avoids the Turkish dotless-i hazard a locale-less
    // compare would introduce (same rationale as the existing search filters).
    return a.localeCompare(b, 'en-US');
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  return 0;
}

/** Per-column value accessors a section registers for sorting. */
export type SortAccessors<T> = Record<string, (row: T) => unknown>;

/**
 * Applies a section's {@link SortState} to a fully-loaded row array. Returns
 * `rows` unchanged (same reference) when there is no active sort or the
 * column has no registered accessor, so a no-op sort never triggers an
 * unnecessary re-render downstream.
 *
 * Intentionally client-side only — callers must already hold the COMPLETE
 * matching set. Sorting a partially-loaded (paginated) window would silently
 * reorder rows as more pages load, which is worse than no sort at all; the
 * API's `PaginationDto.sortBy`/`sortOrder` fields exist but no list service
 * wires them into its query yet, so there is no server-side sort to fall
 * back on either (see docs/UX_PROGRAM_2026-08.md Phase 5).
 */
export function sortRows<T>(
  rows: readonly T[],
  sort: SortState | null,
  accessors: SortAccessors<T>,
): T[] {
  if (!sort) return rows as T[];
  const accessor = accessors[sort.sortBy];
  if (!accessor) return rows as T[];
  const sorted = [...rows].sort((a, b) => compareValues(accessor(a), accessor(b)));
  if (sort.sortOrder === 'desc') sorted.reverse();
  return sorted;
}

/** The next state a column cycles to on click: none → asc → desc → none. */
export function nextSortState(
  current: SortState | null,
  column: string,
): SortState | null {
  if (!current || current.sortBy !== column) {
    return { sortBy: column, sortOrder: 'asc' };
  }
  if (current.sortOrder === 'asc') {
    return { sortBy: column, sortOrder: 'desc' as SortDirection };
  }
  return null;
}
