/**
 * Select-all-matching honesty (Phase 5, ADR 192). A header "select all"
 * checkbox can only ever select the rows the client has actually LOADED —
 * with an active filter and a large org, that can be a small fraction of
 * what the filter matches server-side. Left unlabelled, "50 selected" reads
 * as "all 50 that match", which is a bulk-delete footgun the moment the
 * operator trusts the count.
 *
 * This module computes whether a hint is warranted and, when it is, whether
 * an EXACT gap is knowable (the collection exposes a server total) or only
 * an approximate one (the collection is paginated but has no total field —
 * `DesignsListPage` is cursor-only, see `packages/shared-types/src/design.ts`).
 * Never fabricates a number: `exact` only fires when a real total exists.
 */
export interface SelectionCoverageInput {
  /** Rows currently selected (the bulk-selection store's count). */
  selectedCount: number;
  /** Rows currently loaded into the client — the most select-all can reach
   *  without paging further. */
  loadedCount: number;
  /** Server-reported total matching the active filters, when the collection
   *  exposes one (e.g. `/screens`' stats query). `null`/`undefined` when the
   *  collection has no such field (e.g. designs' cursor-only list page). */
  totalMatching?: number | null;
  /** True when more rows exist beyond what's loaded (a live `hasNextPage`),
   *  even when the exact total isn't known. */
  hasMore: boolean;
}

export type SelectionCoverageHint =
  | { kind: 'exact'; selected: number; total: number }
  | { kind: 'approximate'; selected: number }
  | null;

/**
 * Decides whether the current selection is a "select-all-loaded" state that
 * leaves rows out, and if so what can honestly be said about it.
 *
 * Only fires once the operator has selected EVERYTHING currently loaded —
 * a partial in-page selection (picked 3 of 50 visible rows) is ordinary
 * multi-select, not the footgun; "select all [loaded]" and walking away
 * assuming that covers the filter IS the footgun this exists to prevent.
 */
export function selectionCoverageHint(
  input: SelectionCoverageInput,
): SelectionCoverageHint {
  const { selectedCount, loadedCount, totalMatching, hasMore } = input;
  if (selectedCount === 0 || selectedCount < loadedCount) return null;
  if (totalMatching != null && totalMatching > selectedCount) {
    return { kind: 'exact', selected: selectedCount, total: totalMatching };
  }
  if (hasMore) {
    return { kind: 'approximate', selected: selectedCount };
  }
  return null;
}
