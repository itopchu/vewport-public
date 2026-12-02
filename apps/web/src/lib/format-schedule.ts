'use client';

import { useLocale, useTranslations } from 'next-intl';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  type ScheduleRule,
} from '@vewport/shared-types';

/**
 * Locale + i18n-aware window summary for a schedule rule. The string
 * describes the day-part/date-range that bounds the rule and is shown
 * in both Icons (ScheduleCard) and Details (ScheduleRow) views. Falls
 * back to "All day" when no time-of-day window is set, "Always on"
 * for ALWAYS recurrence with no window, and tacks the localized date
 * onto ONCE schedules.
 *
 * Returned as a hook so we can read the active locale and the
 * `schedules.window` namespace without duplicating the wiring in
 * every consumer.
 */
export function useWindowSummary(): (schedule: ScheduleRule) => string {
  const t = useTranslations('schedules.window');
  const locale = useLocale();

  return (schedule) => {
    // Match the prior pre-i18n behavior exactly: ALWAYS short-circuits
    // to "Always on" regardless of any stored start/end time-of-day.
    if (schedule.recurrence === ScheduleRecurrence.ALWAYS) {
      return t('alwaysOn');
    }
    const parts: string[] = [];
    if (schedule.startTimeOfDay && schedule.endTimeOfDay) {
      parts.push(schedule.startTimeOfDay + '–' + schedule.endTimeOfDay);
    } else {
      parts.push(t('allDay'));
    }
    if (schedule.recurrence === ScheduleRecurrence.ONCE && schedule.startsAt) {
      const dateStr = new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
      }).format(new Date(schedule.startsAt));
      parts.push(dateStr);
    }
    return parts.join(' · ');
  };
}

/** Status-badge key for a recurrence enum, keyed against `schedules.statusBadge`. */
export type RecurrenceLabelKey =
  | 'recurrenceAlways'
  | 'recurrenceDaily'
  | 'recurrenceWeekly'
  | 'recurrenceMonthly'
  | 'recurrenceOnce';

export function recurrenceKey(r: ScheduleRecurrence): RecurrenceLabelKey {
  switch (r) {
    case ScheduleRecurrence.ALWAYS:
      return 'recurrenceAlways';
    case ScheduleRecurrence.DAILY:
      return 'recurrenceDaily';
    case ScheduleRecurrence.WEEKLY:
      return 'recurrenceWeekly';
    case ScheduleRecurrence.MONTHLY:
      return 'recurrenceMonthly';
    case ScheduleRecurrence.ONCE:
      return 'recurrenceOnce';
  }
}

/** i18n key (under `schedules.contentType`) for a schedule's content type.
 *  Phase 7 dropped the DESIGN content type — schedules now target a
 *  PLAYLIST or a LIVESTREAM, or use SLEEP (a content-less window that
 *  blanks the screen). A legacy/unknown value (e.g. a pre-migration row)
 *  maps to a neutral `unknown` label so rendering never crashes. */
export type ContentTypeLabelKey =
  | 'playlist'
  | 'livestream'
  | 'sleep'
  | 'unknown';

export function contentTypeKey(t: ScheduleContentType): ContentTypeLabelKey {
  switch (t) {
    case ScheduleContentType.PLAYLIST:
      return 'playlist';
    case ScheduleContentType.LIVESTREAM:
      return 'livestream';
    case ScheduleContentType.SLEEP:
      return 'sleep';
    default:
      return 'unknown';
  }
}
