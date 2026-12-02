'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Plus, Loader2, Palette } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { DesignStatus, type Design } from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { EmptyState, NoMatchState } from '@/components/shared/empty-state';
import { EmptyStateHelp } from '@/components/shared/EmptyStateHelp';
import { DesignCard } from '@/components/designs/DesignCard';
import { DesignRow } from '@/components/designs/DesignRow';
import { DesignsBulkActions } from '@/components/designs/DesignsBulkActions';
import { CreateDesignDialog } from '@/components/designs/CreateDesignDialog';
import { CollectionToolbar } from '@/components/shared/CollectionToolbar';
import { useViewMode } from '@/hooks/useViewMode';
import {
  DESIGNS_PAGE_SIZE as PAGE_SIZE,
  useDesignsInfiniteList,
} from '@/hooks/useDesigns';
import { isSystemDesign } from '@/lib/designs-api';
import { GridSkeleton, ListSkeleton } from '@/components/shared/skeletons';
import { useAutoOpenFromQueryParam } from '@/hooks/useAutoOpenFromQueryParam';
import { listPlaylists } from '@/lib/playlists-api';
import {
  useBulkSelectionIds,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { cn } from '@/lib/utils';
import { QueryError } from '@/components/shared/query-error';

type StatusFilter = 'all' | DesignStatus;

type StatusLabelKey = 'all' | 'draft' | 'published' | 'archived';

const STATUS_TABS: ReadonlyArray<{ id: StatusFilter; labelKey: StatusLabelKey }> = [
  { id: 'all', labelKey: 'all' },
  { id: DesignStatus.DRAFT, labelKey: 'draft' },
  { id: DesignStatus.PUBLISHED, labelKey: 'published' },
  { id: DesignStatus.ARCHIVED, labelKey: 'archived' },
];

export default function DesignsPage(): JSX.Element {
  const t = useTranslations('designs');
  const tCommon = useTranslations('common');
  const tHelp = useTranslations('help');

  const clearBulkSelection = useBulkSelectionStore((s) => s.clear);
  const setBulkSelection = useBulkSelectionStore((s) => s.setSelection);
  const selectedIds = useBulkSelectionIds('designs');

  const [createOpen, setCreateOpen] = useState<boolean>(false);
  // The command palette's "New design" action lands here via `?new=1` and
  // this opens the SAME create dialog the page's own "New design" button
  // opens — no separate creation path to keep in sync.
  useAutoOpenFromQueryParam('new', '/designs', () => setCreateOpen(true));
  const [hasPlaylists, setHasPlaylists] = useState<boolean | null>(null);
  // Designs default to Icons so the new previews are the first thing
  // you see; Details is the dense alternative. Sticky per section.
  const { viewMode, setViewMode } = useViewMode('designs', 'icons');

  // Status goes to the API (server-side filter); search + tag are
  // client-side over the loaded set so typing is instant. Bulk-select
  // state lives in the route-keyed bulkSelectionStore.
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState<string>('');
  const [tagFilter, setTagFilter] = useState<string>('all');

  // Server cache lives in TanStack Query. The status tab is the only
  // filter the API applies (`undefined` = all); search + tag are
  // client-side over the loaded pages and so are NOT part of the cache
  // key. The org id is folded into the key inside the hook, so an org
  // switch invalidates automatically (with the layout's
  // `queryClient.clear()`). Cached pages paint instantly on a return
  // visit while a background refetch runs — the SWR behavior the page
  // had before, now owned by the query cache instead of the store.
  const {
    data,
    isLoading,
    isError,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useDesignsInfiniteList({
    status: statusFilter === 'all' ? undefined : statusFilter,
  });

  const designs = useMemo<Design[]>(
    () => data?.pages.flatMap((page) => page.data) ?? [],
    [data],
  );

  // Lightweight probe — we only need to know if at least one playlist
  // exists so we can swap the flow CTA copy. Failures hide the chip.
  useEffect(() => {
    let cancelled = false;
    listPlaylists({ pageSize: 1 })
      .then((res) => {
        if (cancelled) return;
        setHasPlaylists(res.data.length > 0);
      })
      .catch(() => {
        if (cancelled) return;
        setHasPlaylists(null);
      });
    return (): void => {
      cancelled = true;
    };
  }, []);

  // Switching the status tab swaps the API-backed set, so any pending
  // bulk selection (ids from the previous tab) must be dropped.
  useEffect(() => {
    clearBulkSelection('designs');
  }, [statusFilter, clearBulkSelection]);

  // System/internal designs (the `__gap__` blank slide, any future
  // `__`-namespaced plumbing) are hidden from the customer-facing list,
  // count, and empty-state so the double-underscore internals never leak.
  // Filtered once here so the count, the list, and the "no designs yet"
  // empty state all agree on the same set.
  const userDesigns = useMemo<Design[]>(
    () => designs.filter((d) => !isSystemDesign(d)),
    [designs],
  );

  const visible = useMemo<Design[]>(() => {
    const q = search.trim().toLowerCase();
    return userDesigns.filter((d) => {
      if (q && !d.name.toLowerCase().includes(q)) return false;
      if (tagFilter !== 'all' && !d.tags.includes(tagFilter)) return false;
      return true;
    });
  }, [userDesigns, search, tagFilter]);

  const filtersActive =
    statusFilter !== 'all' || search.trim() !== '' || tagFilter !== 'all';

  // Select-all-matching honesty (Phase 5, ADR 192): the header checkbox can
  // only ever reach rows the infinite query has LOADED. `hasNextPage` tells
  // <DesignsBulkActions> whether more designs match the active filters
  // beyond what's selected, so it can hint instead of implying completeness
  // — `DesignsListPage` is cursor-only (no server total), so the hint is
  // approximate, never a fabricated count.
  const allLoadedSelected =
    visible.length > 0 && visible.every((d) => selectedIds.includes(d.id));
  const toggleSelectAll = (checked: boolean): void => {
    setBulkSelection('designs', checked ? visible.map((d) => d.id) : []);
  };

  const clearFilters = useCallback((): void => {
    setStatusFilter('all');
    setSearch('');
    setTagFilter('all');
  }, []);

  // Refetch the loaded pages after a bulk run — publish flips status,
  // delete drops rows, so the cached set must be replaced. (The bulk
  // mutation also invalidates the cluster root, but the page owns the
  // explicit refresh of the set it is showing.)
  const refreshAfterBulk = useCallback(async (): Promise<void> => {
    await refetch();
  }, [refetch]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('page.title')}
        description={t('page.description')}
        // MOBILE.md §3b: one pinned primary action; the template shortcut and
        // the cross-sell link collapse into the overflow below `lg`.
        primaryAction={
          <Button
            onClick={() => setCreateOpen(true)}
            data-testid="designs-new-button"
          >
            <Plus className="h-4 w-4" />
            {t('actions.new')}
          </Button>
        }
        secondaryActionsLabel={tCommon('moreActions')}
        secondaryActions={[
          {
            key: 'templates',
            label: t('actions.startFromTemplate'),
            href: '/templates',
            testId: 'designs-templates-cta',
          },
          ...(hasPlaylists !== null
            ? [
                {
                  key: 'flow',
                  label: hasPlaylists
                    ? t('actions.addToPlaylist')
                    : t('actions.createPlaylist'),
                  icon: <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />,
                  href: '/playlists',
                  testId: 'designs-flow-cta',
                },
              ]
            : []),
        ]}
      />

      {isLoading ? (
        // Skeleton matches `loading.tsx` (same `<GridSkeleton>` /
        // `<ListSkeleton>`) so the route-transition state morphs into
        // the data-fetch state with no spinner flash. The skeleton's
        // grid/list shape follows the user's persisted view mode so
        // the layout doesn't reflow when designs land. Only the
        // first-ever load hits this branch — a return visit paints the
        // cached pages immediately (background refetch via the hook's
        // `refetchOnMount: 'always'`), so there's no skeleton flash.
        <div data-testid="designs-loading">
          {viewMode === 'icons' ? (
            <GridSkeleton count={PAGE_SIZE} aspect="16/9" />
          ) : (
            <ListSkeleton count={PAGE_SIZE} />
          )}
        </div>
      ) : isError ? (
        <QueryError testId="designs-error" error={error} onRetry={() => void refetch()} />
      ) : userDesigns.length === 0 && statusFilter === 'all' ? (
        <EmptyState
          testId="designs-empty"
          icon={Palette}
          title={t('empty.title')}
          description={t('empty.description')}
          primaryCta={{
            label: t('actions.new'),
            icon: Plus,
            onClick: () => setCreateOpen(true),
          }}
          secondaryCta={{
            label: t('empty.secondaryLabel'),
            href: '/templates',
          }}
          footer={
            <EmptyStateHelp
              testId="designs-empty-help"
              prompt={tHelp('newHere')}
              learnMoreLabel={tHelp('learnMore')}
              learnMoreHref="/help#designs"
              // The list empty state offers the NAV walkthrough (sidebar
              // anchors exist here). The `designer` canvas sub-tour anchors
              // (elements/properties/canvas/save) only exist on the editor
              // route /designs/[id]; launching it here painted anchorless
              // centered bubbles, so it lives with the editor, not the list.
              tourId="nav"
              tourLabel={tHelp('takeTour')}
            />
          }
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <CollectionToolbar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder={t('toolbar.searchPlaceholder')}
            searchAriaLabel={t('toolbar.searchAriaLabel')}
            searchTestId="designs-search"
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            viewSection="designs"
            filters={
              <div
                className="flex items-center gap-1 rounded-md border border-border bg-bg-tertiary p-0.5"
                role="tablist"
                aria-label={t('toolbar.statusAriaLabel')}
              >
                {STATUS_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === tab.id}
                    onClick={() => setStatusFilter(tab.id)}
                    data-testid={`designs-tab-${tab.id}`}
                    className={cn(
                      // 44px touch floor below `lg`; dense on pointer (MOBILE.md §3).
                      'rounded px-3 py-1 text-xs font-medium transition-colors max-lg:inline-flex max-lg:h-11 max-lg:min-w-11 max-lg:items-center max-lg:justify-center',
                      statusFilter === tab.id
                        ? 'bg-accent-primary text-[color:var(--accent-on)]'
                        : 'text-text-secondary hover:text-text-primary',
                    )}
                  >
                    {t(`status.${tab.labelKey}`)}
                  </button>
                ))}
              </div>
            }
          />

          {/* Sticky bulk-action toolbar — renders only when ≥1 design
              is selected (route-keyed selection store). `loadedCount` +
              `hasMore` let it hint when a "select all" covers only what's
              loaded, not every design matching the active filters
              (Phase 5, ADR 192). */}
          <DesignsBulkActions
            onAfterBulk={refreshAfterBulk}
            loadedCount={visible.length}
            hasMore={hasNextPage}
          />

          {userDesigns.length > 0 ? (
            <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-text-secondary">
              <span data-testid="designs-count">
                {visible.length === userDesigns.length
                  ? t('count.all', { count: visible.length })
                  : t('count.filtered', { visible: visible.length, total: userDesigns.length })}
              </span>
              {filtersActive && (
                <button type="button" onClick={clearFilters} className="font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]" data-testid="designs-clear-filters">
                  {tCommon('clearFilters')}
                </button>
              )}
            </div>
          ) : null}

          {visible.length === 0 ? (
            <NoMatchState
              message={t('empty.noMatch')}
              onClearFilters={filtersActive ? clearFilters : undefined}
              clearFiltersLabel={tCommon('clearFilters')}
              testId="designs-no-match"
            />
          ) : viewMode === 'details' ? (
            <div data-testid="designs-list">
              <div className="hidden items-center border-b border-border bg-bg-tertiary/40 px-4 py-2 sm:flex">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                  <input
                    type="checkbox"
                    data-testid="design-select-all"
                    aria-label={tCommon('selectAll')}
                    checked={allLoadedSelected}
                    onChange={(e) => toggleSelectAll(e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
                  />
                </span>
              </div>
              {visible.map((design) => (
                <DesignRow key={design.id} design={design} />
              ))}
            </div>
          ) : (
            <div
              className="grid grid-cols-2 gap-2 p-2 sm:gap-3 sm:p-3 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5"
              data-testid="designs-grid"
            >
              {visible.map((design) => (
                <DesignCard
                  key={design.id}
                  design={design}
                  onTagClick={setTagFilter}
                  selectable
                  withActions
                />
              ))}
            </div>
          )}

          {hasNextPage && (
            <div className="flex justify-center border-t border-border p-4">
              <Button
                variant="secondary"
                onClick={() => void fetchNextPage()}
                disabled={isFetchingNextPage}
                data-testid="designs-load-more"
              >
                {isFetchingNextPage ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {tCommon('loading')}
                  </>
                ) : (
                  tCommon('loadMore')
                )}
              </Button>
            </div>
          )}
        </Card>
      )}

      <CreateDesignDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
