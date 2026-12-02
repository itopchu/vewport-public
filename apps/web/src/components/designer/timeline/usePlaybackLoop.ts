'use client';

import { useEffect, useRef } from 'react';

/**
 * Direction of timeline playback.
 *
 *   - `'forward'`: classic Play → fraction increases from `startFrac`
 *     toward 1; `onEnd` fires once the fraction reaches 1.
 *   - `'reverse-from-current'`: mirror playback → fraction decreases
 *     from `startFrac` toward 0; `onEnd` fires once the fraction
 *     reaches 0. This is the original 6.6 Track B "play backwards"
 *     behaviour, renamed in 6.9 Track A to disambiguate from the new
 *     "reverse-from-end" variant.
 *   - `'reverse-from-end'`: mirror playback that always starts from
 *     1 regardless of the supplied `startFrac` and ticks toward 0;
 *     `onEnd` fires at 0. The caller is responsible for setting
 *     `playhead.time = 1` BEFORE flipping `isPlaying = true` so the
 *     UI playhead snaps to the end-frame ahead of the first tick.
 */
export type PlaybackDirection =
  | 'forward'
  | 'reverse-from-current'
  | 'reverse-from-end';

/**
 * Session 6.4 Track B + 6.5 Track A + 6.6 Track B + 6.9 Track A —
 * requestAnimationFrame-driven timeline scrubber.
 *
 * When `isPlaying` flips to `true` the hook schedules a RAF loop and
 * starts calling `onTick(frac)` every animation frame. The exact
 * fraction depends on `direction`:
 *
 *   forward:               nextFrac = startFrac + elapsed / duration
 *                          — emits onTick(1) then onEnd() once
 *                            nextFrac >= 1.
 *
 *   reverse-from-current:  nextFrac = startFrac - elapsed / duration
 *                          — emits onTick(0) then onEnd() once
 *                            nextFrac <= 0.
 *
 *   reverse-from-end:      nextFrac = 1 - elapsed / duration
 *                          — startFrac is ignored; ticks ALWAYS
 *                            originate at 1 and march toward 0.
 *                            Useful for previewing exit feel from
 *                            the natural end-frame regardless of
 *                            where the playhead was last parked.
 *
 * Callback identity:
 *   `onTick` / `onEnd` are stored in refs that are kept in sync each
 *   render, so the RAF loop does NOT restart on every parent re-render
 *   — only when `isPlaying`, `durationMs`, `startFrac`, or `direction`
 *   genuinely changes. This matters because the parent re-renders on
 *   every tick (it writes the playhead time into the Zustand store); a
 *   naive dep array would cancel & rebuild the loop on every frame and
 *   the playhead would freeze.
 *
 * `startFrac` semantics (Session 6.5 Track A):
 *   - Clamped to [0, 1] internally; out-of-range values are treated as
 *     the nearest endpoint.
 *   - Included in the dep array. Restarting playback after scrubbing
 *     while playing will pick up the new origin (acceptable trade-off
 *     — most users scrub while paused).
 *   - Ignored when `direction === 'reverse-from-end'`; the loop pins
 *     its origin to 1 in that mode.
 *
 * `direction` defaults to `'forward'` so existing call-sites that omit
 * the argument keep their old behaviour bit-for-bit.
 */
export function usePlaybackLoop(
  durationMs: number,
  isPlaying: boolean,
  startFrac: number,
  onTick: (nextTime: number) => void,
  onEnd: () => void,
  direction: PlaybackDirection = 'forward',
): void {
  const onTickRef = useRef(onTick);
  const onEndRef = useRef(onEnd);

  // Keep refs current on every render WITHOUT adding them to the effect
  // dep array — that's the whole point of the ref trick.
  onTickRef.current = onTick;
  onEndRef.current = onEnd;

  useEffect(() => {
    if (!isPlaying) return;
    const safeDuration = Math.max(1, durationMs);
    // For reverse-from-end the origin is always the end-frame.
    const initial =
      direction === 'reverse-from-end' ? 1 : clampFrac(startFrac);

    let rafId = 0;
    let cancelled = false;
    let startTs: number | null = null;

    const step = (ts: number): void => {
      if (cancelled) return;
      if (startTs === null) startTs = ts;
      const elapsedMs = ts - startTs;
      const elapsedFrac = elapsedMs / safeDuration;

      if (
        direction === 'reverse-from-current' ||
        direction === 'reverse-from-end'
      ) {
        const next = initial - elapsedFrac;
        if (next <= 0) {
          onTickRef.current(0);
          onEndRef.current();
          return;
        }
        onTickRef.current(next > 1 ? 1 : next);
      } else {
        const next = initial + elapsedFrac;
        if (next >= 1) {
          onTickRef.current(1);
          onEndRef.current();
          return;
        }
        onTickRef.current(next < 0 ? 0 : next);
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [isPlaying, durationMs, startFrac, direction]);
}

function clampFrac(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}
