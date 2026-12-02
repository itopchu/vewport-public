'use client';

import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import { ArrowLeft, Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { PlayEvent } from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { FilterForm, type FilterValues } from '@/components/analytics/FilterForm';
import { PlaysTable } from '@/components/analytics/PlaysTable';
import { downloadProofOfPlayCsv } from '@/lib/analytics-api';
import {
  useProofOfPlay,
  useProofOfPlayFilterOptions,
  type ProofOfPlayFilters,
} from '@/hooks/useAnalytics';
import { formatErrorMessage } from '@/lib/utils';
import { QueryError } from '@/components/shared/query-error';

const INITIAL_FILTER: ProofOfPlayFilters = {
  from: '',
  to: '',
  screenId: '',
  designId: '',
};

export default function ProofOfPlayPage(): JSX.Element {
  const t = useTranslations('analytics');
  const tCommon = useTranslations('common');

  const [filter, setFilter] = useState<ProofOfPlayFilters>(INITIAL_FILTER);
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const {
    data,
    isLoading: loading,
    isError,
    error: listError,
    refetch: refetchEvents,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage: loadingMore,
  } = useProofOfPlay(filter);

  const { data: filterOptions } = useProofOfPlayFilterOptions();

  const events = useMemo<PlayEvent[]>(
    () => (data?.pages ?? []).flatMap((page) => page.items),
    [data],
  );

  // Surface either the list query's error or a CSV-export failure. The list
  // error wins because it means the table itself is empty/stale.
  const exportOnlyError = !isError ? exportError : null;

  const handleApply = useCallback((values: FilterValues): void => {
    setFilter(values);
  }, []);

  const handleReset = useCallback((): void => {
    setFilter(INITIAL_FILTER);
  }, []);

  const handleLoadMore = useCallback((): void => {
    if (!hasNextPage) return;
    void fetchNextPage();
  }, [fetchNextPage, hasNextPage]);

  const handleExport = useCallback(async (): Promise<void> => {
    setExporting(true);
    setExportError(null);
    try {
      const isoFilter = {
        from: filter.from ? new Date(filter.from).toISOString() : undefined,
        to: filter.to ? new Date(filter.to).toISOString() : undefined,
        screenId: filter.screenId || undefined,
        designId: filter.designId || undefined,
      };
      await downloadProofOfPlayCsv(isoFilter);
    } catch (err: unknown) {
      setExportError(formatErrorMessage(err));
    } finally {
      setExporting(false);
    }
  }, [filter]);

  return (
    <div data-testid="proof-of-play-page">
      <Link href="/analytics" prefetch={false}>
        <Button variant="ghost" className="mb-3">
          <ArrowLeft className="h-4 w-4 mr-2" />
          {t('common.backToOverview')}
        </Button>
      </Link>

      <PageHeader
        title={t('proofOfPlay.title')}
        description={t('proofOfPlay.description')}
      />

      <FilterForm
        initial={filter}
        screens={(filterOptions?.screens ?? []).map((s) => ({
          id: s.id,
          name: s.name,
        }))}
        designs={(filterOptions?.designs ?? []).map((d) => ({
          id: d.id,
          name: d.name,
        }))}
        onApply={handleApply}
        onReset={handleReset}
      />

      <div className="my-4 flex items-center justify-end">
        <Button
          variant="secondary"
          onClick={() => {
            void handleExport();
          }}
          disabled={exporting}
          data-testid="export-csv-button"
        >
          <Download className="h-4 w-4 mr-2" />
          {exporting ? t('proofOfPlay.exportBusy') : t('proofOfPlay.exportIdle')}
        </Button>
      </div>

      {isError ? (
        <QueryError
          testId="proof-of-play-error"
          error={listError}
          onRetry={() => void refetchEvents()}
          className="mb-4"
        />
      ) : exportOnlyError !== null ? (
        <div className="mb-4 rounded-md border border-status-error/30 bg-status-error/10 p-3 text-sm text-status-error">
          {exportOnlyError}
        </div>
      ) : null}

      <Card className="p-0">
        <PlaysTable events={events} />
        {loading ? (
          <p className="p-4 text-sm text-text-secondary">{tCommon('loading')}</p>
        ) : null}
        {hasNextPage ? (
          <div className="p-4">
            <Button
              variant="secondary"
              onClick={handleLoadMore}
              disabled={loadingMore}
            >
              {loadingMore ? t('proofOfPlay.loadMoreBusy') : tCommon('loadMore')}
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
