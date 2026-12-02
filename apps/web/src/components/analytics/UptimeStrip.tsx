'use client';

import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

export interface UptimeStripDay {
  /** ISO date (yyyy-mm-dd). */
  date: string;
  /** 0-100 uptime percent for the day. */
  uptimePercent: number;
}

interface UptimeStripProps {
  days: UptimeStripDay[];
  className?: string;
}

/**
 * 7-cell horizontal heatmap strip. Cell colour reflects the uptime bucket:
 *   red    < 50%
 *   yellow < 90%
 *   green  ≥ 90%
 *
 * Intentionally no chart library — just CSS grid. Tooltips surface the
 * exact number on hover.
 */
export function UptimeStrip({ days, className }: UptimeStripProps): JSX.Element {
  const t = useTranslations('analytics.uptime');
  const locale = useLocale();

  const weekdayFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { weekday: 'short' }),
    [locale],
  );

  const shortDateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }),
    [locale],
  );

  const tooltipDateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }),
    [locale],
  );

  const dayLabel = (iso: string): string => {
    const d = new Date(iso + 'T00:00:00Z');
    return weekdayFormatter.format(d);
  };

  const shortDate = (iso: string): string => {
    const d = new Date(iso + 'T00:00:00Z');
    return shortDateFormatter.format(d);
  };

  const tooltipDate = (iso: string): string => {
    const d = new Date(iso + 'T00:00:00Z');
    return tooltipDateFormatter.format(d);
  };

  return (
    <div
      className={cn(
        'grid grid-cols-7 gap-2',
        className,
      )}
      aria-label={t('gridAria')}
    >
      {days.map((day) => {
        const tone = toneFor(day.uptimePercent);
        const ratio = day.uptimePercent / 100;
        return (
          <div
            key={day.date}
            title={t('cellTooltip', {
              date: tooltipDate(day.date),
              percent: ratio,
            })}
            className={cn(
              'flex h-20 flex-col items-center justify-between rounded-md border p-2 text-center text-xs',
              tone,
            )}
          >
            <span className="text-text-tertiary">{dayLabel(day.date)}</span>
            <span className="font-display text-base font-semibold text-text-primary">
              {t('percentLabel', { value: ratio })}
            </span>
            <span className="text-3xs text-text-tertiary">
              {shortDate(day.date)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function toneFor(percent: number): string {
  if (percent < 50) {
    return 'border-status-error/30 bg-status-error/10';
  }
  if (percent < 90) {
    return 'border-status-warning/30 bg-status-warning/10';
  }
  return 'border-status-success/30 bg-status-success/10';
}
