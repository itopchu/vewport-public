import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  AnimationCategory,
  type ElementAnimations,
} from '@vewport/shared-types';
import type {
  ElementPreviewBounds,
  ElementPreviewStyle,
} from '@vewport/design-engine';
import { TimelinePreviewOverlay } from '../TimelinePreviewOverlay';
import { useDesignerStore } from '@/stores/designerStore';

// -----------------------------------------------------------------------------
// Mock engine — returns scripted bounds + style values per element id.
// -----------------------------------------------------------------------------

interface MockEngineState {
  bounds: Map<string, ElementPreviewBounds | null>;
  style: Map<string, ElementPreviewStyle | null>;
}

function emptyAnimations(): ElementAnimations {
  return { entrance: null, exit: null, emphasis: [] };
}

function makeMockEngine(state: MockEngineState): {
  engine: unknown;
  state: MockEngineState;
} {
  const engine = {
    getElementPreviewBounds: (id: string): ElementPreviewBounds | null =>
      state.bounds.get(id) ?? null,
    getElementPreviewStyle: (id: string): ElementPreviewStyle | null =>
      state.style.get(id) ?? null,
    getElementAnimations: (_id: string): ElementAnimations => emptyAnimations(),
  };
  return { engine, state };
}

let currentEngine: unknown = null;
vi.mock('../../DesignerEngineContext', () => ({
  useDesignEngine: (): unknown => currentEngine,
  DesignerEngineProvider: ({ children }: { children: ReactNode }): ReactNode =>
    children,
}));

// -----------------------------------------------------------------------------
// RAF helpers — drive `window.requestAnimationFrame` deterministically
// with vitest fake timers (`toFake: ['requestAnimationFrame', ...]`).
// -----------------------------------------------------------------------------

function advanceFrames(n: number): void {
  for (let i = 0; i < n; i += 1) {
    act(() => {
      vi.advanceTimersByTime(16);
    });
  }
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

describe('TimelinePreviewOverlay', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout'],
    });
    currentEngine = null;
    useDesignerStore.getState().resetForNewDesign(null);
  });

  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
    vi.useRealTimers();
  });

  it('renders nothing when timeline is closed', () => {
    const { engine } = makeMockEngine({
      bounds: new Map([
        ['el-1', { left: 10, top: 20, width: 100, height: 50, rotation: 0 }],
      ]),
      style: new Map([['el-1', { opacity: 0.5 }]]),
    });
    currentEngine = engine;

    const { queryByTestId } = render(<TimelinePreviewOverlay />);
    advanceFrames(2);

    expect(queryByTestId('timeline-preview-overlay-root')).toBeNull();
    expect(queryByTestId('timeline-preview-overlay-el-1')).toBeNull();
  });

  it('renders nothing when playhead.time === 0 && !isPlaying (timeline open, no preview engaged)', () => {
    const { engine } = makeMockEngine({
      bounds: new Map([
        ['el-1', { left: 10, top: 20, width: 100, height: 50, rotation: 0 }],
      ]),
      style: new Map([['el-1', { opacity: 0.5 }]]),
    });
    currentEngine = engine;

    useDesignerStore.getState().openTimeline({
      elementId: 'el-1',
      category: AnimationCategory.ENTRANCE,
    });
    // playhead.time defaults to 0 + isPlaying defaults to false → no preview.

    const { queryByTestId } = render(<TimelinePreviewOverlay />);
    advanceFrames(2);

    expect(queryByTestId('timeline-preview-overlay-root')).toBeNull();
    expect(queryByTestId('timeline-preview-overlay-el-1')).toBeNull();
  });

  it('renders 1 overlay tile for 1 active element + applies the preview style', () => {
    const bounds: ElementPreviewBounds = {
      left: 30,
      top: 40,
      width: 200,
      height: 120,
      rotation: 15,
    };
    const style: ElementPreviewStyle = {
      opacity: 0.5,
      backgroundColor: 'rgb(255, 0, 0)',
      filter: 'blur(4px)',
      boxShadow: '0 4px 8px rgba(0,0,0,0.25)',
    };
    const { engine } = makeMockEngine({
      bounds: new Map([['el-1', bounds]]),
      style: new Map([['el-1', style]]),
    });
    currentEngine = engine;

    useDesignerStore.getState().openTimeline({
      elementId: 'el-1',
      category: AnimationCategory.EMPHASIS,
    });
    useDesignerStore.getState().setTimelinePlayheadTime(0.5);

    const { getByTestId } = render(<TimelinePreviewOverlay />);
    advanceFrames(2);

    const tile = getByTestId('timeline-preview-overlay-el-1') as HTMLDivElement;
    expect(tile).toBeTruthy();

    const inline = tile.style;
    expect(inline.left).toBe('30px');
    expect(inline.top).toBe('40px');
    expect(inline.width).toBe('200px');
    expect(inline.height).toBe('120px');
    expect(inline.transformOrigin).toBe('0 0');
    expect(inline.transform).toContain('rotate(15deg)');
    expect(inline.opacity).toBe('0.5');
    expect(inline.backgroundColor).toBe('rgb(255, 0, 0)');
    expect(inline.filter).toBe('blur(4px)');
    expect(inline.boxShadow).toBe('0 4px 8px rgba(0,0,0,0.25)');
  });

  it('renders one overlay tile per active element id returned by the selector', () => {
    // Drive the selector via the timelineContext primary id; second
    // element id is forced via a direct getElementPreviewBounds entry
    // that we'll surface by extending the active list. Since the
    // single-element selector returns only the timeline-context id,
    // simulate the multi-element case by toggling between two contexts
    // — for THIS test we assert the single-element baseline returns
    // exactly one tile, since Track B widens the selector. The
    // overlay's render loop is the unit under test, so we drive it
    // through two distinct contexts in succession.
    const bounds1: ElementPreviewBounds = {
      left: 0,
      top: 0,
      width: 50,
      height: 50,
      rotation: 0,
    };
    const bounds2: ElementPreviewBounds = {
      left: 100,
      top: 100,
      width: 80,
      height: 60,
      rotation: 45,
    };
    const { engine } = makeMockEngine({
      bounds: new Map([
        ['el-1', bounds1],
        ['el-2', bounds2],
      ]),
      style: new Map([
        ['el-1', { opacity: 1 }],
        ['el-2', { opacity: 0.7 }],
      ]),
    });
    currentEngine = engine;

    // Open with el-1 first.
    useDesignerStore.getState().openTimeline({
      elementId: 'el-1',
      category: AnimationCategory.ENTRANCE,
    });
    useDesignerStore.getState().setTimelinePlayheadTime(0.25);

    const { getByTestId, queryByTestId, rerender } = render(
      <TimelinePreviewOverlay />,
    );
    advanceFrames(2);

    expect(getByTestId('timeline-preview-overlay-el-1')).toBeTruthy();
    expect(queryByTestId('timeline-preview-overlay-el-2')).toBeNull();

    // Switch to el-2 — selector now reports a different id; the loop
    // should pick it up on the next RAF tick.
    act(() => {
      useDesignerStore.getState().openTimeline({
        elementId: 'el-2',
        category: AnimationCategory.ENTRANCE,
      });
      useDesignerStore.getState().setTimelinePlayheadTime(0.5);
    });
    rerender(<TimelinePreviewOverlay />);
    advanceFrames(2);

    expect(getByTestId('timeline-preview-overlay-el-2')).toBeTruthy();
    expect(queryByTestId('timeline-preview-overlay-el-1')).toBeNull();
  });

  it('re-positions the overlay when bounds change on successive RAF ticks', () => {
    const movingBounds: ElementPreviewBounds = {
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      rotation: 0,
    };
    const state: MockEngineState = {
      bounds: new Map([['el-1', { ...movingBounds }]]),
      style: new Map([['el-1', { opacity: 1 }]]),
    };
    const { engine } = makeMockEngine(state);
    currentEngine = engine;

    useDesignerStore.getState().openTimeline({
      elementId: 'el-1',
      category: AnimationCategory.ENTRANCE,
    });
    useDesignerStore.getState().setTimelinePlayheadTime(0.25);

    const { getByTestId } = render(<TimelinePreviewOverlay />);
    advanceFrames(2);

    const tileA = getByTestId(
      'timeline-preview-overlay-el-1',
    ) as HTMLDivElement;
    expect(tileA.style.left).toBe('0px');

    // Mutate the engine's bounds and let the RAF loop pick it up.
    state.bounds.set('el-1', {
      left: 250,
      top: 80,
      width: 100,
      height: 100,
      rotation: 30,
    });
    advanceFrames(3);

    const tileB = getByTestId(
      'timeline-preview-overlay-el-1',
    ) as HTMLDivElement;
    expect(tileB.style.left).toBe('250px');
    expect(tileB.style.top).toBe('80px');
    expect(tileB.style.transform).toContain('rotate(30deg)');
  });
});
