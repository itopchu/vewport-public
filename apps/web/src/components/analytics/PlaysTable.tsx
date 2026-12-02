'use client';

import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { PlayEvent } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import { playEndedReasonKey } from '@/lib/format-analytics';
import {
  DataCard,
  DataCardStack,
  DataTableScroller,
} from '@/components/shared/DataCardStack';

interface PlaysTableProps {
  events: PlayEvent[];
  className?: string;
  /** Hide the Screen column (when table is scoped to a single screen). */
  hideScreenColumn?: boolean;
}

/**
 * Compact table of play events. Intentionally text-only — no charting,
 * no truncation magic beyond CSS ellipsis. Suitable for recent-plays
 * and per-screen drilldowns.
 */
export function PlaysTable({
  events,
  className,
  hideScreenColumn = false,
}: PlaysTableProps): JSX.Element {
  const t = useTranslations('analytics');
  const tStatus = useTranslations('analytics.statusBadge');
  const tCommon = useTranslations('common');
  const locale = useLocale();

  const instantFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: 'short',
        timeStyle: 'medium',
      }),
    [locale],
  );

  const formatInstant = (iso: string): string => {
    try {
      return instantFormatter.format(new Date(iso));
    } catch {
      return iso;
    }
  };

  const formatDuration = (seconds: number): string => {
    if (seconds < 60) {
      return t('duration.secondsOnly', { seconds });
    }
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return t('duration.minutesSeconds', { minutes: m, seconds: s });
  };

  if (events.length === 0) {
    return (
      <div
        className={cn(
          'rounded-lg border border-border bg-bg-secondary p-6 text-center text-sm text-text-secondary',
          className,
        )}
      >
        {t('playsTable.empty')}
      </div>
    );
  }

  return (
    <>
      {/* Touch: card stack — five mono-formatted columns cannot share 390px,
          so the play log was read by panning sideways (MOBILE.md §4). */}
      <DataCardStack data-testid="plays-cards" className={className}>
        {events.map((event) => (
          <DataCard
            key={event.id}
            title={formatInstant(event.startedAt)}
            badge={
              <EndedBadge
                reason={event.endedReason}
                label={tStatus(playEndedReasonKey(event.endedReason))}
              />
            }
            fields={[
              ...(hideScreenColumn
                ? []
                : [
                    {
                      label: t('tableHeaders.screen'),
                      value: event.screenName ?? t('playsTable.deletedScreen'),
                    },
                  ]),
              {
                label: t('tableHeaders.design'),
                value: event.designId
                  ? (event.designName ?? t('playsTable.deletedDesign'))
                  : tCommon('dashPlaceholder'),
              },
              {
                label: t('tableHeaders.duration'),
                value: formatDuration(event.durationSeconds),
              },
            ]}
          />
        ))}
      </DataCardStack>
      <DataTableScroller
      className={cn(
        'rounded-lg border border-border bg-bg-secondary',
        className,
      )}
    >
      <table className="w-full text-left text-sm">
        <thead className="bg-bg-tertiary/40 text-text-secondary">
          <tr>
            <th className="px-4 py-2 font-medium">{t('tableHeaders.started')}</th>
            {!hideScreenColumn ? (
              <th className="px-4 py-2 font-medium">{t('tableHeaders.screen')}</th>
            ) : null}
            <th className="px-4 py-2 font-medium">{t('tableHeaders.design')}</th>
            <th className="px-4 py-2 font-medium">{t('tableHeaders.duration')}</th>
            <th className="px-4 py-2 font-medium">{t('tableHeaders.ended')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {events.map((event) => (
            <tr key={event.id} className="hover:bg-bg-tertiary/30">
              <td className="px-4 py-2 font-mono text-xs text-text-primary">
                {formatInstant(event.startedAt)}
              </td>
              {!hideScreenColumn ? (
                <td className="px-4 py-2 text-xs text-text-secondary">
                  {event.screenName ?? t('playsTable.deletedScreen')}
                </td>
              ) : null}
              <td className="px-4 py-2 text-xs text-text-secondary">
                {event.designId
                  ? (event.designName ?? t('playsTable.deletedDesign'))
                  : tCommon('dashPlaceholder')}
              </td>
              <td className="px-4 py-2 text-text-primary">
                {formatDuration(event.durationSeconds)}
              </td>
              <td className="px-4 py-2">
                <EndedBadge
                  reason={event.endedReason}
                  label={tStatus(playEndedReasonKey(event.endedReason))}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </DataTableScroller>
    </>
  );
}

interface EndedBadgeProps {
  reason: PlayEvent['endedReason'];
  label: string;
}

function EndedBadge({ reason, label }: EndedBadgeProps): JSX.Element {
  const tone = (() => {
    switch (reason) {
      case 'completed':
        return 'bg-status-success/10 text-status-success';
      case 'skipped':
        return 'bg-[color:var(--info-500)]/10 text-[color:var(--info-500)]';
      case 'replaced':
        return 'bg-accent-primary-muted text-accent-primary';
      case 'error':
        return 'bg-status-error/10 text-status-error';
      case 'screen_offline':
        return 'bg-status-warning/10 text-status-warning';
      default:
        return 'bg-border text-text-secondary';
    }
  })();
  return (
    <span
      className={cn(
        'inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium',
        tone,
      )}
    >
      {label}
    </span>
  );
}
