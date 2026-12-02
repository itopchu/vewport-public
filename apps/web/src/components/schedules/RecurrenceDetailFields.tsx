'use client';

import { useTranslations } from 'next-intl';
import { ScheduleRecurrence } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { CheckboxField } from '@/components/shared/checkbox';

/**
 * Shared recurrence-detail controls for the schedule forms.
 *
 * The API requires the recurrence-specific fields the top-level cadence
 * dropdown alone can't collect (WEEKLY → at least one `daysOfWeek`; MONTHLY →
 * `monthlyDayOfMonth` OR `monthlyLastDayOfMonth`). Both the create dialog and
 * the editor drive the exact same controls, so they live here rather than
 * being forked per surface (Rule 14 — reuse before build).
 *
 * The component is uncontrolled-agnostic: it renders nothing for cadences that
 * carry no extra detail (ALWAYS / DAILY / ONCE) and emits the next value up via
 * the callbacks. `idPrefix` keeps `data-testid`s unique between the two hosts
 * (`schedule` on the editor — preserving the existing e2e ids — and
 * `schedule-create` in the dialog).
 */

/** ISO weekday index (1=Mon..7=Sun) → key suffix under `schedules.recurrenceFields.days`. */
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export interface RecurrenceDetailFieldsProps {
  recurrence: ScheduleRecurrence;
  daysOfWeek: number[];
  monthlyDayOfMonth: number | null;
  monthlyLastDayOfMonth: boolean;
  onDaysOfWeekChange: (next: number[]) => void;
  onMonthlyDayOfMonthChange: (next: number | null) => void;
  onMonthlyLastDayOfMonthChange: (next: boolean) => void;
  /** Prefix for the emitted `data-testid`s, e.g. `schedule` or `schedule-create`. */
  idPrefix: string;
}

export function RecurrenceDetailFields({
  recurrence,
  daysOfWeek,
  monthlyDayOfMonth,
  monthlyLastDayOfMonth,
  onDaysOfWeekChange,
  onMonthlyDayOfMonthChange,
  onMonthlyLastDayOfMonthChange,
  idPrefix,
}: RecurrenceDetailFieldsProps): JSX.Element | null {
  const t = useTranslations('schedules.recurrenceFields');

  const toggleDay = (iso: number): void => {
    const next = daysOfWeek.includes(iso)
      ? daysOfWeek.filter((x) => x !== iso)
      : [...daysOfWeek, iso].sort((a, b) => a - b);
    onDaysOfWeekChange(next);
  };

  if (recurrence === ScheduleRecurrence.WEEKLY) {
    return (
      <div>
        <p className="mb-1 text-xs text-text-secondary">{t('daysOfWeekLabel')}</p>
        <div
          className="flex flex-wrap gap-1"
          data-testid={idPrefix + '-days-of-week'}
        >
          {DAY_KEYS.map((dayKey, idx) => {
            const iso = idx + 1;
            const selected = daysOfWeek.includes(iso);
            return (
              <button
                key={iso}
                type="button"
                onClick={() => toggleDay(iso)}
                aria-pressed={selected}
                data-testid={idPrefix + '-dow-' + iso}
                className={
                  'flex h-9 min-w-[2.5rem] items-center justify-center rounded border px-2 text-xs ' +
                  (selected
                    ? 'border-accent-primary bg-accent-primary/20 text-text-primary'
                    : 'border-border bg-bg-primary text-text-tertiary hover:border-accent-primary')
                }
              >
                {t('days.' + dayKey)}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (recurrence === ScheduleRecurrence.MONTHLY) {
    return (
      <div className="space-y-2">
        <label className="block text-xs text-text-secondary">
          {t('dayOfMonthLabel')}
          <Input
            type="number"
            min={1}
            max={31}
            value={monthlyLastDayOfMonth ? '' : monthlyDayOfMonth ?? ''}
            disabled={monthlyLastDayOfMonth}
            onChange={(e) =>
              onMonthlyDayOfMonthChange(
                e.target.value === ''
                  ? null
                  : Math.max(1, Math.min(31, Number(e.target.value))),
              )
            }
            className="mt-1 max-w-[6.25rem]"
            data-testid={idPrefix + '-monthly-dom'}
          />
        </label>
        <CheckboxField
          labelClassName="gap-2 text-xs text-text-secondary"
          checked={monthlyLastDayOfMonth}
          onChange={(e) => onMonthlyLastDayOfMonthChange(e.target.checked)}
          data-testid={idPrefix + '-monthly-last-day'}
        >
          {t('lastDayOfMonthLabel')}
        </CheckboxField>
        <p className="text-2xs text-text-tertiary">{t('dayOfMonthHint')}</p>
      </div>
    );
  }

  return null;
}
