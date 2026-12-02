'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { addDays, format, startOfWeek } from 'date-fns';
import { useLocale, useTranslations } from 'next-intl';
import { ScheduleContentType } from '@vewport/shared-types';
import { Select } from '@/components/shared/select';
import { QueryError } from '@/components/shared/query-error';
import {
  useScheduleOccupancy,
  useScheduleScreenOptions,
} from '@/hooks/useSchedules';
import type {
  ScheduleOccupancyDay,
  ScheduleOccupancySegment,
} from '@/lib/schedules-api';

/** px per hour of the day grid (24h × this = column height). */
const HOUR_HEIGHT = 24;
const MINUTES_PER_DAY = 1440;

/** A gap interval (no active schedule) within a single day, in minutes. */
interface Gap {
  startMinute: number;
  endMinute: number;
}

/** Content-type → semantic tone-pair class names for a resolved segment. */
function toneClassesFor(contentType: ScheduleContentType): string {
  switch (contentType) {
    case ScheduleContentType.LIVESTREAM:
      return 'border-[color:var(--tone-info-fg)] bg-[var(--tone-info-bg)] text-[color:var(--tone-info-fg)]';
    case ScheduleContentType.SLEEP:
      return 'border-[color:var(--tone-neutral-fg)] bg-[var(--tone-neutral-bg)] text-[color:var(--tone-neutral-fg)]';
    case ScheduleContentType.PLAYLIST:
    default:
      return 'border-[color:var(--tone-brand-fg)] bg-[var(--tone-brand-bg)] text-[color:var(--tone-brand-fg)]';
  }
}

/** i18n key suffix (under `schedules.contentType`) for a content type. */
function contentTypeKey(c: ScheduleContentType): string {
  switch (c) {
    case ScheduleContentType.LIVESTREAM:
      return 'livestream';
    case ScheduleContentType.SLEEP:
      return 'sleep';
    case ScheduleContentType.PLAYLIST:
      return 'playlist';
    default:
      return 'unknown';
  }
}

/** Complement of the (sorted, non-overlapping) segments within [0, 1440). */
function gapsFor(segments: ScheduleOccupancySegment[]): Gap[] {
  const sorted = [...segments].sort((a, b) => a.startMinute - b.startMinute);
  const gaps: Gap[] = [];
  let cursor = 0;
  for (const seg of sorted) {
    if (seg.startMinute > cursor) {
      gaps.push({ startMinute: cursor, endMinute: seg.startMinute });
    }
    cursor = Math.max(cursor, seg.endMinute);
  }
  if (cursor < MINUTES_PER_DAY) {
    gaps.push({ startMinute: cursor, endMinute: MINUTES_PER_DAY });
  }
  return gaps;
}

/** Wall-clock "now" in the resolution timezone → { date, minuteOfDay }. */
function nowInZone(tz: string): { date: string; minute: number } {
  const now = new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (type: string): string =>
      parts.find((p) => p.type === type)?.value ?? '';
    let hour = Number(get('hour'));
    if (hour === 24) hour = 0;
    return {
      date: get('year') + '-' + get('month') + '-' + get('day'),
      minute: hour * 60 + Number(get('minute')),
    };
  } catch {
    // Invalid / unknown zone — fall back to the device clock.
    return {
      date: format(now, 'yyyy-MM-dd'),
      minute: now.getHours() * 60 + now.getMinutes(),
    };
  }
}

export function ScheduleCalendar(): JSX.Element {
  const router = useRouter();
  const t = useTranslations('schedules.calendar');
  const tContent = useTranslations('schedules.contentType');
  const locale = useLocale();

  const { data: screens = [] } = useScheduleScreenOptions();
  const [screenId, setScreenId] = useState('');
  const effectiveScreenId = screenId || screens[0]?.id || '';

  const [weekOffset, setWeekOffset] = useState(0);
  const weekStart = useMemo(() => {
    const monday = startOfWeek(new Date(), { weekStartsOn: 1 });
    return addDays(monday, weekOffset * 7);
  }, [weekOffset]);
  const weekStartIso = useMemo(() => format(weekStart, 'yyyy-MM-dd'), [weekStart]);

  const {
    data: occupancy,
    isLoading,
    isError,
    error: occupancyError,
    refetch: refetchOccupancy,
  } = useScheduleOccupancy(effectiveScreenId, weekStartIso);

  // Positional 7-day mapping: the server echoes the 7 calendar days starting at
  // `weekStart`. Fall back to a synthesized empty day so gaps still render while
  // a screen has no resolved coverage.
  const days = useMemo<ScheduleOccupancyDay[]>(() => {
    return Array.from({ length: 7 }).map((_, i) => {
      const iso = format(addDays(weekStart, i), 'yyyy-MM-dd');
      const match =
        occupancy?.days.find((d) => d.date === iso) ?? occupancy?.days[i];
      return match ?? { date: iso, segments: [] };
    });
  }, [occupancy, weekStart]);

  const dayHeaderFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
      }),
    [locale],
  );
  const parseDay = (iso: string): Date => {
    const [y, m, d] = iso.split('-').map((x) => Number(x));
    return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  };

  const weekOfFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }),
    [locale],
  );

  const hourFmt = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: 'numeric' }),
    [locale],
  );
  const hourLabels = useMemo(
    () =>
      Array.from({ length: 24 }).map((_, h) => {
        const d = new Date();
        d.setHours(h, 0, 0, 0);
        return hourFmt.format(d);
      }),
    [hourFmt],
  );

  const zone = occupancy?.timezone ?? '';
  const now = zone ? nowInZone(zone) : null;

  return (
    <div
      data-testid="schedule-calendar"
      className="rounded-xl border border-border bg-bg-secondary p-4"
    >
      {/* ── Controls: screen selector + week nav ─────────────────── */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-xs text-text-secondary">
          {t('screenLabel')}
          {screens.length === 0 ? (
            <span
              className="text-text-tertiary"
              data-testid="schedule-calendar-no-screens"
            >
              {t('noScreens')}
            </span>
          ) : (
            <Select
              value={effectiveScreenId}
              onChange={(e) => setScreenId(e.target.value)}
              aria-label={t('screenSelectAria')}
              data-testid="schedule-calendar-screen"
              className="min-w-[12rem]"
            >
              {screens.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
        </label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setWeekOffset((w) => w - 1)}
            className="rounded border border-border bg-bg-primary px-2 py-1 text-xs hover:border-accent-primary"
            data-testid="schedule-calendar-prev"
            aria-label={t('prevWeekAria')}
          >
            ‹
          </button>
          <button
            type="button"
            onClick={() => setWeekOffset(0)}
            className="rounded border border-border bg-bg-primary px-2 py-1 text-xs hover:border-accent-primary"
          >
            {t('today')}
          </button>
          <button
            type="button"
            onClick={() => setWeekOffset((w) => w + 1)}
            className="rounded border border-border bg-bg-primary px-2 py-1 text-xs hover:border-accent-primary"
            data-testid="schedule-calendar-next"
            aria-label={t('nextWeekAria')}
          >
            ›
          </button>
          <span className="ml-1 text-xs text-text-tertiary">
            {t('weekOf', { date: weekOfFmt.format(weekStart) })}
          </span>
        </div>
      </div>

      {/* Resolution note — the grid shows what actually plays, resolved by the
          same priority logic players use, in the screen's timezone. */}
      {zone && (
        <p
          className="mb-3 text-3xs text-text-tertiary"
          data-testid="schedule-calendar-note"
        >
          {t('resolvedNote', { zone })}
        </p>
      )}

      {isError ? (
        <div className="p-6" data-testid="schedule-calendar-error">
          <QueryError
            message={t('error')}
            error={occupancyError}
            onRetry={() => void refetchOccupancy()}
          />
        </div>
      ) : isLoading ? (
        <p
          className="p-6 text-center text-sm text-text-tertiary"
          data-testid="schedule-calendar-loading"
        >
          {t('loading')}
        </p>
      ) : (
        <div
          className="grid"
          style={{ gridTemplateColumns: '2.5rem repeat(7, 1fr)' }}
        >
          <div />
          {days.map((d) => (
            <div
              key={d.date}
              className="border-b border-border px-1 pb-1 text-center text-xs font-medium text-text-secondary"
            >
              {dayHeaderFmt.format(parseDay(d.date))}
            </div>
          ))}

          {/* Hour axis */}
          <div className="text-right text-3xs text-text-tertiary">
            {hourLabels.map((label, h) => (
              <div
                key={h}
                style={{ height: HOUR_HEIGHT + 'px' }}
                className="relative"
              >
                <span className="absolute right-1 -top-1.5">{label}</span>
              </div>
            ))}
          </div>

          {/* Day columns */}
          {days.map((day) => {
            const gaps = gapsFor(day.segments);
            const showNow = now !== null && now.date === day.date;
            return (
              <div
                key={day.date}
                className="relative border-l border-border"
                style={{ height: 24 * HOUR_HEIGHT + 'px' }}
              >
                {Array.from({ length: 24 }).map((_, h) => (
                  <div
                    key={h}
                    className="border-t border-border/40"
                    style={{ height: HOUR_HEIGHT + 'px' }}
                  />
                ))}

                {/* Gaps: explicit "nothing scheduled" regions so a coverage
                    hole is visible instead of a silent black screen. */}
                {gaps.map((gap, gi) => {
                  const top = (gap.startMinute / 60) * HOUR_HEIGHT;
                  const height = ((gap.endMinute - gap.startMinute) / 60) * HOUR_HEIGHT;
                  return (
                    <div
                      key={'gap-' + gi}
                      className="pointer-events-none absolute left-1 right-1 flex items-center justify-center overflow-hidden rounded border border-dashed border-border text-3xs text-text-tertiary"
                      style={{ top: top + 'px', height: height + 'px' }}
                      title={t('gapTooltip')}
                      data-testid="schedule-calendar-gap"
                    >
                      {height >= 28 ? t('nothingScheduled') : ''}
                    </div>
                  );
                })}

                {/* Resolved winner segments. */}
                {day.segments.map((seg, si) => {
                  const top = (seg.startMinute / 60) * HOUR_HEIGHT;
                  const height = Math.max(
                    2,
                    ((seg.endMinute - seg.startMinute) / 60) * HOUR_HEIGHT,
                  );
                  return (
                    <button
                      key={si + '-' + seg.scheduleId}
                      type="button"
                      onClick={() => router.push('/schedules/' + seg.scheduleId)}
                      data-testid={'schedule-block-' + seg.scheduleId}
                      className={
                        'absolute left-1 right-1 overflow-hidden rounded border px-1 py-0.5 text-left text-3xs hover:ring-2 hover:ring-[color:var(--accent-ring)] ' +
                        toneClassesFor(seg.contentType)
                      }
                      style={{ top: top + 'px', height: height + 'px' }}
                      title={t('eventTooltip', {
                        name: seg.scheduleName,
                        priority: seg.priority,
                      })}
                    >
                      <span className="block truncate font-medium">
                        {seg.scheduleName}
                      </span>
                      {height >= 28 && (
                        <span className="block truncate opacity-80">
                          {tContent(contentTypeKey(seg.contentType))}
                        </span>
                      )}
                    </button>
                  );
                })}

                {showNow && now && (
                  <div
                    className="pointer-events-none absolute left-0 right-0 border-t border-status-error"
                    style={{ top: (now.minute / 60) * HOUR_HEIGHT + 'px' }}
                    data-testid="schedule-calendar-now"
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
