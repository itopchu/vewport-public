'use client';

import Link from 'next/link';
import { Download, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  ScheduleTargetType,
  type ScheduleRule,
} from '@vewport/shared-types';
import { Badge } from '@/components/shared/badge';
import { Card } from '@/components/shared/card';
import {
  contentTypeKey,
  recurrenceKey,
  useWindowSummary,
} from '@/lib/format-schedule';

interface ScheduleCardProps {
  schedule: ScheduleRule;
  onDelete: (id: string) => void;
  onExport: (schedule: ScheduleRule) => void;
}

/**
 * Icons-mode card for a schedule rule. Used both for the sub-sm card
 * stack and for the desktop Icons view-mode grid. Mirrors the
 * Designs / Playlists card conventions (Card + covering title Link +
 * floating action buttons; buttons can't nest inside the title Link).
 */
export function ScheduleCard({
  schedule,
  onDelete,
  onExport,
}: ScheduleCardProps): JSX.Element {
  const tStatus = useTranslations('schedules.statusBadge');
  const tTarget = useTranslations('schedules.target');
  const tContent = useTranslations('schedules.contentType');
  const tActions = useTranslations('schedules.actions');
  const tCard = useTranslations('schedules.card');
  const windowSummary = useWindowSummary();

  const targetLabel =
    schedule.targetType === ScheduleTargetType.SCREEN
      ? tTarget('screen')
      : tTarget('screenGroup');
  const contentLabel = tContent(contentTypeKey(schedule.contentType));

  return (
    <Card
      interactive
      data-testid={'schedule-row-' + schedule.id}
      data-schedule-id={schedule.id}
      className="group relative flex flex-col p-4"
    >
      <Link
        href={'/schedules/' + schedule.id}
        className="block pr-16 focus-visible:outline-none"
        data-testid={'schedule-card-link-' + schedule.id}
      >
        <div className="flex items-start gap-2">
          <p className="line-clamp-2 min-w-0 flex-1 break-words text-sm font-semibold text-text-primary">
            {schedule.name}
          </p>
          <span className="shrink-0 rounded-full bg-bg-tertiary px-2 py-0.5 font-mono text-3xs text-text-secondary">
            {tCard('priorityBadge', { value: schedule.priority })}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Badge tone="neutral" size="xs">
            {tStatus(recurrenceKey(schedule.recurrence))}
          </Badge>
          <span className="rounded-full bg-bg-tertiary px-2 py-0.5 text-3xs font-medium text-text-secondary">
            {targetLabel}
          </span>
          <span className="rounded-full bg-bg-tertiary px-2 py-0.5 text-3xs font-medium text-text-secondary">
            {contentLabel}
          </span>
        </div>
        <p className="mt-2 truncate text-xs text-text-tertiary">
          {windowSummary(schedule)}
        </p>
      </Link>
      <div className="absolute right-3 top-3 inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => onExport(schedule)}
          className="rounded p-1.5 text-text-tertiary hover:bg-bg-tertiary hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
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
          className="rounded p-1.5 text-text-tertiary hover:bg-bg-tertiary hover:text-status-error focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
          title={tActions('delete')}
          data-testid={'schedule-delete-' + schedule.id}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
          <span className="sr-only">
            {tActions('deleteSr', { name: schedule.name })}
          </span>
        </button>
      </div>
    </Card>
  );
}
