'use client';

import { useCallback, useMemo, useState } from 'react';
import { LayoutGrid, Loader2, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import type { VideoWall } from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { EmptyState, NoMatchState } from '@/components/shared/empty-state';
import { CollectionToolbar } from '@/components/shared/CollectionToolbar';
import { GridSkeleton, ListSkeleton } from '@/components/shared/skeletons';
import { VideoWallCard } from '@/components/video-walls/VideoWallCard';
import { VideoWallRow } from '@/components/video-walls/VideoWallRow';
import { CreateVideoWallDialog } from '@/components/video-walls/CreateVideoWallDialog';
import { useViewMode } from '@/hooks/useViewMode';
import {
  useVideoWallsInfiniteList,
  videoWallsKeys,
} from '@/hooks/useVideoWalls';
import { useAuthStore } from '@/stores/authStore';
import { QueryError } from '@/components/shared/query-error';

/**
 * VideoWalls list page.
 *
 * A VideoWall is the spatial canvas of a signage installation — it drives
 * one screen or a wall of synchronized screens. This page lists the
 * org's layouts behind the standard `CollectionToolbar` (search +
 * Icons/Details view toggle, sticky per section via `useViewMode`) with
 * loading / error / empty states. Icons mode is the schematic card grid;
 * Details mode is the dense `VideoWallRow` list. The visual
 * drag-and-drop editor is a separate slice; a card/row links into the
 * detail view.
 *
 * Server state lives in TanStack Query (`useVideoWallsInfiniteList`);
 * the list is cursor-paginated so the "Load more" button drives
 * `fetchNextPage`. Search is client-side over the loaded pages (typing
 * stays instant, matching Designs). The items' delete/rename callbacks
 * invalidate the cluster root key rather than reconciling a local
 * array — the cache is the single source of truth, and an org switch
 * clears it wholesale. Only genuine UI state (the create-dialog open
 * flag, the search text) stays in `useState`.
 */
export default function VideoWallsPage(): JSX.Element {
  const t = useTranslations('videoWalls');
  const tCommon = useTranslations('common');

  const [createOpen, setCreateOpen] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  // Icons stays the default so the schematic previews remain the first
  // thing you see; Details is the dense alternative. Sticky per section.
  const { viewMode, setViewMode } = useViewMode('video-walls', 'icons');

  const queryClient = useQueryClient();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);

  const {
    data,
    isLoading,
    isError,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useVideoWallsInfiniteList();

  const layouts = useMemo<VideoWall[]>(
    () => data?.pages.flatMap((page) => page.data) ?? [],
    [data],
  );

  const visible = useMemo<VideoWall[]>(() => {
    const q = search.trim().toLowerCase();
    if (!q) return layouts;
    return layouts.filter((l) => l.name.toLowerCase().includes(q));
  }, [layouts, search]);

  const filtersActive = search.trim() !== '';
  const clearFilters = (): void => setSearch('');

  // The cards/rows own their own delete/rename API calls and report back
  // via these callbacks; we translate that into a cache invalidation so
  // the list re-derives from the server rather than from a stale local
  // array.
  const invalidateList = useCallback((): void => {
    void queryClient.invalidateQueries({
      queryKey: videoWallsKeys.all(activeOrgId),
    });
  }, [queryClient, activeOrgId]);

  const handleDeleted = useCallback((): void => {
    invalidateList();
  }, [invalidateList]);

  const handleUpdated = useCallback(
    (_updated: VideoWall): void => {
      invalidateList();
    },
    [invalidateList],
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('page.title')}
        description={t('page.description')}
        actions={
          <Button
            onClick={() => setCreateOpen(true)}
            data-testid="layouts-new-button"
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t('actions.new')}
          </Button>
        }
      />

      {isLoading ? (
        // Skeleton matches `loading.tsx` (same `<GridSkeleton>` /
        // `<ListSkeleton>`) and follows the user's persisted view mode
        // so the layout doesn't reflow when the walls land.
        <div data-testid="layouts-loading">
          {viewMode === 'icons' ? (
            <GridSkeleton count={8} aspect="16/9" />
          ) : (
            <ListSkeleton count={8} />
          )}
        </div>
      ) : isError ? (
        <QueryError testId="layouts-error" error={error} onRetry={() => void refetch()} />
      ) : layouts.length === 0 ? (
        <EmptyState
          testId="layouts-empty"
          icon={LayoutGrid}
          title={t('empty.title')}
          description={t('empty.description')}
          primaryCta={{
            label: t('actions.new'),
            icon: Plus,
            onClick: () => setCreateOpen(true),
            testId: 'layouts-empty-new',
          }}
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <CollectionToolbar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder={t('toolbar.searchPlaceholder')}
            searchAriaLabel={t('toolbar.searchAriaLabel')}
            searchTestId="layouts-search"
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            viewSection="video-walls"
          />

          <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-text-secondary">
            <span data-testid="layouts-count">
              {visible.length === layouts.length
                ? t('count', { count: visible.length })
                : t('countFiltered', {
                    visible: visible.length,
                    total: layouts.length,
                  })}
            </span>
          </div>

          {visible.length === 0 ? (
            <NoMatchState
              message={t('empty.noMatch')}
              onClearFilters={filtersActive ? clearFilters : undefined}
              clearFiltersLabel={tCommon('clearFilters')}
              testId="layouts-no-match"
            />
          ) : viewMode === 'details' ? (
            <div data-testid="layouts-list">
              {visible.map((layout) => (
                <VideoWallRow
                  key={layout.id}
                  layout={layout}
                  onDeleted={handleDeleted}
                  onUpdated={handleUpdated}
                />
              ))}
            </div>
          ) : (
            <div
              className="grid grid-cols-1 gap-4 p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-3 2xl:grid-cols-4"
              data-testid="layouts-grid"
            >
              {visible.map((layout) => (
                <VideoWallCard
                  key={layout.id}
                  layout={layout}
                  onDeleted={handleDeleted}
                  onUpdated={handleUpdated}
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
                data-testid="layouts-load-more"
              >
                {isFetchingNextPage ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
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

      <CreateVideoWallDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
