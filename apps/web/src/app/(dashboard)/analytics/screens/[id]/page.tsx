'use client';

import { useParams, useRouter } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Card, CardHeader, CardTitle } from '@/components/shared/card';
import { Input } from '@/components/shared/input';
import { PlaysTable } from '@/components/analytics/PlaysTable';
import { UptimeStrip } from '@/components/analytics/UptimeStrip';
import { ScreenActivityTimeline } from '@/components/analytics/ScreenActivityTimeline';
import { useScreenAnalyticsDetail } from '@/hooks/useAnalytics';
import { QueryError } from '@/components/shared/query-error';
import { screenStatusBadgeKey } from '@/lib/format-analytics';

export default function ScreenAnalyticsPage(): JSX.Element {
  const t = useTranslations('analytics');
  const tStatus = useTranslations('analytics.statusBadge');
  const tCommon = useTranslations('common');
  const locale = useLocale();

  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = typeof params.id === 'string' ? params.id : '';

  const lastSeenFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [locale],
  );

  // `from`/`to` are the editable date inputs; `appliedRange` is what the
  // query is actually keyed on. The "Apply" button commits the inputs into
  // `appliedRange`, which produces a new query key and refetches.
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [appliedRange, setAppliedRange] = useState<{ from: string; to: string }>(
    { from: '', to: '' },
  );

  const { data, isLoading: loading, isError, error, refetch } = useScreenAnalyticsDetail(
    id,
    appliedRange,
  );
  const screen = data?.screen ?? null;
  const uptime = data?.uptime ?? null;
  const events = useMemo(() => data?.events ?? [], [data]);

  const handleApplyRange = useCallback((): void => {
    setAppliedRange({ from, to });
  }, [from, to]);

  // Synthesize a 7-cell uptime strip from the single 7d summary. In 5.0 we
  // don't persist a per-day breakdown — every day gets the aggregate %. This
  // keeps the visual affordance in place and makes the per-day data drop-in
  // once the heartbeat-trail table lands.
  const days = useMemo(() => {
    const now = new Date();
    const pct = uptime?.uptimePercentLast7d ?? 0;
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(now);
      d.setUTCDate(d.getUTCDate() - (6 - i));
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      return { date: yyyy + '-' + mm + '-' + dd, uptimePercent: pct };
    });
  }, [uptime]);

  const title = screen?.name ?? t('perScreen.fallbackTitle');
  const description = screen
    ? t('perScreen.descriptionTemplate', {
        lastSeen: screen.lastSeenAt
          ? lastSeenFormatter.format(new Date(screen.lastSeenAt))
          : t('perScreen.lastSeenNever'),
        status: tStatus(screenStatusBadgeKey(screen.status)),
      })
    : t('perScreen.descriptionLoading');

  return (
    <div>
      <Button
        variant="ghost"
        onClick={() => router.push('/analytics')}
        className="mb-3"
      >
        <ArrowLeft className="h-4 w-4 mr-2" />
        {t('common.backToOverview')}
      </Button>

      <PageHeader title={title} description={description} />

      {isError ? (
        <QueryError
          testId="screen-analytics-error"
          error={error}
          onRetry={() => void refetch()}
          className="mb-6"
        />
      ) : null}

      <section aria-label={t('perScreen.timelineAriaLabel')} className="mb-8">
        <Card>
          <CardHeader>
            <CardTitle>{t('perScreen.timelineTitle')}</CardTitle>
          </CardHeader>
          <div className="px-6 pb-6">
            <ScreenActivityTimeline screenId={id} defaultGranularity="recent2h" />
          </div>
        </Card>
      </section>

      <section aria-label={t('perScreen.uptimeAriaLabel')} className="mb-8">
        <Card>
          <CardHeader>
            <CardTitle>{t('perScreen.uptimeTitle')}</CardTitle>
          </CardHeader>
          <UptimeStrip days={days} />
        </Card>
      </section>

      <section aria-label={t('perScreen.playsAriaLabel')} className="mb-8">
        <Card>
          <CardHeader>
            <CardTitle>{t('perScreen.playsTitle')}</CardTitle>
          </CardHeader>
          <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-text-secondary">
                {t('filter.from')}
              </span>
              <Input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-text-secondary">
                {t('filter.to')}
              </span>
              <Input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            <div className="flex items-end">
              <Button onClick={handleApplyRange} disabled={loading}>
                {loading ? tCommon('loading') : t('perScreen.applyIdle')}
              </Button>
            </div>
          </div>
          <PlaysTable events={events} hideScreenColumn />
        </Card>
      </section>
    </div>
  );
}
