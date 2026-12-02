'use client';

import { useCallback, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { MARQUEE_THRESHOLD_PX } from './PropertyLane';

/**
 * Horizontal tick ruler for the Timeline panel.
 *
 * Session 5.5 — Track B. Stateless; re-rendered by the parent when the
 * owning spec's `durationMs` changes or the container resizes.
 *
 * Session 6.4 Track B — the ruler is now the seek surface: clicking
 * anywhere on the ruler drives the playhead overlay via `onSeek`. The
 * playhead itself is the thin vertical bar drawn on top of the ticks.
 *
 * Session 6.9 Track A — the ruler also hosts a cross-lane marquee
 * gesture: drag horizontally over `MARQUEE_THRESHOLD_PX` and the
 * panel selects every keyframe whose time falls within the dragged
 * range, across every lane. Below the threshold the gesture routes
 * to the existing seek/scrub path so single-click muscle memory
 * stays intact.
 */

interface TimeRulerProps {
  durationMs: number;
  width: number;
  /** Playhead position as a fraction of `width`, clamped to [0, 1]. */
  playheadTime: number;
  /** Invoked with a clamped [0, 1] fraction on mousedown / drag. */
  onSeek: (time: number) => void;
  /**
   * Session 6.9 Track A — fired on mouseup of a drag whose travelled
   * distance exceeds `MARQUEE_THRESHOLD_PX`. `timeMin` / `timeMax`
   * are clamped fractions in [0, 1]; `shiftKey` reflects the mouseup
   * event so the panel can choose APPEND vs REPLACE. Optional —
   * absent on call-sites that haven't opted into the cross-lane
   * marquee yet, and the ruler falls back to seek-only behaviour.
   */
  onMarqueeSelectAcrossLanes?: (
    timeMin: number,
    timeMax: number,
    shiftKey: boolean,
  ) => void;
}

const MIN_TICK_COUNT = 4;
const MAX_TICK_COUNT = 12;

interface RulerMarqueeState {
  startX: number;
  endX: number;
}

function pickTickCount(width: number): number {
  const approx = Math.round(width / 80);
  if (approx < MIN_TICK_COUNT) return MIN_TICK_COUNT;
  if (approx > MAX_TICK_COUNT) return MAX_TICK_COUNT;
  return approx;
}

function formatMs(ms: number): string {
  if (ms >= 1000) {
    const secs = ms / 1000;
    const rounded = Math.round(secs * 10) / 10;
    return rounded + 's';
  }
  return Math.round(ms) + 'ms';
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

export function TimeRuler({
  durationMs,
  width,
  playheadTime,
  onSeek,
  onMarqueeSelectAcrossLanes,
}: TimeRulerProps): JSX.Element {
  const safeWidth = Math.max(1, width);
  const safeDuration = Math.max(1, durationMs);
  const count = pickTickCount(safeWidth);
  const ticks: Array<{ left: number; label: string }> = [];
  for (let i = 0; i <= count; i += 1) {
    const frac = i / count;
    ticks.push({
      left: frac * safeWidth,
      label: formatMs(frac * safeDuration),
    });
  }

  const clampedPlayhead = clamp01(playheadTime);

  // Live marquee state mirrored in a ref so the window-attached
  // mousemove/mouseup closures stay in sync without re-binding on
  // every frame. State copy drives the rectangle render.
  const marqueeRef = useRef<RulerMarqueeState | null>(null);
  const [marquee, setMarquee] = useState<RulerMarqueeState | null>(null);

  const seekFromClientX = useCallback(
    (clientX: number, rect: DOMRect): void => {
      if (rect.width <= 0) return;
      const frac = (clientX - rect.left) / rect.width;
      onSeek(clamp01(frac));
    },
    [onSeek],
  );

  const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>): void => {
    // Left mouse button only.
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;

    const startX = e.clientX - rect.left;
    const initial: RulerMarqueeState = { startX, endX: startX };
    marqueeRef.current = initial;
    // Don't call setMarquee yet — we only render the rect once the
    // cursor crosses MARQUEE_THRESHOLD_PX, so a plain click stays
    // visually identical to the pre-Session-6.9 ruler.

    const onMove = (ev: globalThis.MouseEvent): void => {
      const liveRect = rect; // rect is captured at mousedown — ruler doesn't move during a drag
      const endX = ev.clientX - liveRect.left;
      const next: RulerMarqueeState = { startX, endX };
      marqueeRef.current = next;
      const dx = Math.abs(endX - startX);
      if (dx > MARQUEE_THRESHOLD_PX) {
        // Above threshold → render marquee, suppress live-scrub so the
        // playhead doesn't jump while the operator is selecting.
        setMarquee(next);
      } else {
        // Below threshold → behave like the legacy drag-to-scrub.
        seekFromClientX(ev.clientX, liveRect);
      }
    };

    const onUp = (ev: globalThis.MouseEvent): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const final = marqueeRef.current;
      marqueeRef.current = null;
      setMarquee(null);
      if (!final) return;

      const dx = Math.abs(final.endX - final.startX);
      if (dx <= MARQUEE_THRESHOLD_PX) {
        // Below threshold → the mousedown + mousemove path already
        // wrote the seek for us. Nothing more to do; in particular we
        // must NOT re-seek off `ev.clientX` because mouseup events
        // synthesised in tests (and some real browsers when the
        // cursor leaves the document) can omit clientX/clientY.
        return;
      }

      if (!onMarqueeSelectAcrossLanes) return;
      const minPx = Math.min(final.startX, final.endX);
      const maxPx = Math.max(final.startX, final.endX);
      const minTime = clamp01(minPx / rect.width);
      const maxTime = clamp01(maxPx / rect.width);
      onMarqueeSelectAcrossLanes(minTime, maxTime, ev.shiftKey === true);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    // Seed the playhead at the mousedown position so a plain click
    // (no drag) still seeks. The mouseup branch above re-asserts the
    // final position for completeness.
    seekFromClientX(e.clientX, rect);
  };

  const marqueeRect = (() => {
    if (marquee === null) return null;
    const dx = Math.abs(marquee.endX - marquee.startX);
    if (dx <= MARQUEE_THRESHOLD_PX) return null;
    const left = Math.min(marquee.startX, marquee.endX);
    const w = dx;
    return { left, width: w };
  })();

  return (
    <div
      data-testid="timeline-ruler"
      className="relative h-6 cursor-pointer select-none border-b border-border bg-bg-secondary"
      style={{ width: safeWidth }}
      onMouseDown={handleMouseDown}
    >
      {ticks.map((t, i) => (
        <div
          key={i}
          className="absolute top-0 flex h-full flex-col items-center"
          style={{ left: t.left, transform: 'translateX(-50%)' }}
        >
          <span className="mt-0.5 text-3xs leading-none text-text-tertiary">
            {t.label}
          </span>
          <span className="mt-1 block h-2 w-px bg-border" />
        </div>
      ))}
      <div
        data-testid="timeline-playhead"
        className="pointer-events-none absolute top-0 bottom-0 w-px bg-accent-primary"
        style={{ left: clampedPlayhead * safeWidth }}
      />
      {marqueeRect !== null && (
        <div
          data-testid="ruler-marquee"
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: marqueeRect.left,
            top: 0,
            width: marqueeRect.width,
            height: '100%',
            border: '1px dashed rgb(38, 95, 224)',
            backgroundColor: 'rgba(38, 95, 224, 0.08)',
            pointerEvents: 'none',
          }}
        />
      )}
    </div>
  );
}
