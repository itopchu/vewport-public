'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { Input } from '@/components/shared/input';
import {
  DURATION_UNITS,
  MAX_DURATION_SECONDS,
  MIN_DURATION_SECONDS,
  clampDurationSeconds,
  fromSeconds,
  pickNaturalUnit,
  toSeconds,
  type DurationUnit,
} from './duration-units';

interface DurationInputProps {
  /**
   * Current value in SECONDS. `null` means "no override / use playlist
   * default" — the input clears, the unit defaults to seconds, and the
   * placeholder shows the fallback that will be used at playback.
   */
  valueSeconds: number | null;
  /** Optional fallback to render as placeholder when {@link valueSeconds} is null. */
  placeholderSeconds?: number;
  /**
   * Called with the next value in SECONDS, or `null` when the user
   * clears the input (meaning "reset to default"). Already clamped to
   * the supported {@link MIN_DURATION_SECONDS}..{@link MAX_DURATION_SECONDS} range.
   */
  onCommit: (nextSeconds: number | null) => void;
  /**
   * When true, only the seconds unit is offered. Used for the transition-
   * duration field where minutes/hours are nonsensical (transitions are
   * always sub-second to a few seconds).
   */
  secondsOnly?: boolean;
  /** Test hook prefix; suffixes "-value" and "-unit". */
  testId?: string;
  /** Accessibility label, applied to the number input. */
  ariaLabel?: string;
  className?: string;
  /** Compact (h-7) sizing for inline timeline rows. Default is h-9. */
  compact?: boolean;
  disabled?: boolean;
}

/**
 * Number + unit composite input. Storage is always seconds — units are
 * a UI convenience so an operator can type "30 min" instead of "1800 s".
 *
 * Editing model:
 * - Local `displayValue` state holds the raw text while typing so the
 *   user can intermediate states (empty, "1.", a partial digit) without
 *   the parent committing a half-baked number on every keystroke.
 * - Commit happens on blur or Enter, after clamping into range. Switching
 *   the unit commits immediately so the seconds value stays accurate.
 * - Clearing the field commits `null` — the "use default" sentinel.
 */
export function DurationInput({
  valueSeconds,
  placeholderSeconds,
  onCommit,
  secondsOnly = false,
  testId,
  ariaLabel,
  className,
  compact = false,
  disabled,
}: DurationInputProps): JSX.Element {
  // Unit follows the stored value's natural representation when the
  // component mounts; the user can change it freely afterwards. Sub-
  // second precision is dropped on input — see duration-units.ts.
  const initialUnit: DurationUnit = useMemo(() => {
    if (secondsOnly) return 's';
    if (valueSeconds === null || valueSeconds <= 0) return 's';
    return pickNaturalUnit(valueSeconds);
  }, [valueSeconds, secondsOnly]);

  const [unit, setUnit] = useState<DurationUnit>(initialUnit);
  const [displayValue, setDisplayValue] = useState<string>(() =>
    formatForUnit(valueSeconds, initialUnit),
  );
  const lastCommittedSecondsRef = useRef<number | null>(valueSeconds);

  // External value changes (e.g. parent reload) win over local editing
  // state. We re-derive both unit and display so the field never shows
  // stale text after a server round-trip.
  useEffect(() => {
    lastCommittedSecondsRef.current = valueSeconds;
    if (secondsOnly) {
      setUnit('s');
      setDisplayValue(formatForUnit(valueSeconds, 's'));
      return;
    }
    const naturalUnit = valueSeconds === null || valueSeconds <= 0
      ? 's'
      : pickNaturalUnit(valueSeconds);
    setUnit(naturalUnit);
    setDisplayValue(formatForUnit(valueSeconds, naturalUnit));
  }, [valueSeconds, secondsOnly]);

  const commit = (raw: string, withUnit: DurationUnit): void => {
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (lastCommittedSecondsRef.current !== null) {
        lastCommittedSecondsRef.current = null;
        onCommit(null);
      }
      return;
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      // Reject NaN entries by re-rendering the previous value.
      setDisplayValue(formatForUnit(lastCommittedSecondsRef.current, withUnit));
      return;
    }
    const clamped = clampDurationSeconds(toSeconds(num, withUnit));
    setDisplayValue(formatForUnit(clamped, withUnit));
    if (clamped !== lastCommittedSecondsRef.current) {
      lastCommittedSecondsRef.current = clamped;
      onCommit(clamped);
    }
  };

  const handleUnitChange = (nextUnit: DurationUnit): void => {
    // Switching units re-projects the current display value into the
    // new unit so the user sees the same wall-clock duration. We commit
    // straight away because the implied seconds may shift after rounding.
    const trimmed = displayValue.trim();
    if (trimmed === '') {
      setUnit(nextUnit);
      return;
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      setUnit(nextUnit);
      return;
    }
    const seconds = clampDurationSeconds(toSeconds(num, unit));
    setUnit(nextUnit);
    setDisplayValue(formatForUnit(seconds, nextUnit));
    if (seconds !== lastCommittedSecondsRef.current) {
      lastCommittedSecondsRef.current = seconds;
      onCommit(seconds);
    }
  };

  const placeholderForCurrentUnit = useMemo(() => {
    if (placeholderSeconds === undefined) return undefined;
    const projected = fromSeconds(placeholderSeconds, unit);
    return trimTrailingZeros(projected);
  }, [placeholderSeconds, unit]);

  // The dense `h-7`/`h-9` sizing is for pointer devices; below `lg` both
  // relax to the 44px touch floor (MOBILE.md §3). `min-h` rather than `h` so
  // the compact height can't win over it under tailwind-merge — the same
  // reasoning `Input` documents.
  const heightClass = cn(compact ? 'h-7' : 'h-9', 'max-lg:min-h-11');
  const numberInputId = testId ? testId + '-value' : undefined;
  const unitSelectId = testId ? testId + '-unit' : undefined;

  return (
    <span
      className={cn(
        'inline-flex items-stretch overflow-hidden rounded-md border border-border bg-bg-tertiary focus-within:border-border-focus focus-within:ring-2 focus-within:ring-accent-primary-muted',
        disabled && 'opacity-50',
        className,
      )}
    >
      <Input
        type="number"
        inputMode="decimal"
        // Step is wider than 1 for non-second units so the spinner buttons
        // feel right; users can still type any value.
        step={unit === 's' ? 1 : unit === 'min' ? 1 : 0.5}
        min={unit === 's' ? MIN_DURATION_SECONDS : 0}
        max={fromSeconds(MAX_DURATION_SECONDS, unit)}
        value={displayValue}
        placeholder={placeholderForCurrentUnit}
        aria-label={ariaLabel}
        disabled={disabled}
        data-testid={numberInputId}
        onChange={(e) => setDisplayValue(e.target.value)}
        onBlur={() => commit(displayValue, unit)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            (e.target as HTMLInputElement).blur();
          }
        }}
        className={cn(
          'w-20 rounded-none border-0 bg-transparent px-2 text-right text-xs focus:border-0 focus:ring-0',
          heightClass,
        )}
      />
      {secondsOnly ? (
        <span
          className={cn(
            'inline-flex items-center border-l border-border bg-bg-secondary px-2 text-xs text-text-tertiary',
            heightClass,
          )}
          aria-hidden
        >
          s
        </span>
      ) : (
        <select
          value={unit}
          disabled={disabled}
          data-testid={unitSelectId}
          aria-label={(ariaLabel ?? 'Duration') + ' unit'}
          onChange={(e) => handleUnitChange(e.target.value as DurationUnit)}
          className={cn(
            'cursor-pointer border-l border-border bg-bg-secondary px-1.5 text-xs text-text-secondary outline-none hover:text-text-primary',
            heightClass,
          )}
        >
          {DURATION_UNITS.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      )}
    </span>
  );
}

/** Render a seconds value as a string in `unit`, trimming trailing zeros. */
function formatForUnit(seconds: number | null, unit: DurationUnit): string {
  if (seconds === null || seconds <= 0) return '';
  return trimTrailingZeros(fromSeconds(seconds, unit));
}

/** "1.50" -> "1.5", "10.00" -> "10". Keeps integers tidy. */
function trimTrailingZeros(value: number): string {
  if (!Number.isFinite(value)) return '';
  // 4 decimals is plenty for our largest factor (86_400) and avoids
  // floating-point noise like 0.30000000000000004.
  const fixed = value.toFixed(4);
  return fixed.replace(/\.?0+$/, '');
}
