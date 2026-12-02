'use client';

import Link from 'next/link';
import { Download, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  ScheduleTargetType,
  type ScheduleRule,
} from '@vewport/shared-types';
import { Badge } from '@/components/shared/badge';
import { cn } from '@/lib/utils';
import {
  contentTypeKey,
  recurrenceKey,
  useWindowSummary,
} from '@/lib/format-schedule';

interface ScheduleRowProps {
  schedule: ScheduleRule;
  onDelete: (id: string) => void;
  onExport: (schedule: ScheduleRule) => void;
}

/**
 * Dense Details-mode row for the Schedules list (Windows-Explorer-style
 * alternative to the Icons grid). Columns collapse to a stacked meta
 * line below `sm` so it stays readable on a phone. Mirrors DesignRow.
 */
export function ScheduleRow({
  schedule,
  onDelete,
  onExport,
}: ScheduleRowProps): JSX.Element {
  const tStatus = useTranslations('schedules.statusBadge');
  const tTarget = useTranslations('schedules.target');
  const tContent = useTranslations('schedules.contentType');
  const tActions = useTranslations('schedules.actions');
  const tRow = useTranslations('schedules.row');
  const tCard = useTranslations('schedules.card');
  const windowSummary = useWindowSummary();

  const targetLabel =
    schedule.targetType === ScheduleTargetType.SCREEN
      ? tTarget('screen')
      : tTarget('screenGroup');
  const contentLabel = tContent(contentTypeKey(schedule.contentType));
  const recurrenceLabel = tStatus(recurrenceKey(schedule.recurrence));
  const priorityBadge = tCard('priorityBadge', { value: schedule.priority });
  const windowText = windowSummary(schedule);

  return (
    <div
      data-testid={'schedule-row-' + schedule.id}
      data-schedule-id={schedule.id}
      className="group relative flex items-center gap-3 border-b border-border px-4 py-2 transition-colors last:border-b-0 hover:bg-bg-tertiary/40"
    >
      {/* Stretched link — the whole row opens the schedule editor.
          The action buttons re-assert with relative z-10. */}
      <Link
        href={'/schedules/' + schedule.id}
        className="absolute inset-0 z-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
        aria-label={tRow('openAriaLabel', { name: schedule.name })}
        data-testid={'schedule-row-link-' + schedule.id}
      />

      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-text-primary">
            {schedule.name}
          </div>
          {/* Mobile-only meta — desktop columns are hidden below sm. */}
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-text-tertiary sm:hidden">
            <span>{targetLabel}</span>
            <span aria-hidden>·</span>
            <span>{contentLabel}</span>
            <span aria-hidden>·</span>
            <span>{recurrenceLabel}</span>
            <span aria-hidden>·</span>
            <span>{windowText}</span>
            <span aria-hidden>·</span>
            <span className="font-mono">{priorityBadge}</span>
          </div>
        </div>
      </div>

      <span className="hidden w-28 text-right text-xs text-text-tertiary sm:block">
        {targetLabel}
      </span>
      <span className="hidden w-20 text-right text-xs text-text-tertiary md:block">
        {contentLabel}
      </span>
      <span className="hidden w-24 text-right sm:block">
        <Badge tone="neutral">{recurrenceLabel}</Badge>
      </span>
      <span className="hidden w-40 truncate text-right text-xs text-text-tertiary lg:block">
        {windowText}
      </span>
      <span className="hidden w-12 text-right font-mono text-xs text-text-tertiary sm:block">
        {priorityBadge}
      </span>

      <div
        className={cn(
          // gap-1 (4px) is under the 8px adjacent-target minimum; on touch the
          // actions are always visible, so widen the gap there (MOBILE.md §3).
          'relative z-10 inline-flex shrink-0 items-center gap-1 max-lg:gap-2 transition-opacity',
          'opacity-100 lg:opacity-0 lg:focus-within:opacity-100 lg:group-hover:opacity-100',
        )}
      >
        <button
          type="button"
          onClick={() => onExport(schedule)}
          className="rounded p-1 max-lg:inline-flex max-lg:h-11 max-lg:w-11 max-lg:items-center max-lg:justify-center text-text-tertiary hover:bg-bg-tertiary hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
          title={tActions('exportIcs')}
          data-testid={'schedule-export-' + schedule.id}
        >
          <Download className="h-3.5 w-3.5" aria-hidden />
          <span className="sr-only">
            {tActions('exportIcsSr', { name: schedule.name })}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onDelete(schedule.id)}
          className="rounded p-1 max-lg:inline-flex max-lg:h-11 max-lg:w-11 max-lg:items-center max-lg:justify-center text-text-tertiary hover:bg-bg-tertiary hover:text-status-error focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
          title={tActions('delete')}
          data-testid={'schedule-delete-' + schedule.id}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
          <span className="sr-only">
            {tActions('deleteSr', { name: schedule.name })}
          </span>
        </button>
      </div>
    </div>
  );
}
