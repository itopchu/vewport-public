'use client';

import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SortState } from '@/stores/uiStore';

export interface SortableColumnHeaderProps {
  /** Visible column label (already localized by the caller). */
  label: string;
  /** The sort key this header toggles — matches a key in the section's
   *  `SortAccessors` map. */
  column: string;
  /** The section's current sort state, or `null` for the default order. */
  sort: SortState | null;
  onSort: (column: string) => void;
  className?: string;
  testId?: string;
}

/**
 * One sortable column header (Phase 5, ADR 192). Renders `role="columnheader"`
 * with a live `aria-sort` reflecting the header's OWN state (`ascending` /
 * `descending` / `none` — never a stale value from a different column) and a
 * button that cycles none → asc → desc → none on click, matching the
 * three-state contract `useSectionSort`/`nextSortState` implement.
 *
 * These pages render Windows-Explorer-style `<div>` rows rather than a real
 * `<table>` (see `docs/CONVENTIONS.md`'s dense-list pattern), so the ARIA
 * table-header semantics are applied via `role`/`aria-sort` on a `<span>`
 * rather than a literal `<th>` — the accessibility contract is the same.
 */
export function SortableColumnHeader({
  label,
  column,
  sort,
  onSort,
  className,
  testId,
}: SortableColumnHeaderProps): JSX.Element {
  const active = sort?.sortBy === column;
  const direction = active ? sort?.sortOrder : undefined;
  const ariaSort: 'ascending' | 'descending' | 'none' =
    direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none';
  const Icon = direction === 'asc' ? ArrowUp : direction === 'desc' ? ArrowDown : ArrowUpDown;

  return (
    <span role="columnheader" aria-sort={ariaSort} className={className}>
      <button
        type="button"
        onClick={() => onSort(column)}
        data-testid={testId}
        className={cn(
          'inline-flex items-center gap-1 rounded transition-colors hover:text-text-primary',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
          active && 'text-text-primary',
        )}
      >
        {label}
        <Icon className={cn('h-3 w-3 shrink-0', !active && 'opacity-40')} aria-hidden />
      </button>
    </span>
  );
}
