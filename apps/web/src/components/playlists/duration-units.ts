/**
 * Duration units for playlist items.
 *
 * The playlist API stores duration as an integer number of SECONDS, but
 * the operator UI lets people pick a friendlier unit (seconds / minutes
 * / hours / days). Everything in this module converts between the two
 * representations so the rest of the app stays seconds-native.
 *
 * Conversion is exact for whole seconds; fractional values entered in a
 * larger unit (e.g. `1.5 min`) are rounded to the nearest whole second
 * on the way in. That matches what the player can actually schedule —
 * sub-second item durations are not meaningful for slide playback.
 */

export type DurationUnit = 's' | 'min' | 'hr' | 'day';

/** Conversion factor: 1 unit equals this many seconds. */
const UNIT_SECONDS: Readonly<Record<DurationUnit, number>> = {
  s: 1,
  min: 60,
  hr: 3600,
  day: 86_400,
};

export const DURATION_UNITS: readonly DurationUnit[] = ['s', 'min', 'hr', 'day'];

/** Minimum representable duration (1 second). */
export const MIN_DURATION_SECONDS = 1;

/**
 * Maximum representable duration: 90 days. This is a soft cap — the
 * server enforces the same value — picked to be large enough for the
 * "leave a sign on this slide for a quarter" use case while still
 * fitting in an int4 column comfortably.
 */
export const MAX_DURATION_SECONDS = 90 * 86_400;

/** Convert (value, unit) -> seconds, rounded to the nearest whole second. */
export function toSeconds(value: number, unit: DurationUnit): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * UNIT_SECONDS[unit]);
}

/** Convert seconds to (value, unit) — value may be fractional. */
export function fromSeconds(
  seconds: number,
  unit: DurationUnit,
): number {
  if (!Number.isFinite(seconds)) return 0;
  return seconds / UNIT_SECONDS[unit];
}

/**
 * Pick the largest unit that still represents `seconds` as an integer.
 * Falls back to seconds when nothing else fits cleanly (or for sub-
 * minute durations). Used to choose the initial unit when the user
 * opens an existing item — a 3600s item should show as "1 hr", not
 * "3600 s".
 */
export function pickNaturalUnit(seconds: number): DurationUnit {
  if (seconds <= 0) return 's';
  if (seconds % UNIT_SECONDS.day === 0) return 'day';
  if (seconds % UNIT_SECONDS.hr === 0) return 'hr';
  if (seconds % UNIT_SECONDS.min === 0) return 'min';
  return 's';
}

/**
 * Compact read-only formatter for showing a duration in a tight space
 * (timeline clip labels, list "Length" column). The choice mirrors
 * pickNaturalUnit for clean values, and falls back to "Hm Ss" for
 * mixed seconds-and-minutes durations so the user doesn't see ugly
 * decimals like "1.5 min".
 *
 * Examples:
 *   3       -> "3 s"
 *   90      -> "1 min 30 s"
 *   3600    -> "1 hr"
 *   3660    -> "1 hr 1 min"
 *   86400   -> "1 day"
 *   90000   -> "1 day 1 hr"
 */
export function formatDurationCompact(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
  const s = Math.round(seconds);

  const days = Math.floor(s / UNIT_SECONDS.day);
  const afterDays = s - days * UNIT_SECONDS.day;
  const hours = Math.floor(afterDays / UNIT_SECONDS.hr);
  const afterHours = afterDays - hours * UNIT_SECONDS.hr;
  const mins = Math.floor(afterHours / UNIT_SECONDS.min);
  const secs = afterHours - mins * UNIT_SECONDS.min;

  if (days > 0) {
    return hours > 0 ? days + ' day ' + hours + ' hr' : days + ' day';
  }
  if (hours > 0) {
    return mins > 0 ? hours + ' hr ' + mins + ' min' : hours + ' hr';
  }
  if (mins > 0) {
    return secs > 0 ? mins + ' min ' + secs + ' s' : mins + ' min';
  }
  return secs + ' s';
}

/** Clamp a seconds value into the supported playlist-item range. */
export function clampDurationSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return MIN_DURATION_SECONDS;
  return Math.max(
    MIN_DURATION_SECONDS,
    Math.min(MAX_DURATION_SECONDS, Math.round(seconds)),
  );
}
