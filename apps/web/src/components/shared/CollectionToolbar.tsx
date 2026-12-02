'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Clock, Search, SlidersHorizontal, X } from 'lucide-react';
import { Input } from '@/components/shared/input';
import { ViewModeToggle } from '@/components/shared/ViewModeToggle';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { cn } from '@/lib/utils';
import { useUIStore, type ViewMode } from '@/stores/uiStore';

/** One currently-applied filter, surfaced as a removable chip on phones. */
export interface ActiveFilterChip {
  key: string;
  label: string;
  onClear: () => void;
}

interface CollectionToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  searchTestId?: string;
  /** Page-specific filter controls (chips, selects, …). Rendered
   *  inline next to the search box. */
  filters?: ReactNode;
  /** Omit the view toggle for surfaces that have no Details/Icons
   *  modes (e.g. templates today). */
  viewMode?: ViewMode;
  onViewModeChange?: (mode: ViewMode) => void;
  /** Section id for the view toggle's persistence + test ids. */
  viewSection?: string;
  /**
   * Opt into the mobile filter collapse (MOBILE.md §3b rule 7). When set,
   * `filters` is hidden below `lg` and reachable through a single `Filters`
   * button that opens a bottom sheet; `activeFilters` render as removable
   * chips so the current state stays visible without the controls.
   */
  collapseFiltersOnMobile?: boolean;
  /** Chips for what is currently filtered. Only shown when collapsed. */
  activeFilters?: ActiveFilterChip[];
  /** Accessible title for the filter sheet. */
  filterSheetTitle?: string;
}

/**
 * The one canonical toolbar for every collection/list page.
 *
 * Layout (decision 2026-05-17): a single row as the first element
 * inside the list container — [search, flex-1] [filters] [— spacer —]
 * [view toggle, far-right]. The primary CTA stays in the PageHeader,
 * never here. This keeps search/filters/view-switch in the exact same
 * place on Designs, Media, Playlists, Screens, Recordings, Schedules,
 * Templates so the app stops feeling inconsistent.
 *
 * Mobile (MOBILE.md §3b rule 7, 2026-07-31): with
 * `collapseFiltersOnMobile`, the filter controls move behind ONE `Filters`
 * button that opens a bottom sheet, and what is currently applied shows as
 * removable chips. On `/media` the inline arrangement cost four stacked rows
 * (search, folders, type tabs + toggle, tags) before the first item.
 *
 * The view toggle is rendered EXACTLY ONCE and positioned with `ml-auto`, so
 * it lands at the end of the row in both the collapsed and inline layouts —
 * duplicating it per-layout would put two copies of the same `data-testid`
 * in the DOM.
 */
export function CollectionToolbar({
  search,
  onSearchChange,
  searchPlaceholder,
  searchAriaLabel,
  searchTestId,
  filters,
  viewMode,
  onViewModeChange,
  viewSection,
  collapseFiltersOnMobile = false,
  activeFilters,
  filterSheetTitle,
}: CollectionToolbarProps): JSX.Element {
  const tCommon = useTranslations('common');
  const [sheetOpen, setSheetOpen] = useState(false);
  const activeCount = activeFilters?.length ?? 0;
  const collapsed = collapseFiltersOnMobile && Boolean(filters);

  // Search recovery (Phase 5, ADR 192): per-section recent search terms,
  // shown when the box is focused and currently empty — the moment an
  // operator most needs a shortcut back to a search they've run before
  // rather than retyping it. `viewSection` doubles as the recent-search key
  // (same as `viewModes`/`sortStates`), so toolbars with no section id
  // (templates today) simply opt out.
  const recentSearches = useUIStore((s) =>
    viewSection ? (s.recentSearches[viewSection] ?? []) : [],
  );
  const addRecentSearch = useUIStore((s) => s.addRecentSearch);
  const clearRecentSearches = useUIStore((s) => s.clearRecentSearches);
  const [searchFocused, setSearchFocused] = useState(false);
  const showRecent =
    Boolean(viewSection) && searchFocused && search.trim() === '' && recentSearches.length > 0;

  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-border p-3 sm:p-4">
      <div
        className={cn(
          'relative min-w-[10rem] flex-1',
          // Collapsed: search owns row 1 on phones so the Filters control and
          // the view toggle get a full, uncramped row of their own.
          collapsed && 'max-lg:w-full max-lg:flex-none',
        )}
      >
        <Search
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary"
        />
        <Input
          type="search"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => {
            setSearchFocused(false);
            if (viewSection) addRecentSearch(viewSection, search);
          }}
          placeholder={searchPlaceholder ?? tCommon('searchPlaceholder')}
          aria-label={searchAriaLabel ?? tCommon('search')}
          className="pl-9"
          data-testid={searchTestId}
        />

        {showRecent && viewSection && (
          <div
            role="listbox"
            aria-label={tCommon('recentSearches')}
            data-testid="collection-recent-searches"
            className="absolute left-0 right-0 top-full z-dropdown mt-1 overflow-hidden rounded-md border border-border bg-bg-elevated py-1 shadow-lg"
          >
            <div className="flex items-center justify-between px-3 py-1 text-2xs font-medium uppercase tracking-wide text-text-tertiary">
              <span>{tCommon('recentSearches')}</span>
              <button
                type="button"
                // Fires before the input's blur so the dropdown is still
                // mounted when the click lands.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => viewSection && clearRecentSearches(viewSection)}
                data-testid="collection-recent-searches-clear"
                className="font-medium text-accent-text transition-colors hover:text-text-primary"
              >
                {tCommon('clear')}
              </button>
            </div>
            {recentSearches.map((q) => (
              <button
                key={q}
                type="button"
                role="option"
                aria-selected={false}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSearchChange(q);
                  if (viewSection) addRecentSearch(viewSection, q);
                  setSearchFocused(false);
                }}
                data-testid="collection-recent-search-item"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-text-primary hover:bg-bg-tertiary min-h-11 lg:min-h-0 lg:py-1.5"
              >
                <Clock className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden />
                <span className="truncate">{q}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Collapsed only: the single control that replaces the whole filter
          set below `lg`. */}
      {collapsed && (
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          data-testid="collection-filters-trigger"
          className={cn(
            'inline-flex min-h-11 shrink-0 items-center gap-2 rounded-md border border-border lg:hidden',
            'bg-bg-tertiary px-3 text-sm font-medium text-text-primary transition-colors',
            'hover:bg-bg-secondary focus-visible:outline-none focus-visible:ring-2',
            'focus-visible:ring-[color:var(--accent-ring)]',
            activeCount > 0 && 'border-[color:var(--accent)]',
          )}
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden />
          <span>{tCommon('filters')}</span>
          {activeCount > 0 && (
            <span
              data-testid="collection-filters-count"
              className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[color:var(--accent)] px-1.5 text-xs font-semibold text-[color:var(--accent-on)]"
            >
              {activeCount}
            </span>
          )}
        </button>
      )}

      {/* Inline filters. Desktop-only once collapsed. `min-w-0` is
          load-bearing: as a flex item this wrapper defaults to
          `min-width: auto`, so it refuses to shrink below its content width
          and overflows the toolbar — and the enclosing card is
          `overflow-x: hidden`, so the excess is CLIPPED rather than
          scrollable. With `min-w-0` the wrapper shrinks and any
          `overflow-x-auto` filter strip inside can scroll. */}
      {/* `!sheetOpen` keeps `filters` mounted in exactly ONE place. The sheet
          renders the same node, and its trigger is `lg:hidden`, so the sheet
          can only be open below `lg` — where this inline copy is CSS-hidden
          anyway. Unmounting it there avoids two copies of the same
          `data-testid` (and two live form controls) in the DOM. */}
      {filters && !sheetOpen && (
        <div
          className={cn(
            'flex min-w-0 flex-wrap items-center gap-2',
            collapsed ? 'max-lg:hidden' : 'max-sm:w-full',
          )}
        >
          {filters}
        </div>
      )}

      {viewMode && onViewModeChange && viewSection && (
        <div className="ml-auto shrink-0">
          <ViewModeToggle
            section={viewSection}
            value={viewMode}
            onChange={onViewModeChange}
          />
        </div>
      )}

      {/* Active-filter chips keep the current state visible at EVERY
          breakpoint (Phase 5, ADR 192) — previously `lg:hidden`, so desktop
          never saw active filter state once it lived only in the (also
          desktop-visible) inline controls. `w-full` puts them on their own
          row, and they only exist when something is actually filtered. A
          "Clear all" action closes the loop the individual chips don't:
          resetting every active filter in one control instead of clicking
          each chip (or, on desktop, hunting down each control) in turn. */}
      {collapsed && activeCount > 0 && (
        <div
          data-testid="collection-active-filters"
          className="flex w-full min-w-0 flex-wrap items-center gap-2"
        >
          {activeFilters?.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.onClear}
              data-testid={`collection-active-filter-${chip.key}`}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-bg-tertiary px-3 text-xs font-medium text-text-primary transition-colors hover:bg-bg-secondary"
            >
              <span className="truncate">{chip.label}</span>
              <X className="h-3.5 w-3.5 shrink-0" aria-hidden />
            </button>
          ))}
          {activeCount > 1 && (
            <button
              type="button"
              onClick={() => {
                for (const chip of activeFilters ?? []) chip.onClear();
              }}
              data-testid="collection-clear-all-filters"
              className="inline-flex min-h-11 items-center px-2 text-xs font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
            >
              {tCommon('clearFilters')}
            </button>
          )}
        </div>
      )}

      {collapsed && (
        <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
          <DialogContent variant="sheet" data-testid="collection-filters-sheet">
            <DialogHeader>
              <DialogTitle>{filterSheetTitle ?? tCommon('filters')}</DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-3">{filters}</div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
