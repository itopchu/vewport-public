import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PlaylistItem } from '@vewport/shared-types';
import { PlaylistTimeline } from '../PlaylistTimeline';
import type { PlaylistItemDisplay } from '../item-display';
import { DEFAULT_ZOOM_INDEX, ZOOM_LEVELS } from '../timeline-scale';

// next-intl: echo "<ns>.<key>" (interpolating value placeholders) so the
// component renders without a real message catalog — assertions here target
// inline geometry, not copy.
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const base = `${ns}.${key}`;
      if (!vars) return base;
      const parts = Object.entries(vars)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(',');
      return `${base}(${parts})`;
    },
  useLocale: (): string => 'en',
}));

const PX_PER_SEC = ZOOM_LEVELS[DEFAULT_ZOOM_INDEX]!; // first-render zoom (14)

function makeItem(id: string, position: number, durationOverride: number): PlaylistItem {
  return {
    id,
    playlistId: 'pl-1',
    compositionId: 'comp-' + id,
    position,
    durationSecondsOverride: durationOverride,
    transitionOverride: null,
    advance: null,
    createdAt: '2026-06-07T00:00:00.000Z',
    updatedAt: '2026-06-07T00:00:00.000Z',
  };
}

function displayMap(items: PlaylistItem[]): Map<string, PlaylistItemDisplay> {
  const m = new Map<string, PlaylistItemDisplay>();
  for (const it of items) {
    m.set(it.id, { name: 'Clip ' + it.id, isGap: false, hasVideo: false, composition: null });
  }
  return m;
}

/** Parse an inline `<n>px` style value back to a number (jsdom keeps inline
 *  styles verbatim; it does no layout, which is exactly what we want here —
 *  we assert the *authored* time→pixel mapping, not a computed layout). */
function px(value: string): number {
  return Number.parseFloat(value.replace('px', ''));
}

interface RenderOptions {
  currentTime?: number;
  onSeek?: (seconds: number) => void;
}

function renderTimeline(items: PlaylistItem[], opts: RenderOptions = {}): void {
  render(
    <PlaylistTimeline
      items={items}
      displayByItemId={displayMap(items)}
      playlistDefaultDuration={10}
      selectedId={null}
      onSelect={vi.fn()}
      onReorder={vi.fn()}
      onPatch={vi.fn()}
      currentTime={opts.currentTime ?? 0}
      onSeek={opts.onSeek ?? vi.fn()}
    />,
  );
}

/** Dispatch a pointer event that CARRIES clientX. This jsdom has no
 *  PointerEvent constructor, so testing-library's fireEvent.pointerDown
 *  falls back to a bare Event and silently drops clientX — a MouseEvent
 *  with the pointer type keeps the coordinate and still reaches React's
 *  onPointer* handlers. */
function firePointer(
  el: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  clientX: number,
): void {
  fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, clientX }));
}

/** Replace an element's (jsdom-stubbed) scrollLeft with a real backing
 *  store so the auto-scroll loop and the zoom-anchor logic can be
 *  observed. Clamps at 0 like a real scroller's left end. */
function stubScrollLeft(el: Element, initial = 0): () => number {
  let value = initial;
  Object.defineProperty(el, 'scrollLeft', {
    configurable: true,
    get: () => value,
    set: (v: number) => {
      value = Math.max(0, v);
    },
  });
  return () => value;
}

/** Deterministic rAF: collect callbacks, flush them by hand. Patches BOTH
 *  `globalThis` and `window` — vitest's jsdom env copies the jsdom globals
 *  onto `globalThis`, so the two hold separate property slots and the
 *  hook's bare `requestAnimationFrame` resolves through `globalThis`. */
function stubRaf(): { flush: (frames: number) => void; restore: () => void } {
  const queue: FrameRequestCallback[] = [];
  const impl: typeof requestAnimationFrame = (cb) => {
    queue.push(cb);
    return queue.length;
  };
  const cancelImpl: typeof cancelAnimationFrame = () => {};
  const g = globalThis;
  const origRaf = g.requestAnimationFrame;
  const origCaf = g.cancelAnimationFrame;
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;
  g.requestAnimationFrame = impl;
  g.cancelAnimationFrame = cancelImpl;
  window.requestAnimationFrame = impl;
  window.cancelAnimationFrame = cancelImpl;
  return {
    // Wrapped in act(): frame callbacks can set React state (live resize
    // width), which must flush synchronously for the assertions below.
    flush: (frames: number): void => {
      act(() => {
        for (let i = 0; i < frames; i += 1) {
          const cb = queue.shift();
          if (!cb) return;
          cb(i * 16);
        }
      });
    },
    restore: (): void => {
      g.requestAnimationFrame = origRaf;
      g.cancelAnimationFrame = origCaf;
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
    },
  };
}

describe('PlaylistTimeline — time axis and laid-out content share one coordinate system', () => {
  afterEach(() => {
    cleanup();
  });

  it('lays every clip out by absolute time so left == clipStart*pxPerSec (1:1 axis mapping)', () => {
    // Durations chosen so cumulative starts are easy to verify and so the
    // last clip is short enough to hit the legibility floor — proving that
    // floor never perturbs the time mapping.
    const items = [
      makeItem('a', 0, 30),
      makeItem('b', 1, 20),
      makeItem('c', 2, 1),
    ];
    renderTimeline(items);

    const starts = [0, 30, 50];
    items.forEach((it, i) => {
      const el = screen.getByTestId('playlist-timeline-clip-' + it.id);
      expect(px(el.style.left)).toBeCloseTo(starts[i]! * PX_PER_SEC, 5);
    });
  });

  it("places the rightmost clip's (left + width) at totalSeconds*pxPerSec — the playhead End", () => {
    const items = [
      makeItem('a', 0, 12),
      makeItem('b', 1, 7),
      makeItem('c', 2, 25),
      makeItem('d', 3, 9),
    ];
    renderTimeline(items);

    const totalSeconds = items.reduce(
      (acc, it) => acc + (it.durationSecondsOverride ?? 0),
      0,
    );
    const expectedEnd = totalSeconds * PX_PER_SEC;

    const last = items[items.length - 1]!;
    const el = screen.getByTestId('playlist-timeline-clip-' + last.id);
    const right = px(el.style.left) + px(el.style.width);
    expect(right).toBeCloseTo(expectedEnd, 5);

    // The playhead's accessibility ceiling is the same End position in time.
    const handle = screen.getByTestId('playlist-timeline-playhead-handle');
    expect(handle.getAttribute('aria-valuemax')).toBe(String(Math.round(totalSeconds)));
  });

  it('keeps the mapping exact for a single short clip (width below the legibility floor)', () => {
    // 1s @ 14px/s = 14px of time footprint, under the MIN_CLIP_PX visual
    // floor. The time width (left+width) must still equal totalSeconds*pxPerSec,
    // i.e. the floor lives on a separate `minWidth` and never feeds the axis.
    const items = [makeItem('solo', 0, 1)];
    renderTimeline(items);

    const el = screen.getByTestId('playlist-timeline-clip-solo');
    expect(px(el.style.left)).toBeCloseTo(0, 5);
    expect(px(el.style.left) + px(el.style.width)).toBeCloseTo(1 * PX_PER_SEC, 5);
  });
});

describe('PlaylistTimeline — edge auto-scroll during pointer-captured drags', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /** 600px-wide viewport for the scroll container; jsdom does no layout,
   *  so the hook's edge math gets its geometry from this stub. */
  function stubViewport(scroller: Element): void {
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 600,
      top: 0,
      bottom: 100,
      width: 600,
      height: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
  }

  it('scrolls right on a ruler scrub near the right edge, re-seeking each frame, and stops on pointerup', () => {
    const raf = stubRaf();
    const onSeek = vi.fn();
    renderTimeline([makeItem('a', 0, 600)], { onSeek });
    const scroller = screen.getByTestId('playlist-timeline-scroll');
    stubViewport(scroller);
    const readScroll = stubScrollLeft(scroller);
    const ruler = screen.getByTestId('playlist-timeline-ruler');

    firePointer(ruler, 'pointerdown', 590);
    const seeksAfterDown = onSeek.mock.calls.length;
    expect(seeksAfterDown).toBeGreaterThan(0); // pointerdown itself seeks

    raf.flush(5);
    expect(readScroll()).toBeGreaterThan(0);
    // The loop re-invokes seekFromClientX while the pointer is stationary
    // (pointermove never fires), so the playhead keeps following the edge.
    expect(onSeek.mock.calls.length).toBeGreaterThan(seeksAfterDown);

    // Move to the LEFT edge: same drag now scrolls back the other way.
    const scrolled = readScroll();
    firePointer(ruler, 'pointermove', 10);
    raf.flush(3);
    expect(readScroll()).toBeLessThan(scrolled);

    firePointer(ruler, 'pointerup', 10);
    const atRelease = readScroll();
    raf.flush(10); // any straggling queued frames are inert after stop
    expect(readScroll()).toBe(atRelease);
    raf.restore();
  });

  it('auto-scrolls during a playhead handle drag too', () => {
    const raf = stubRaf();
    const onSeek = vi.fn();
    renderTimeline([makeItem('a', 0, 600)], { onSeek });
    const scroller = screen.getByTestId('playlist-timeline-scroll');
    stubViewport(scroller);
    const readScroll = stubScrollLeft(scroller);
    const handle = screen.getByTestId('playlist-timeline-playhead-handle');

    firePointer(handle, 'pointerdown', 595);
    raf.flush(4);
    expect(readScroll()).toBeGreaterThan(0);
    expect(onSeek).toHaveBeenCalled(); // each scrolled frame re-seeks
    firePointer(handle, 'pointerup', 595);
    raf.restore();
  });

  it('grows a resizing clip while auto-scroll slides the strip under a stationary pointer', () => {
    const raf = stubRaf();
    renderTimeline([makeItem('a', 0, 600)]);
    const scroller = screen.getByTestId('playlist-timeline-scroll');
    stubViewport(scroller);
    stubScrollLeft(scroller);
    const grip = screen.getByTestId('playlist-timeline-resize-a');
    const clip = screen.getByTestId('playlist-timeline-clip-a');
    const initialWidth = px(clip.style.width);

    firePointer(grip, 'pointerdown', 590);
    raf.flush(5);
    // Pointer never moved, but the scrolled distance must feed the resize:
    // the clip's live width grows with every auto-scrolled frame.
    expect(px(clip.style.width)).toBeGreaterThan(initialWidth);
    firePointer(grip, 'pointerup', 590);
    raf.restore();
  });
});

describe('PlaylistTimeline — ruler unit control', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders tick labels per the selected unit (auto → seconds → minutes → hours)', () => {
    renderTimeline([makeItem('a', 0, 30)]); // step 5 at default zoom
    // auto on a fine step reads raw seconds.
    expect(screen.getByText('5s')).toBeTruthy();

    const select = screen.getByTestId('playlist-timeline-unit');
    fireEvent.change(select, { target: { value: 'minutes' } });
    expect(screen.getByText('0:05')).toBeTruthy();
    expect(screen.queryByText('5s')).toBeNull();

    fireEvent.change(select, { target: { value: 'hours' } });
    expect(screen.getByText('0:00:05')).toBeTruthy();

    fireEvent.change(select, { target: { value: 'seconds' } });
    expect(screen.getByText('5s')).toBeTruthy();
  });

  it('formats the playhead time label/aria-valuetext in the chosen unit at the component boundary', () => {
    renderTimeline([makeItem('a', 0, 300)], { currentTime: 90 });
    const handle = screen.getByTestId('playlist-timeline-playhead-handle');
    expect(handle.getAttribute('aria-valuetext')).toBe('90s'); // auto, fine step

    fireEvent.change(screen.getByTestId('playlist-timeline-unit'), {
      target: { value: 'minutes' },
    });
    expect(handle.getAttribute('aria-valuetext')).toBe('1:30');
    expect(handle.getAttribute('title')).toBe('1:30');
    // Numeric slider semantics stay raw seconds regardless of display unit.
    expect(handle.getAttribute('aria-valuenow')).toBe('90');
  });
});

describe('PlaylistTimeline — zoom depth and playhead anchoring', () => {
  afterEach(() => {
    cleanup();
  });

  it('anchors a zoom change on the playhead (same on-screen x before and after)', () => {
    renderTimeline([makeItem('a', 0, 600)], { currentTime: 100 });
    const scroller = screen.getByTestId('playlist-timeline-scroll');
    const readScroll = stubScrollLeft(scroller, 1300);

    // Playhead at 100s: content x = 1400px @14px/s → 100px into the viewport.
    fireEvent.click(screen.getByTestId('playlist-timeline-zoom-out'));
    // @8px/s the playhead's content x is 800px; keeping it 100px into the
    // viewport demands scrollLeft 700.
    expect(readScroll()).toBe(700);
  });

  it('zooms out to the 0.5 px/s floor so an hour-scale playlist can fit', () => {
    renderTimeline([makeItem('a', 0, 3600)]);
    const out = screen.getByTestId('playlist-timeline-zoom-out') as HTMLButtonElement;
    for (let i = 0; i < ZOOM_LEVELS.length; i += 1) {
      fireEvent.click(out);
    }
    expect(out.disabled).toBe(true);
    const clip = screen.getByTestId('playlist-timeline-clip-a');
    expect(px(clip.style.width)).toBeCloseTo(3600 * ZOOM_LEVELS[0]!, 5);
  });
});
