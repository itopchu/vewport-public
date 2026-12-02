'use client';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, MonitorSmartphone, Plus } from 'lucide-react';
import { ScreenStatus, type Screen } from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { EmergencyBroadcastButton } from '@/components/alerts/EmergencyBroadcastButton';
import { Card } from '@/components/shared/card';
import { EmptyState, NoMatchState } from '@/components/shared/empty-state';
import { EmptyStateHelp } from '@/components/shared/EmptyStateHelp';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { QueryError } from '@/components/shared/query-error';
import { useGroupsList } from '@/stores/screensStore';
import {
  screensKeys,
  useScreenGroupsQuery,
  useScreenStatsQuery,
  useScreensInfinite,
  type ScreensListFilters,
} from '@/hooks/useScreens';
import { useAuthStore } from '@/stores/authStore';
import {
  useBulkSelectionIds,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useAutoOpenFromQueryParam } from '@/hooks/useAutoOpenFromQueryParam';
import { useResponsiveColumns } from '@/hooks/useResponsiveColumns';
import { cn } from '@/lib/utils';
import { ScreenListRow } from '@/components/screens/ScreenListRow';
import { ScreenCard } from '@/components/screens/ScreenCard';
import { ScreensBulkActions } from '@/components/screens/ScreensBulkActions';
import { AddScreenModal } from '@/components/screens/AddScreenModal';
import { CollectionToolbar } from '@/components/shared/CollectionToolbar';
import { WindowVirtualList } from '@/components/shared/WindowVirtualList';
import { useViewMode } from '@/hooks/useViewMode';

type StatusFilter = 'all' | ScreenStatus;
type GroupFilter = 'all' | 'none' | string;
type PlaylistFilter = 'all' | string;

/**
 * Strict labelKey for each filterable status — kept aligned with the
 * `screens.statusBadge.{online|offline|pairing|error}` catalog keys.
 */
type StatusOption = {
  id: ScreenStatus;
  labelKey: 'online' | 'offline' | 'pairing' | 'error';
};

const STATUS_OPTIONS: readonly StatusOption[] = [
  { id: ScreenStatus.ONLINE, labelKey: 'online' },
  { id: ScreenStatus.OFFLINE, labelKey: 'offline' },
  { id: ScreenStatus.PAIRING, labelKey: 'pairing' },
  { id: ScreenStatus.ERROR, labelKey: 'error' },
];

const COL_CLASS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
};

function chunk<T>(arr: T[], size: number): T[][] {
  if (size <= 1) return arr.map((x) => [x]);
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

export default function ScreensPage(): JSX.Element {
  const t = useTranslations('screens');
  const tStatus = useTranslations('screens.statusBadge');
  const tCommon = useTranslations('common');
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);

  const [addOpen, setAddOpen] = useState(false);
  // The command palette's "Pair a screen" action lands here via `?new=1` and
  // opens the SAME add-screen dialog the page's own "Add screen" button opens.
  useAutoOpenFromQueryParam('new', '/screens', () => setAddOpen(true));
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all');
  const [playlistFilter, setPlaylistFilter] = useState<PlaylistFilter>('all');
  // Screens default to the dense Details list (status/last-seen/group +
  // inline group select). Icons is the card-grid alternative. Sticky per
  // section.
  const { viewMode, setViewMode } = useViewMode('screens', 'details');
  const columns = useResponsiveColumns();

  // Search is applied SERVER-side (debounced) so filtering is correct across the
  // whole fleet, not just the rows already loaded.
  const debouncedSearch = useDebouncedValue(search.trim(), 300);

  // All screen filters resolve to a single server-side query. The group
  // "none" pseudo-value maps to the `ungrouped` flag; a real group id maps
  // to `groupId`.
  const filters: ScreensListFilters = useMemo(
    () => ({
      status: statusFilter === 'all' ? undefined : statusFilter,
      groupId:
        groupFilter !== 'all' && groupFilter !== 'none' ? groupFilter : undefined,
      ungrouped: groupFilter === 'none' ? true : undefined,
      playlistId: playlistFilter === 'all' ? undefined : playlistFilter,
      search: debouncedSearch.length > 0 ? debouncedSearch : undefined,
    }),
    [statusFilter, groupFilter, playlistFilter, debouncedSearch],
  );

  // Lazily-paged screens (the main list) + fleet-wide counters.
  const {
    screens,
    total: matchingTotal,
    isLoading,
    isError,
    error: listError,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch: refetchScreens,
  } = useScreensInfinite(filters);
  const statsQuery = useScreenStatsQuery();
  const stats = statsQuery.data ?? null;
  // Seed groups for the filter dropdown + inline row pickers.
  const groupsQuery = useScreenGroupsQuery();
  const groups = useGroupsList();

  // Cold-start spinner only when nothing is cached yet (SWR-style: prior rows
  // render instantly and refresh in the background).
  const grandTotal = stats?.total ?? null;
  const coldStart =
    (isLoading || statsQuery.isLoading) && screens.length === 0 && grandTotal === null;
  const hasQueryError = isError || statsQuery.isError || groupsQuery.isError;
  const primaryQueryError = listError ?? statsQuery.error ?? groupsQuery.error;
  const retryAll = (): void => {
    void refetchScreens();
    void statsQuery.refetch();
    void groupsQuery.refetch();
  };

  const needsAttention = stats?.attention ?? 0;

  // "By playlist" options derive from the DISTINCT {id, name} pairs on the
  // loaded rows (best-effort labels). The selection drives a SERVER-side
  // `playlistId` filter, so the resulting list is correct fleet-wide even
  // though the option labels come from what's loaded.
  const playlistOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of screens) {
      if (s.currentPlaylistId) {
        map.set(s.currentPlaylistId, s.currentPlaylistName ?? s.currentPlaylistId);
      }
    }
    return Array.from(map, ([id, name]) => ({ id, name })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }, [screens]);

  const filtersActive =
    statusFilter !== 'all' ||
    groupFilter !== 'all' ||
    playlistFilter !== 'all' ||
    search.trim().length > 0;
  const clearFilters = (): void => {
    setStatusFilter('all');
    setGroupFilter('all');
    setPlaylistFilter('all');
    setSearch('');
  };

  const handleEndReached = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) {
      fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // A newly paired screen (or a bulk membership change) must re-page the list +
  // refresh the counters, so invalidate the whole screens cluster.
  const invalidateScreens = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: screensKeys.all(orgId) });
  }, [queryClient, orgId]);

  return (
    <div>
      <PageHeader
        title={t('page.title')}
        description={t('page.description')}
        actions={
          <>
            <EmergencyBroadcastButton variant="secondary" />
            <Button variant="secondary" asChild>
              <Link href="/screens/groups">{t('actions.manageGroups')}</Link>
            </Button>
            <Button onClick={() => setAddOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden />
              {t('actions.add')}
            </Button>
          </>
        }
      />

      {hasQueryError && !coldStart && (
        <QueryError
          testId="screens-error"
          error={primaryQueryError}
          onRetry={retryAll}
          className="mb-4"
        />
      )}

      {!coldStart && needsAttention > 0 && (
        <div
          data-testid="screens-attention-banner"
          className="mb-4 flex items-center gap-3 rounded-md border border-status-warning/30 bg-[var(--tone-warning-bg)] px-4 py-3 text-sm text-[var(--tone-warning-fg)]"
        >
          <AlertTriangle className="h-4 w-4" aria-hidden />
          <span>{t('attention.message', { count: needsAttention })}</span>
          <button
            type="button"
            onClick={() => setStatusFilter(ScreenStatus.ERROR)}
            className="ml-auto text-xs font-medium underline-offset-2 hover:underline"
            data-testid="screens-attention-filter"
          >
            {t('attention.action')}
          </button>
        </div>
      )}

      <Card className="overflow-hidden p-0">
        <CollectionToolbar
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder={t('toolbar.searchPlaceholder')}
          searchAriaLabel={t('toolbar.searchAriaLabel')}
          searchTestId="screens-search"
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          viewSection="screens"
          filters={
            <>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                aria-label={t('filters.statusAriaLabel')}
                className="h-10 max-lg:h-11 rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
              >
                <option value="all">{t('filters.statusAll')}</option>
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {tStatus(opt.labelKey)}
                  </option>
                ))}
              </select>
              <select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                aria-label={t('filters.groupAriaLabel')}
                className="h-10 max-lg:h-11 rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
              >
                <option value="all">{t('filters.groupAll')}</option>
                <option value="none">{t('filters.groupNone')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <select
                value={playlistFilter}
                onChange={(e) => setPlaylistFilter(e.target.value)}
                aria-label={t('filters.byPlaylist')}
                className="h-10 max-lg:h-11 rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
              >
                <option value="all">{t('filters.allPlaylists')}</option>
                {playlistOptions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </>
          }
        />

        {coldStart ? (
          <div className="flex items-center justify-center py-16">
            <LoadingSpinner />
          </div>
        ) : grandTotal === 0 ? (
          <EmptyFirstRun onAdd={() => setAddOpen(true)} />
        ) : (
          <>
            {/* Sticky bulk-action toolbar — renders only when ≥1 screen
                is selected (route-keyed selection store). `matchingTotal`
                is the server's fleet-wide count for the active filters, so
                the bar can say EXACTLY how many rows a "select all" leaves
                out (Phase 5, ADR 192) — the one collection here with a
                real total to be honest with. */}
            <ScreensBulkActions
              loadedCount={screens.length}
              totalMatching={matchingTotal}
              hasMore={hasNextPage}
            />

            {/* Item-count + Clear-filters meta strip. Counts are fleet-wide
                (server totals), not "rows currently loaded". */}
            <div
              className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-text-secondary"
              data-testid="screens-count-strip"
            >
              <span data-testid="screens-count">
                {!filtersActive
                  ? t('count.allWithPaired', {
                      paired: stats?.paired ?? 0,
                      total: grandTotal ?? matchingTotal ?? 0,
                    })
                  : t('count.filtered', {
                      count: matchingTotal ?? 0,
                      total: grandTotal ?? 0,
                    })}
              </span>
              {filtersActive && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
                  data-testid="screens-clear-filters"
                >
                  {tCommon('clearFilters')}
                </button>
              )}
            </div>

            {matchingTotal === 0 ? (
              <NoMatchState
                message={t('empty.noMatch')}
                onClearFilters={filtersActive ? clearFilters : undefined}
                clearFiltersLabel={tCommon('clearFilters')}
                testId="screens-no-match"
              />
            ) : (
              <>
                <VirtualScreensList
                  screens={screens}
                  viewMode={viewMode}
                  columns={columns}
                  onStatusClick={setStatusFilter}
                  onEndReached={handleEndReached}
                />
                <ListFooter
                  hasNextPage={hasNextPage}
                  isFetchingNextPage={isFetchingNextPage}
                  onLoadMore={() => fetchNextPage()}
                />
              </>
            )}
          </>
        )}
      </Card>

      <AddScreenModal
        open={addOpen}
        onOpenChange={setAddOpen}
        onCreated={invalidateScreens}
      />
    </div>
  );
}

interface VirtualScreensListProps {
  screens: Screen[];
  viewMode: 'details' | 'icons';
  columns: number;
  onStatusClick: (status: ScreenStatus) => void;
  onEndReached: () => void;
}

/**
 * Renders the loaded screens through a window virtualizer so the mounted DOM
 * stays bounded (~visible rows) regardless of fleet size:
 *  - Details + desktop (≥2 cols) → column header + `ScreenListRow` rows.
 *  - Details + mobile (1 col)    → single-column `ScreenCard` stack.
 *  - Icons                       → `ScreenCard` grid, chunked into rows-of-N.
 */
function VirtualScreensList({
  screens,
  viewMode,
  columns,
  onStatusClick,
  onEndReached,
}: VirtualScreensListProps): JSX.Element {
  const t = useTranslations('screens');
  const tCommon = useTranslations('common');
  const isDesktopDetails = viewMode === 'details' && columns >= 2;
  const isGrid = viewMode === 'icons';

  // Select-all-matching honesty (Phase 5, ADR 192): this checkbox can only
  // reach the rows the infinite query has LOADED (`screens`, the current
  // page window) — <ScreensBulkActions> is what hints when the fleet-wide
  // total exceeds that.
  const selectedIds = useBulkSelectionIds('screens');
  const setSelection = useBulkSelectionStore((s) => s.setSelection);
  const allLoadedSelected =
    screens.length > 0 && screens.every((s) => selectedIds.includes(s.id));
  const toggleSelectAll = (checked: boolean): void => {
    setSelection('screens', checked ? screens.map((s) => s.id) : []);
  };

  if (isDesktopDetails) {
    return (
      <div data-testid="screens-list">
        <div className="grid grid-cols-[auto_auto_2fr_1fr_1fr_1fr_auto] gap-4 border-b border-border bg-bg-tertiary/40 px-4 py-2 text-xs font-medium uppercase tracking-wide text-text-tertiary">
          <span className="flex w-5 items-center justify-center">
            <input
              type="checkbox"
              data-testid="screens-select-all"
              aria-label={tCommon('selectAll')}
              checked={allLoadedSelected}
              onChange={(e) => toggleSelectAll(e.target.checked)}
              className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
            />
          </span>
          <span className="sr-only">{t('columns.preview')}</span>
          <span>{t('columns.name')}</span>
          <span>{t('columns.status')}</span>
          <span>{t('columns.lastSeen')}</span>
          <span>{t('columns.group')}</span>
          <span aria-hidden />
        </div>
        <WindowVirtualList
          items={screens}
          estimateSize={64}
          getKey={(s) => s.id}
          onEndReached={onEndReached}
          renderItem={(s) => (
            <ScreenListRow
              screen={s}
              onStatusClick={onStatusClick}
              playlistName={s.currentPlaylistName ?? null}
            />
          )}
        />
      </div>
    );
  }

  if (isGrid) {
    const rows = chunk(screens, columns);
    return (
      <WindowVirtualList
        items={rows}
        estimateSize={176}
        getKey={(row, i) => 'grid-' + (row[0]?.id ?? i)}
        onEndReached={onEndReached}
        endReachedItems={4}
        className="screens-card-grid"
        renderItem={(row, i) => (
          <div
            className={cn(
              'grid gap-3 px-4 pb-3',
              COL_CLASS[columns] ?? 'grid-cols-1',
              i === 0 && 'pt-4',
            )}
          >
            {row.map((s) => (
              <ScreenCard
                key={s.id}
                screen={s}
                onStatusClick={onStatusClick}
                playlistName={s.currentPlaylistName ?? null}
              />
            ))}
          </div>
        )}
      />
    );
  }

  // Mobile details → single-column card stack.
  return (
    <WindowVirtualList
      items={screens}
      estimateSize={150}
      getKey={(s) => s.id}
      onEndReached={onEndReached}
      renderItem={(s, i) => (
        <div className={cn('px-4 pb-3', i === 0 && 'pt-4')}>
          <ScreenCard
            screen={s}
            onStatusClick={onStatusClick}
            playlistName={s.currentPlaylistName ?? null}
          />
        </div>
      )}
    />
  );
}

interface ListFooterProps {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
}

/** Infinite-scroll footer: a live "loading more" row while the next page is in
 *  flight, and a keyboard-reachable "Load more" fallback when more pages exist
 *  but auto-scroll hasn't fired (short viewports / no pointer). */
function ListFooter({
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
}: ListFooterProps): JSX.Element | null {
  const tCommon = useTranslations('common');
  if (!hasNextPage && !isFetchingNextPage) return null;
  return (
    <div className="flex items-center justify-center border-t border-border px-4 py-3 text-xs text-text-secondary">
      {isFetchingNextPage ? (
        <span className="inline-flex items-center gap-2" data-testid="screens-loading-more">
          <LoadingSpinner />
          {tCommon('loading')}
        </span>
      ) : (
        <button
          type="button"
          onClick={onLoadMore}
          data-testid="screens-load-more"
          className="font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
        >
          {tCommon('loadMore')}
        </button>
      )}
    </div>
  );
}

function EmptyFirstRun({ onAdd }: { onAdd: () => void }): JSX.Element {
  const t = useTranslations('screens');
  const tHelp = useTranslations('help');
  return (
    <div className="p-10">
      <EmptyState
        testId="screens-empty"
        icon={MonitorSmartphone}
        title={t('empty.firstRunTitle')}
        description={t('empty.firstRunDescription')}
        primaryCta={{
          label: t('actions.add'),
          icon: Plus,
          onClick: onAdd,
        }}
        footer={
          <EmptyStateHelp
            testId="screens-empty-help"
            prompt={tHelp('newHere')}
            learnMoreLabel={tHelp('learnMore')}
            learnMoreHref="/help#screens"
            tourId="nav"
            tourLabel={tHelp('takeTour')}
          />
        }
      />
    </div>
  );
}
