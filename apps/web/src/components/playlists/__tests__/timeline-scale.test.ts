import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ZOOM_INDEX,
  MAX_TICKS,
  fitZoomIndex,
  formatTickLabel,
  tickStep,
  ZOOM_LEVELS,
} from '../timeline-scale';

/**
 * Regression for the playlist-editor freeze (P1.1a): a 2000-minute playlist
 * used to render ~2000 absolutely-positioned ruler ticks because tickStep
 * floored at 60s. tickStep now also coarsens to keep the tick COUNT bounded
 * by MAX_TICKS at any duration, so the ruler DOM can never explode.
 */
function tickCount(totalSeconds: number, pxPerSec: number): number {
  const step = tickStep(totalSeconds, pxPerSec);
  return Math.floor(totalSeconds / step) + 1;
}

describe('tickStep — bounded tick count on long playlists', () => {
  it('keeps a 2000-minute playlist under the MAX_TICKS ceiling at every zoom', () => {
    const totalSeconds = 2000 * 60; // 120,000s — the reported freeze condition
    for (const pxPerSec of ZOOM_LEVELS) {
      expect(tickCount(totalSeconds, pxPerSec)).toBeLessThanOrEqual(MAX_TICKS);
    }
  });

  it('keeps the maximum 90-day playlist bounded too', () => {
    const totalSeconds = 90 * 24 * 60 * 60; // schema max
    for (const pxPerSec of ZOOM_LEVELS) {
      expect(tickCount(totalSeconds, pxPerSec)).toBeLessThanOrEqual(MAX_TICKS);
    }
  });

  it('still uses fine steps for short playlists (unchanged behaviour)', () => {
    // <=30s → 5s steps at the default zoom; preserves the old feel.
    expect(tickStep(30, ZOOM_LEVELS[DEFAULT_ZOOM_INDEX]!)).toBe(5);
    expect(tickStep(120, ZOOM_LEVELS[DEFAULT_ZOOM_INDEX]!)).toBe(15);
  });

  it('returns a positive integer step for any input', () => {
    for (const total of [0, 1, 59, 600, 3601, 120_000]) {
      for (const px of ZOOM_LEVELS) {
        const step = tickStep(total, px);
        expect(Number.isInteger(step)).toBe(true);
        expect(step).toBeGreaterThan(0);
      }
    }
  });
});

describe('ZOOM_LEVELS — deeper zoom-out for hour-scale playlists', () => {
  it('offers sub-4 px/s levels while keeping the historical 14 px/s default', () => {
    expect(ZOOM_LEVELS[0]).toBe(0.5);
    expect(ZOOM_LEVELS.slice(0, 3)).toEqual([0.5, 1, 2]);
    expect(ZOOM_LEVELS[DEFAULT_ZOOM_INDEX]).toBe(14);
  });

  it('is strictly ascending so fit stays monotonic', () => {
    for (let i = 1; i < ZOOM_LEVELS.length; i += 1) {
      expect(ZOOM_LEVELS[i]!).toBeGreaterThan(ZOOM_LEVELS[i - 1]!);
    }
  });

  it('fits an hour-long playlist into a laptop-width container via the new levels', () => {
    // 3600s in 1200px wants ≤0.33 px/s → the 0.5 floor (strip scrolls a bit,
    // which is expected), while 1800s in 1200px lands on a real sub-4 level.
    expect(ZOOM_LEVELS[fitZoomIndex(3600, 1200)]!).toBe(0.5);
    expect(ZOOM_LEVELS[fitZoomIndex(1800, 1200)]!).toBeLessThan(4);
    // Fit never overflows: chosen level * duration fits the container
    // (except at the 0.5 floor, where overflow is the documented fallback).
    const idx = fitZoomIndex(1800, 1200);
    expect(ZOOM_LEVELS[idx]! * 1800).toBeLessThanOrEqual(1200);
  });

  it('keeps hour-scale tick DOM bounded at the new deepest zoom-out', () => {
    const step = tickStep(3600, ZOOM_LEVELS[0]!);
    expect(Math.floor(3600 / step) + 1).toBeLessThanOrEqual(MAX_TICKS);
  });
});

describe('formatTickLabel — ruler unit formatting', () => {
  it('auto resolves from the tick step: seconds under 1min, m:ss under 1h, h:mm above', () => {
    expect(formatTickLabel(30, 'auto', 5)).toBe('30s');
    expect(formatTickLabel(90, 'auto', 60)).toBe('1:30');
    expect(formatTickLabel(5400, 'auto', 3600)).toBe('1:30');
    expect(formatTickLabel(0, 'auto', 3600)).toBe('0:00');
  });

  it('explicit seconds always reads as raw seconds', () => {
    expect(formatTickLabel(5400, 'seconds', 3600)).toBe('5400s');
    expect(formatTickLabel(0, 'seconds', 5)).toBe('0s');
  });

  it('explicit minutes reads m:ss regardless of step', () => {
    expect(formatTickLabel(5, 'minutes', 5)).toBe('0:05');
    expect(formatTickLabel(90, 'minutes', 5)).toBe('1:30');
    expect(formatTickLabel(5400, 'minutes', 3600)).toBe('90:00');
  });

  it('explicit hours reads h:mm, extending to h:mm:ss only when needed', () => {
    expect(formatTickLabel(7200, 'hours', 3600)).toBe('2:00');
    expect(formatTickLabel(4500, 'hours', 900)).toBe('1:15');
    // Odd seconds (e.g. the playhead mid-clip) keep their precision.
    expect(formatTickLabel(4530, 'hours', 900)).toBe('1:15:30');
    expect(formatTickLabel(5, 'hours', 5)).toBe('0:00:05');
  });

  it('rounds and clamps: negative input pins to 0, fractional seconds round', () => {
    expect(formatTickLabel(-3, 'seconds', 5)).toBe('0s');
    expect(formatTickLabel(89.6, 'minutes', 5)).toBe('1:30');
  });
});
