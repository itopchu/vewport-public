'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { ArrowRight, Clock } from 'lucide-react';
import { useNow, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ScheduleRecurrence, type ScheduleRule } from '@vewport/shared-types';
import { QueryError } from '@/components/shared/query-error';
import { getCurrentOrganization } from '@/lib/organizations-api';
import { recurrenceKey } from '@/lib/format-schedule';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';

interface UpcomingEvent {
  scheduleId: string;
  name: string;
  deltaMs: number;
  kind: 'starts' | 'ends';
}

const WINDOW_MS = 24 * 60 * 60 * 1000;

function collectUpcoming(schedules: ScheduleRule[], now: Date): UpcomingEvent[] {
  const out: UpcomingEvent[] = [];
  const horizon = now.getTime() + WINDOW_MS;
  const push = (s: ScheduleRule, t: number, kind: 'starts' | 'ends'): void => {
    if (t > now.getTime() && t <= horizon) {
      out.push({ scheduleId: s.id, name: s.name, deltaMs: t - now.getTime(), kind });
    }
  };
  for (const s of schedules) {
    if (s.recurrence === ScheduleRecurrence.ONCE) {
      if (s.startsAt) push(s, new Date(s.startsAt).getTime(), 'starts');
      if (s.endsAt) push(s, new Date(s.endsAt).getTime(), 'ends');
      continue;
    }

  }
  return out.sort((a, b) => a.deltaMs - b.deltaMs).slice(0, 4);
}

/** Absolute transitions within 24h plus configured recurring windows in their effective zone. */
export function Next24hStrip({ schedules }: { schedules: ScheduleRule[] }): JSX.Element | null {
  const tNext = useTranslations('schedules.next24h');
  const tStatus = useTranslations('schedules.statusBadge');
  const now = useNow({ updateInterval: 60000 });
  const orgId = useAuthStore((state) => state.activeOrgId);
  const recurring = schedules.filter((schedule) =>
    schedule.recurrence !== ScheduleRecurrence.ONCE &&
    schedule.recurrence !== ScheduleRecurrence.ALWAYS &&
    (schedule.startTimeOfDay || schedule.endTimeOfDay));
  const needsOrganizationZone = recurring.some((schedule) => !schedule.timezone);
  const organization = useQuery({
    queryKey: ['organization-schedule-timezone', orgId],
    queryFn: getCurrentOrganization,
    enabled: Boolean(orgId) && needsOrganizationZone,
  });
  const events = useMemo(() => collectUpcoming(schedules, now), [schedules, now]);

  const deltaText = (kind: 'starts' | 'ends', deltaMs: number): string => {
    const totalMin = Math.max(0, Math.round(deltaMs / 60000));
    if (totalMin < 60) {
      const key =
        kind === 'starts' ? 'eventDeltaStartsMinutes' : 'eventDeltaEndsMinutes';
      return tNext(key, { count: totalMin });
    }
    const totalHr = Math.round(totalMin / 60);
    const key = kind === 'starts' ? 'eventDeltaStartsHours' : 'eventDeltaEndsHours';
    return tNext(key, { count: totalHr });
  };

  if (needsOrganizationZone && organization.isError) {
    return <QueryError error={organization.error} onRetry={() => void organization.refetch()} />;
  }
  if (needsOrganizationZone && !organization.data) return null;
  if (events.length === 0 && recurring.length === 0) return null;
  return (
    <div data-testid="schedules-next-24h" className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-border bg-bg-secondary/50 px-3 py-2">
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary">
        <Clock className="h-3.5 w-3.5" aria-hidden />
        {tNext('heading')}
      </span>
      <div className="flex flex-1 flex-wrap items-center gap-1.5">
        {events.map((e) => (
          <Link key={e.scheduleId + '-' + e.kind + '-' + e.deltaMs} href={'/schedules/' + e.scheduleId} data-testid={'schedules-next-24h-' + e.scheduleId} className="group inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-bg-primary px-2.5 py-0.5 text-xs text-text-secondary transition-colors hover:border-accent-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] max-lg:min-h-11">
            <span className={cn('inline-block h-1.5 w-1.5 shrink-0 rounded-full', e.kind === 'starts' ? 'bg-[var(--success-500)]' : 'bg-[var(--warning-500)]')} aria-hidden />
            <span className="truncate font-medium text-text-primary">{e.name}</span>
            <span className="shrink-0 text-text-tertiary">{deltaText(e.kind, e.deltaMs)}</span>
            <ArrowRight className="h-3 w-3 shrink-0 text-text-tertiary transition-colors group-hover:text-accent-primary" aria-hidden />
          </Link>
        ))}
        {recurring.slice(0, Math.max(0, 4 - events.length)).map((schedule) => (
          <Link key={schedule.id} href={'/schedules/' + schedule.id} data-testid={'schedules-recurring-window-' + schedule.id} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-bg-primary px-2.5 py-0.5 text-xs text-text-secondary transition-colors hover:border-accent-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] max-lg:min-h-11">
            <span className="truncate font-medium text-text-primary">{schedule.name}</span>
            <span className="shrink-0 text-text-tertiary">{tNext('recurringWindow', {
              recurrence: tStatus(recurrenceKey(schedule.recurrence)),
              window: `${schedule.startTimeOfDay?.slice(0, 5) ?? '00:00'}–${schedule.endTimeOfDay?.slice(0, 5) ?? '24:00'}`,
              zone: schedule.timezone || organization.data?.timezone || 'UTC',
            })}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
