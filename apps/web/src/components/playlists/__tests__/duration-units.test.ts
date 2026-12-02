import { describe, expect, it } from 'vitest';
import {
  MAX_DURATION_SECONDS,
  MIN_DURATION_SECONDS,
  clampDurationSeconds,
  formatDurationCompact,
  fromSeconds,
  pickNaturalUnit,
  toSeconds,
} from '../duration-units';

describe('duration-units toSeconds', () => {
  it('converts whole values without loss', () => {
    expect(toSeconds(1, 's')).toBe(1);
    expect(toSeconds(2, 'min')).toBe(120);
    expect(toSeconds(1, 'hr')).toBe(3600);
    expect(toSeconds(1, 'day')).toBe(86_400);
  });

  it('rounds fractional values to the nearest whole second', () => {
    expect(toSeconds(1.5, 'min')).toBe(90);
    expect(toSeconds(2.5, 'hr')).toBe(9_000);
    expect(toSeconds(0.5, 'day')).toBe(43_200);
  });

  it('treats non-finite values as zero', () => {
    expect(toSeconds(Number.NaN, 'min')).toBe(0);
    expect(toSeconds(Number.POSITIVE_INFINITY, 'hr')).toBe(0);
  });
});

describe('duration-units fromSeconds', () => {
  it('round-trips whole values', () => {
    expect(fromSeconds(120, 'min')).toBe(2);
    expect(fromSeconds(7200, 'hr')).toBe(2);
    expect(fromSeconds(86_400, 'day')).toBe(1);
  });

  it('returns fractional values for inexact conversions', () => {
    expect(fromSeconds(90, 'min')).toBeCloseTo(1.5);
  });
});

describe('duration-units pickNaturalUnit', () => {
  it('selects the largest clean unit', () => {
    expect(pickNaturalUnit(1)).toBe('s');
    expect(pickNaturalUnit(59)).toBe('s');
    expect(pickNaturalUnit(60)).toBe('min');
    expect(pickNaturalUnit(90)).toBe('s');
    expect(pickNaturalUnit(3_600)).toBe('hr');
    expect(pickNaturalUnit(7_200)).toBe('hr');
    expect(pickNaturalUnit(86_400)).toBe('day');
    expect(pickNaturalUnit(172_800)).toBe('day');
  });

  it('falls back to seconds for zero / negative input', () => {
    expect(pickNaturalUnit(0)).toBe('s');
    expect(pickNaturalUnit(-10)).toBe('s');
  });
});

describe('duration-units formatDurationCompact', () => {
  it('formats sub-minute durations as seconds', () => {
    expect(formatDurationCompact(1)).toBe('1 s');
    expect(formatDurationCompact(45)).toBe('45 s');
  });

  it('formats mixed minutes-and-seconds', () => {
    expect(formatDurationCompact(60)).toBe('1 min');
    expect(formatDurationCompact(90)).toBe('1 min 30 s');
    expect(formatDurationCompact(125)).toBe('2 min 5 s');
  });

  it('formats hours and clips smaller units when zero', () => {
    expect(formatDurationCompact(3600)).toBe('1 hr');
    expect(formatDurationCompact(3660)).toBe('1 hr 1 min');
    // Seconds component is dropped once an hour-level unit is in play
    // so the label stays tight.
    expect(formatDurationCompact(3690)).toBe('1 hr 1 min');
  });

  it('formats days', () => {
    expect(formatDurationCompact(86_400)).toBe('1 day');
    expect(formatDurationCompact(90_000)).toBe('1 day 1 hr');
    expect(formatDurationCompact(2 * 86_400)).toBe('2 day');
  });

  it('coerces invalid input to a safe label', () => {
    expect(formatDurationCompact(0)).toBe('0 s');
    expect(formatDurationCompact(-5)).toBe('0 s');
    expect(formatDurationCompact(Number.NaN)).toBe('0 s');
  });
});

describe('duration-units clampDurationSeconds', () => {
  it('floors to the minimum supported duration', () => {
    expect(clampDurationSeconds(0)).toBe(MIN_DURATION_SECONDS);
    expect(clampDurationSeconds(-100)).toBe(MIN_DURATION_SECONDS);
  });

  it('caps at the 90-day ceiling', () => {
    expect(clampDurationSeconds(MAX_DURATION_SECONDS + 1)).toBe(
      MAX_DURATION_SECONDS,
    );
    expect(clampDurationSeconds(1e12)).toBe(MAX_DURATION_SECONDS);
  });

  it('rounds and returns valid inputs unchanged', () => {
    expect(clampDurationSeconds(10)).toBe(10);
    expect(clampDurationSeconds(10.4)).toBe(10);
    expect(clampDurationSeconds(10.6)).toBe(11);
  });

  it('falls back to the minimum for non-finite input', () => {
    // Non-finite numbers (NaN / Infinity) are treated as invalid and
    // resolved to the safe lower bound — callers should never propagate
    // a `clamp(Infinity)` result back into the API.
    expect(clampDurationSeconds(Number.NaN)).toBe(MIN_DURATION_SECONDS);
    expect(clampDurationSeconds(Number.POSITIVE_INFINITY)).toBe(
      MIN_DURATION_SECONDS,
    );
  });
});
