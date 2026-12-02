'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { ArrowRight, FileText, MonitorPlay, PlayCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { PlaysTable } from '@/components/analytics/PlaysTable';
import { ScreensSection } from '@/components/analytics/ScreensSection';
import { useAnalyticsOverview, type ScreenWithUptime } from '@/hooks/useAnalytics';
import { QueryError } from '@/components/shared/query-error';

/**
 * Recent plays is a compact preview, not the audit trail — the full
 * filterable feed lives at `/analytics/proof-of-play`. Keeping this list
 * short is also what makes "collapsed by default" a sensible default: a
 * 10-row table costs nothing to keep mounted while folded.
 */
const RECENT_PLAYS_LIMIT = 10;

export default function AnalyticsPage(): JSX.Element {
  const t = useTranslations('analytics');
  const tCommon = useTranslations('common');

  const { data, isLoading, isError, error, refetch } = useAnalyticsOverview();
  const recent = useMemo(
    () => (data?.recent ?? []).slice(0, RECENT_PLAYS_LIMIT),
    [data],
  );
  const screens = useMemo<ScreenWithUptime[]>(() => data?.screens ?? [], [data]);

  return (
    <div data-testid="analytics-page">
      <PageHeader
        title={t('page.title')}
        description={t('page.description')}
        primaryAction={
          <Link href="/analytics/proof-of-play" prefetch={false}>
            <Button variant="secondary" data-testid="analytics-proof-of-play-cta">
              <FileText className="h-4 w-4 mr-2" aria-hidden />
              {t('toolbar.proofOfPlay')}
            </Button>
          </Link>
        }
      />

      {isError ? (
        <QueryError
          testId="analytics-error"
          error={error}
          onRetry={() => void refetch()}
          className="mt-6"
        />
      ) : null}

      {/* Screens and Recent plays fold independently (Analytics redesign,
          2026-08) — Screens open by default since it's the fleet-health
          view most visits are for; Recent plays collapsed since the full
          audit trail already has its own page. */}
      <section aria-label={t('overview.screensAriaLabel')} className="mt-8">
        <CollapsibleSection
          title={t('overview.screensTitle')}
          icon={MonitorPlay}
          defaultOpen
          testId="analytics-screens-section"
        >
          {isLoading ? (
            <p className="text-sm text-text-secondary">{tCommon('loading')}</p>
          ) : (
            <ScreensSection
              screens={screens}
              emptyLabel={t('overview.screensEmpty')}
            />
          )}
        </CollapsibleSection>
      </section>

      <section aria-label={t('overview.recentPlaysAriaLabel')} className="mt-6">
        <CollapsibleSection
          title={t('overview.recentPlaysTitle')}
          icon={PlayCircle}
          testId="analytics-recent-plays-section"
        >
          <div className="flex flex-col gap-3">
            <PlaysTable events={recent} />
            <Link
              href="/analytics/proof-of-play"
              prefetch={false}
              data-testid="analytics-view-all-plays"
              className="inline-flex min-h-11 items-center gap-1 self-start text-sm font-medium text-accent-text hover:underline lg:min-h-0"
            >
              {t('overview.viewAllPlays')}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>
        </CollapsibleSection>
      </section>
    </div>
  );
}
