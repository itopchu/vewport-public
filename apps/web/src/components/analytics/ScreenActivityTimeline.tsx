'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type {
  ScreenActivity,
  ScreenActivityGranularity,
} from '@vewport/shared-types';
import { getScreenActivity } from '@/lib/analytics-api';
import { bucketStatusBadgeKey } from '@/lib/format-analytics';
import { cn } from '@/lib/utils';

interface ScreenActivityTimelineProps {
  screenId: string;
  /**
   * Which granularity to show first. Defaults to `day`. The per-screen detail
   * page passes `recent2h` so the fine "last 2 hours" view is the default tab.
   */
  defaultGranularity?: ScreenActivityGranularity;
  /**
   * Compact mode for the overview rows: no granularity tabs / legend / axis
   * labels, a shorter bar strip, and the granularity is pinned to
   * {@link ScreenActivityTimelineProps.defaultGranularity}. Just the strip.
   */
  compact?: boolean;
}

const GRANULARITIES: ScreenActivityGranularity[] = [
  'recent2h',
  'hour',
  'day',
  'week',
];

type TimelineLabelKey =
  | 'granularityRecent2h'
  | 'granularityHour'
  | 'granularityDay'
  | 'granularityWeek';

function granularityLabelKey(g: ScreenActivityGranularity): TimelineLabelKey {
  switch (g) {
    case 'recent2h':
      return 'granularityRecent2h';
    case 'hour':
      return 'granularityHour';
    case 'day':
      return 'granularityDay';
    case 'week':
      return 'granularityWeek';
  }
}

/**
 * Per-screen behaviour log: one bar per time bucket, coloured by the
 * dominant connectivity status in that bucket (online vs offline,
 * derived from the heartbeat trail). Granularity zooms the resolution.
 * This is the headline artifact of the Analytics screen view.
 */
export function ScreenActivityTimeline({
  screenId,
  defaultGranularity = 'day',
  compact = false,
}: ScreenActivityTimelineProps): JSX.Element {
  const t = useTranslations('analytics.timeline');
  const tStatus = useTranslations('analytics.statusBadge');
  const locale = useLocale();

  const hourFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
      }),
    [locale],
  );

  const dayFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        month: 'short',
        day: 'numeric',
      }),
    [locale],
  );

  const timeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        hour: '2-digit',
        minute: '2-digit',
      }),
    [locale],
  );

  const [granularity, setGranularity] =
    useState<ScreenActivityGranularity>(defaultGranularity);
  const [data, setData] = useState<ScreenActivity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getScreenActivity(screenId, granularity)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return (): void => {
      cancelled = true;
    };
  }, [screenId, granularity]);

  const fmtBucket = (iso: string, g: ScreenActivityGranularity): string => {
    const d = new Date(iso);
    if (g === 'recent2h') {
      return timeFormatter.format(d);
    }
    if (g === 'hour') {
      return hourFormatter.format(d);
    }
    if (g === 'week') {
      return t('weekOf', { date: d });
    }
    return dayFormatter.format(d);
  };

  const onlineCount =
    data?.buckets.filter((b) => b.status === 'online').length ?? 0;
  const total = data?.buckets.length ?? 0;

  return (
    <div data-testid="screen-activity-timeline">
      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex items-center gap-1 rounded-md border border-border bg-bg-tertiary p-0.5"
            role="tablist"
            aria-label={t('granularityAria')}
          >
            {GRANULARITIES.map((g) => (
              <button
                key={g}
                type="button"
                role="tab"
                aria-selected={granularity === g}
                data-testid={`activity-granularity-${g}`}
                onClick={() => setGranularity(g)}
                className={cn(
                  'rounded px-2.5 py-1 text-xs font-medium transition-colors',
                  granularity === g
                    ? 'bg-accent-primary text-[color:var(--accent-on)]'
                    : 'text-text-secondary hover:text-text-primary',
                )}
              >
                {t(granularityLabelKey(g))}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 text-xs text-text-tertiary">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-status-success" />
              {t('legendOnline')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm border border-border bg-bg-tertiary" />
              {t('legendOffline')}
            </span>
            {!loading && total > 0 && (
              <span className="font-mono tabular-nums">
                {t('counter', { online: onlineCount, total })}
              </span>
            )}
          </div>
        </div>
      )}

      <div className={cn(compact ? 'mt-0' : 'mt-4')}>
        {loading ? (
          <p
            className={cn(
              'text-center text-text-tertiary',
              compact ? 'py-2 text-xs' : 'py-8 text-sm',
            )}
          >
            {t('loading')}
          </p>
        ) : error !== null ? (
          <p
            className={cn(
              'text-center text-status-error',
              compact ? 'py-2 text-xs' : 'py-8 text-sm',
            )}
          >
            {error}
          </p>
        ) : !data || data.buckets.length === 0 ? (
          <p
            className={cn(
              'text-center text-text-tertiary',
              compact ? 'py-2 text-xs' : 'py-8 text-sm',
            )}
          >
            {t('empty')}
          </p>
        ) : (
          <div
            className={cn(
              'flex items-end gap-[0.1875rem]',
              compact ? 'h-8' : 'h-20',
            )}
            role="img"
            aria-label={t('chartAria', { online: onlineCount, total })}
          >
            {data.buckets.map((b) => (
              <div
                key={b.start}
                title={t('bucketTooltip', {
                  bucket: fmtBucket(b.start, granularity),
                  status: tStatus(bucketStatusBadgeKey(b.status)),
                  heartbeats: b.heartbeats,
                })}
                className={cn(
                  'min-w-0 flex-1 rounded-sm transition-colors',
                  b.status === 'online'
                    ? 'h-full bg-status-success'
                    : 'h-1/3 self-end border border-border bg-bg-tertiary',
                )}
              />
            ))}
          </div>
        )}
        {!compact && !loading && error === null && data && data.buckets.length > 0 && (
          <div className="mt-2 flex justify-between text-3xs text-text-tertiary">
            <span>{fmtBucket(data.buckets[0]!.start, granularity)}</span>
            <span>
              {fmtBucket(data.buckets[data.buckets.length - 1]!.start, granularity)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
