'use client';

import { useMemo, useState } from 'react';
import { Loader2, Plus, SquareStack } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Composition } from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { EmptyState, NoMatchState } from '@/components/shared/empty-state';
import { EmptyStateHelp } from '@/components/shared/EmptyStateHelp';
import { CollectionToolbar } from '@/components/shared/CollectionToolbar';
import { GridSkeleton, ListSkeleton } from '@/components/shared/skeletons';
import { QueryError } from '@/components/shared/query-error';
import { CompositionCard } from '@/components/compositions/CompositionCard';
import { CompositionRow } from '@/components/compositions/CompositionRow';
import { CreateCompositionDialog } from '@/components/compositions/CreateCompositionDialog';
import { useViewMode } from '@/hooks/useViewMode';
import {
  COMPOSITIONS_PAGE_SIZE as PAGE_SIZE,
  useCompositionsListQuery,
} from '@/hooks/useCompositions';
import { useCompositionsList } from '@/stores/compositionsStore';

export default function CompositionsPage(): JSX.Element {
  const t = useTranslations('compositions');
  const tCommon = useTranslations('common');
  const tHelp = useTranslations('help');

  // The query owns the fetch lifecycle (loading / error / refetch /
  // org-keyed invalidation) and mirrors each loaded page into the
  // compositions store. The rendered list still reads from the store so
  // the create dialog / actions-menu / editor (out-of-scope writers that
  // call `upsertComposition` / `removeComposition`) keep reflecting in
  // the list without edits. See `useCompositions.ts` for the rationale.
  const {
    isLoading,
    isError,
    error,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useCompositionsListQuery();
  const compositions = useCompositionsList();

  const [createOpen, setCreateOpen] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const { viewMode, setViewMode } = useViewMode('compositions', 'icons');

  const visible = useMemo<Composition[]>(() => {
    const q = search.trim().toLowerCase();
    if (!q) return compositions;
    return compositions.filter((c) => c.name.toLowerCase().includes(q));
  }, [compositions, search]);

  const filtersActive = search.trim() !== '';
  const clearFilters = (): void => setSearch('');

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('page.title')}
        description={t('page.description')}
        actions={
          <Button onClick={() => setCreateOpen(true)} data-testid="compositions-new-button">
            <Plus className="h-4 w-4" />
            {t('actions.new')}
          </Button>
        }
      />

      {isLoading ? (
        <div data-testid="compositions-loading">
          {viewMode === 'icons' ? (
            <GridSkeleton count={PAGE_SIZE} aspect="16/9" />
          ) : (
            <ListSkeleton count={PAGE_SIZE} />
          )}
        </div>
      ) : isError ? (
        <QueryError testId="compositions-error" error={error} onRetry={() => void refetch()} />
      ) : compositions.length === 0 ? (
        <EmptyState
          testId="compositions-empty"
          icon={SquareStack}
          title={t('empty.title')}
          description={t('empty.description')}
          primaryCta={{
            label: t('actions.new'),
            icon: Plus,
            onClick: () => setCreateOpen(true),
          }}
          footer={
            <EmptyStateHelp
              testId="compositions-empty-help"
              prompt={tHelp('newHere')}
              learnMoreLabel={tHelp('learnMore')}
              learnMoreHref="/help#compositions"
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
            searchTestId="compositions-search"
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            viewSection="compositions"
          />

          <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-text-secondary">
            <span data-testid="compositions-count">
              {visible.length === compositions.length
                ? t('count.all', { count: visible.length })
                : t('count.filtered', { visible: visible.length, total: compositions.length })}
            </span>
          </div>

          {visible.length === 0 ? (
            <NoMatchState
              message={t('empty.noMatch')}
              onClearFilters={filtersActive ? clearFilters : undefined}
              clearFiltersLabel={tCommon('clearFilters')}
              testId="compositions-no-match"
            />
          ) : viewMode === 'details' ? (
            <div data-testid="compositions-list">
              {visible.map((c) => (
                <CompositionRow key={c.id} composition={c} />
              ))}
            </div>
          ) : (
            <div
              className="grid grid-cols-2 gap-2 p-2 sm:gap-3 sm:p-3 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5"
              data-testid="compositions-grid"
            >
              {visible.map((c) => (
                <CompositionCard key={c.id} composition={c} />
              ))}
            </div>
          )}

          {hasNextPage && (
            <div className="flex justify-center border-t border-border p-4">
              <Button
                variant="secondary"
                onClick={() => void fetchNextPage()}
                disabled={isFetchingNextPage}
                data-testid="compositions-load-more"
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

      <CreateCompositionDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
