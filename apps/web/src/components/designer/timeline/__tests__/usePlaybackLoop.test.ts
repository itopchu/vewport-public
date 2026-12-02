import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { usePlaybackLoop } from '../usePlaybackLoop';

/**
 * Session 6.5 Track A — verifies the new `startFrac` parameter:
 *   - The first reported tick is at-or-after `startFrac` (loop starts
 *     from there rather than 0).
 *   - The loop ends with `onTick(1)` then `onEnd()` once the elapsed
 *     time pushes the fraction to >= 1.
 */
describe('usePlaybackLoop', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the loop from startFrac on the first tick', () => {
    const ticks: number[] = [];
    const onTick = (n: number): void => {
      ticks.push(n);
    };
    const onEnd = vi.fn();

    renderHook(() => usePlaybackLoop(1000, true, 0.5, onTick, onEnd));

    // Advance 16ms — one RAF frame. The first call to step() initialises
    // startTs; since ts === startTs the elapsed is 0 so the first tick
    // is exactly `startFrac`.
    act(() => {
      vi.advanceTimersByTime(16);
    });

    expect(ticks.length).toBeGreaterThanOrEqual(1);
    expect(ticks[0]).toBeCloseTo(0.5, 5);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('calls onEnd when next >= 1', () => {
    const ticks: number[] = [];
    const onTick = (n: number): void => {
      ticks.push(n);
    };
    const onEnd = vi.fn();

    // Start near the end so the loop terminates after a couple frames.
    renderHook(() => usePlaybackLoop(50, true, 0.95, onTick, onEnd));

    // 50ms duration starting at 0.95 → 5% remaining = 2.5ms elapsed
    // needed. One 16ms frame is more than enough.
    act(() => {
      vi.advanceTimersByTime(64);
    });

    expect(ticks.at(-1)).toBe(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('reverse direction with startFrac=1 ticks DOWN toward 0', () => {
    const ticks: number[] = [];
    const onTick = (n: number): void => {
      ticks.push(n);
    };
    const onEnd = vi.fn();

    // Long enough duration that we don't reach 0 within the advance
    // window — we only want to verify the direction of motion.
    renderHook(() =>
      usePlaybackLoop(
        1000,
        true,
        1,
        onTick,
        onEnd,
        'reverse-from-current',
      ),
    );

    act(() => {
      vi.advanceTimersByTime(64);
    });

    // First tick equals startFrac because elapsed === 0 on the first
    // step() invocation.
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks[0]).toBeCloseTo(1, 5);
    // Subsequent ticks must be strictly less than the first.
    expect(ticks[ticks.length - 1]).toBeLessThan(ticks[0] ?? Infinity);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('reverse direction at 0 calls onEnd, ticks 0', () => {
    const ticks: number[] = [];
    const onTick = (n: number): void => {
      ticks.push(n);
    };
    const onEnd = vi.fn();

    // Start near the floor so the loop terminates after a couple frames.
    renderHook(() =>
      usePlaybackLoop(
        50,
        true,
        0.05,
        onTick,
        onEnd,
        'reverse-from-current',
      ),
    );

    // 50ms duration starting at 0.05 → 5% remaining = 2.5ms elapsed
    // needed. One 16ms frame is more than enough.
    act(() => {
      vi.advanceTimersByTime(64);
    });

    expect(ticks.at(-1)).toBe(0);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});
