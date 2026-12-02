'use client';

import { useId, useMemo, useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { useTranslations } from 'next-intl';
import { CalendarDays, Check, Clock } from 'lucide-react';
import { cva } from 'class-variance-authority';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import { cn } from '@/lib/utils';

/**
 * A labeled date+time (or time-of-day) field with an explicit, full-size
 * calendar/clock trigger that opens a proper picker popover — replacing the
 * bare, cramped native `<input type="datetime-local">`/`type="time"` controls
 * whose only affordance was the browser's tiny glyph.
 *
 * Two modes share one component (Rule 14 — reuse before build):
 *  - `datetime` — value is an ISO-8601 string (or null when unset). Used for a
 *    schedule's ONCE/ALWAYS start/end window.
 *  - `time` — value is an `HH:mm` string (or null). Used for the
 *    DAILY/WEEKLY/MONTHLY start/end time-of-day fields.
 *
 * The trigger shows the current value rendered in the active locale and meets
 * the 44px (2.75rem `h-11`) touch-target minimum. Inside the popover the user
 * edits a native date/time input (the platform calendar/clock, now at full
 * size and never clipped), with quick "Now"/"Clear" affordances, an inline
 * validation message when the value must be after `min`, and a timezone hint so
 * the operator knows the wall-clock the schedule runs against.
 */

export type DateTimeFieldMode = 'datetime' | 'time';

interface DateTimeFieldProps {
  /** Visible field label (already localized by the caller). */
  label: string;
  mode: DateTimeFieldMode;
  /**
   * Current value. ISO-8601 string in `datetime` mode, `HH:mm` in `time` mode;
   * `null`/`''` means unset.
   */
  value: string | null;
  onChange: (next: string | null) => void;
  /**
   * Lower bound the value must be strictly after (same shape as `value`). When
   * the current value is not after it, the field renders an inline error and is
   * marked invalid. Used to enforce end > start.
   */
  min?: string | null;
  /** Localized validation message shown when `value` is not after `min`. */
  invalidHint?: string;
  /** Stable test id; the trigger gets it verbatim. */
  testId?: string;
}

/** Trigger button: full-width, ≥44px tall, surfaces the formatted value. */
const triggerVariants = cva(
  [
    'flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm',
    'bg-bg-tertiary text-text-primary',
    'border transition-colors outline-none',
    'focus-visible:ring-2 focus-visible:ring-accent-primary-muted',
    'data-[state=open]:border-border-focus',
  ].join(' '),
  {
    variants: {
      invalid: {
        true: 'border-status-error focus-visible:ring-[color:color-mix(in_oklch,var(--danger)_20%,transparent)]',
        false: 'border-border hover:border-border-focus',
      },
    },
    defaultVariants: { invalid: false },
  },
);

/** Local wall-clock IANA zone, e.g. "Europe/Amsterdam". */
function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return '';
  }
}

/** ISO string → the `YYYY-MM-DDTHH:mm` shape a `datetime-local` input wants. */
function isoToLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return (
    d.getFullYear() +
    '-' +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    'T' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  );
}

/** `datetime-local` input value → ISO string (or null when blank/invalid). */
function localInputToIso(local: string): string | null {
  if (!local) return null;
  const d = new Date(local);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** True when `value` is set but not strictly after `min` (same mode shape). */
function isAfter(
  mode: DateTimeFieldMode,
  value: string | null,
  min: string | null | undefined,
): boolean {
  if (!value || !min) return true;
  if (mode === 'datetime') {
    const a = new Date(value).getTime();
    const b = new Date(min).getTime();
    if (Number.isNaN(a) || Number.isNaN(b)) return true;
    return a > b;
  }
  // `HH:mm` strings compare correctly lexicographically.
  return value > min;
}

/**
 * Exported so submit handlers can gate on the SAME rule the field renders
 * inline (Phase 5, ADR 192) — the popover's red border + `invalidHint` had
 * never actually blocked a save; this is what closes that gap. Returns true
 * when `value` is unset, `min` is unset, or `value` is strictly after `min`.
 */
export function isDateTimeFieldValid(
  mode: DateTimeFieldMode,
  value: string | null,
  min: string | null | undefined,
): boolean {
  return isAfter(mode, value, min);
}

/** `HH:mm` for a Date in local time. */
function localTimePart(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

/** Today's date at the current `value`'s time-of-day (or now, if unset). */
function presetToday(value: string | null): string {
  const time = value ? new Date(value) : null;
  const base = new Date();
  if (time && !Number.isNaN(time.getTime())) {
    base.setHours(time.getHours(), time.getMinutes(), 0, 0);
  }
  return base.toISOString();
}

/** Tomorrow's date at the current `value`'s time-of-day (or now, if unset). */
function presetTomorrow(value: string | null): string {
  const time = value ? new Date(value) : null;
  const base = new Date();
  base.setDate(base.getDate() + 1);
  if (time && !Number.isNaN(time.getTime())) {
    base.setHours(time.getHours(), time.getMinutes(), 0, 0);
  }
  return base.toISOString();
}

/** One hour after the current `value` (or one hour from now, if unset).
 *  `time` mode wraps at midnight. */
function presetPlusHour(
  mode: DateTimeFieldMode,
  value: string | null,
): string {
  if (mode === 'time') {
    const base = value && /^\d{2}:\d{2}$/.test(value) ? value : localTimePart(new Date());
    const parts = base.split(':').map(Number);
    const h = parts[0] ?? 0;
    const m = parts[1] ?? 0;
    const nextHour = (h + 1) % 24;
    const pad = (n: number): string => String(n).padStart(2, '0');
    return pad(nextHour) + ':' + pad(m);
  }
  const base = value && !Number.isNaN(new Date(value).getTime()) ? new Date(value) : new Date();
  base.setHours(base.getHours() + 1);
  return base.toISOString();
}

export function DateTimeField({
  label,
  mode,
  value,
  onChange,
  min,
  invalidHint,
  testId,
}: DateTimeFieldProps): JSX.Element {
  const t = useTranslations('schedules.dateTimeField');
  const { formatDateTime } = useDateFormatter();
  const [open, setOpen] = useState(false);

  const zone = useMemo(() => localTimeZone(), []);
  const invalid = !isAfter(mode, value, min);
  const errorId = useId();
  const describedBy = invalid && invalidHint ? errorId : undefined;

  // Human-readable current value for the trigger label.
  const display = useMemo(() => {
    if (!value) return t('empty');
    if (mode === 'datetime') {
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? t('empty') : formatDateTime(d);
    }
    return value.slice(0, 5);
  }, [value, mode, formatDateTime, t]);

  const Icon = mode === 'datetime' ? CalendarDays : Clock;

  const setNow = (): void => {
    if (mode === 'datetime') {
      onChange(new Date().toISOString());
    } else {
      const now = new Date();
      const pad = (n: number): string => String(n).padStart(2, '0');
      onChange(pad(now.getHours()) + ':' + pad(now.getMinutes()));
    }
  };

  const handleInput = (raw: string): void => {
    if (mode === 'datetime') {
      onChange(localInputToIso(raw));
    } else {
      onChange(raw || null);
    }
  };

  /** Applies a preset value and auto-closes — a preset chip is a complete
   *  action, not a value the operator still needs to confirm with "Done". */
  const applyPreset = (next: string): void => {
    onChange(next);
    setOpen(false);
  };

  const inputValue =
    mode === 'datetime' ? isoToLocalInput(value) : (value?.slice(0, 5) ?? '');

  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            className={triggerVariants({ invalid })}
            // NOT `aria-invalid`: the implicit `button` role does not support
            // it, so assistive tech dropped it and the invalid state was
            // conveyed by border colour alone. The hint itself lives inside
            // the popover, which is unmounted while closed — hence the
            // always-present sr-only copy referenced here.
            aria-describedby={describedBy}
            data-testid={testId}
          >
            <Icon className="h-5 w-5 shrink-0 text-text-tertiary" aria-hidden />
            <span
              className={cn(
                'min-w-0 flex-1 truncate',
                !value && 'text-text-tertiary',
              )}
            >
              {display}
            </span>
          </button>
        </PopoverPrimitive.Trigger>
        {/* Visually redundant with the hint inside the popover, but that one
            only exists while the popover is open. This is what the trigger's
            aria-describedby actually points at. */}
        {invalid && invalidHint && (
          <span id={errorId} className="sr-only">
            {invalidHint}
          </span>
        )}
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            sideOffset={4}
            align="start"
            className="z-popover w-[17rem] space-y-3 rounded-md border border-border bg-bg-elevated p-3 shadow-lg outline-none"
          >
            {/* Quick presets (Phase 5, ADR 192): a start datetime otherwise
                takes ~10 interactions (open popover, click every date/time
                segment, close). Picking a preset applies AND auto-closes —
                there's nothing left to confirm. */}
            <div className="flex flex-wrap gap-1.5">
              {mode === 'datetime' && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => applyPreset(presetToday(value))}
                    data-testid={testId ? testId + '-preset-today' : undefined}
                  >
                    {t('presetToday')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => applyPreset(presetTomorrow(value))}
                    data-testid={testId ? testId + '-preset-tomorrow' : undefined}
                  >
                    {t('presetTomorrow')}
                  </Button>
                </>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => applyPreset(presetPlusHour(mode, value))}
                data-testid={testId ? testId + '-preset-plus-hour' : undefined}
              >
                {t('presetPlusHour')}
              </Button>
            </div>

            <Input
              type={mode === 'datetime' ? 'datetime-local' : 'time'}
              value={inputValue}
              min={
                mode === 'datetime' && min ? isoToLocalInput(min) : undefined
              }
              onChange={(e) => handleInput(e.target.value)}
              error={invalid}
              autoFocus
              data-testid={testId ? testId + '-input' : undefined}
            />

            {invalid && invalidHint && (
              <p className="text-xs text-status-error" role="alert">
                {invalidHint}
              </p>
            )}

            <div className="flex items-center justify-between gap-2">
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={setNow}
                  data-testid={testId ? testId + '-now' : undefined}
                >
                  {t('now')}
                </Button>
                {value && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onChange(null)}
                    data-testid={testId ? testId + '-clear' : undefined}
                  >
                    {t('clear')}
                  </Button>
                )}
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setOpen(false)}
              >
                <Check className="h-4 w-4" aria-hidden />
                {t('done')}
              </Button>
            </div>

            {/* The hint has to match how the value is actually resolved.
                `datetime` values are converted to an absolute ISO instant from
                the device clock, so the device zone IS the reference. `time`
                values travel as a bare `HH:mm` and are resolved SERVER-side
                against the schedule's `timezone` override, falling back to the
                org zone (apps/api ScheduleResolverService.zoneForCandidate) —
                claiming "your local time zone" there is simply false. */}
            <p className="text-2xs text-text-tertiary">
              {mode === 'time'
                ? t('timezoneHintTimeOfDay')
                : zone
                  ? t('timezoneHint', { zone })
                  : t('timezoneHintGeneric')}
            </p>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );
}
