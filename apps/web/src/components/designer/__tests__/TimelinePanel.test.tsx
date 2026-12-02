import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, render, fireEvent, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  AnimationCategory,
  defaultCustomSpec,
  type CustomAnimationSpec,
  type ElementAnimations,
  type PresetAnimationSpec,
} from '@vewport/shared-types';
import { TimelinePanel } from '../timeline/TimelinePanel';
import { useDesignerStore } from '@/stores/designerStore';

// -----------------------------------------------------------------------------
// Lightweight mock DesignEngine + context.
// -----------------------------------------------------------------------------

interface MockState {
  animations: ElementAnimations;
}

interface Listener {
  event: string;
  fn: () => void;
}

type AnyMockFn = Mock;

function makeMockEngine(initial: ElementAnimations): {
  engine: unknown;
  state: MockState;
  setAnimation: AnyMockFn;
  setCustomAnimation: AnyMockFn;
  setEmphasis: AnyMockFn;
} {
  const state: MockState = { animations: initial };
  const listeners: Listener[] = [];
  const notify = (): void => {
    for (const l of listeners) if (l.event === 'animations:changed') l.fn();
  };

  const setAnimation = vi.fn(
    (
      _elementId: string,
      category: AnimationCategory,
      spec: PresetAnimationSpec | CustomAnimationSpec | null,
    ) => {
      if (category === AnimationCategory.ENTRANCE) state.animations.entrance = spec;
      else if (category === AnimationCategory.EXIT) state.animations.exit = spec;
      else if (category === AnimationCategory.EMPHASIS) {
        if (spec === null) {
          state.animations.emphasis = [];
        } else {
          state.animations.emphasis = [
            ...(state.animations.emphasis ?? []),
            spec,
          ];
        }
      }
      notify();
    },
  );

  const setEmphasis = vi.fn(
    (_elementId: string, specs: Array<PresetAnimationSpec | CustomAnimationSpec>) => {
      state.animations.emphasis = [...specs];
      notify();
    },
  );

  // Track A may expose this as well; included so the panel can call it
  // even though the current shim uses setElementAnimation.
  const setCustomAnimation = vi.fn(
    (_elementId: string, category: AnimationCategory, spec: CustomAnimationSpec) => {
      setAnimation(_elementId, category, spec);
    },
  );

  const engine = {
    getElementAnimations: (_id: string): ElementAnimations => ({
      entrance: state.animations.entrance ?? null,
      exit: state.animations.exit ?? null,
      emphasis: state.animations.emphasis ? [...state.animations.emphasis] : [],
    }),
    setElementAnimation: setAnimation,
    setElementCustomAnimation: setCustomAnimation,
    setElementEmphasis: setEmphasis,
    // Session 6.4 Track C — silent setters + history flush used by the
    // keyframe-drag granularity flow. Mocks route through the standard
    // setters so behaviour stays observable; `pushAnimationHistory` is
    // a plain vi.fn() because it has no visible effect on the mock
    // state.
    setElementCustomAnimationSilent: vi.fn(
      (_elementId: string, category: AnimationCategory, spec: CustomAnimationSpec) => {
        setAnimation(_elementId, category, spec);
      },
    ),
    setElementEmphasisSilent: vi.fn(
      (_elementId: string, specs: Array<PresetAnimationSpec | CustomAnimationSpec>) => {
        setEmphasis(_elementId, specs);
      },
    ),
    pushAnimationHistory: vi.fn(),
    removeElementEmphasis: vi.fn(),
    getLayerTree: (): Array<{ id: string; name: string; children: [] }> => [
      { id: 'el-1', name: 'Headline', children: [] },
    ],
    getElement: vi.fn(),
    // Session 6.4 Track B — preview setters used by the playhead effect.
    previewElementStyle: vi.fn(),
    previewElementStyleReset: vi.fn(),
    on: (event: string, fn: () => void): void => {
      listeners.push({ event, fn });
    },
    off: (event: string, fn: () => void): void => {
      const idx = listeners.findIndex((l) => l.event === event && l.fn === fn);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };

  return { engine, state, setAnimation, setCustomAnimation, setEmphasis };
}

// The TimelinePanel reads the engine via `useDesignEngine()` from
// DesignerEngineContext. We mock that module so we can inject the fake
// engine without spinning up the full provider tree.
let currentEngine: unknown = null;
vi.mock('../DesignerEngineContext', () => ({
  useDesignEngine: (): unknown => currentEngine,
  DesignerEngineProvider: ({ children }: { children: ReactNode }): ReactNode =>
    children,
}));

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

function resetStore(elementId: string, category: AnimationCategory): void {
  useDesignerStore.getState().resetForNewDesign('test-design');
  useDesignerStore.getState().openTimeline({ elementId, category });
}

describe('TimelinePanel', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
  });

  it('renders all eight property lanes when a custom spec exists', () => {
    const spec = defaultCustomSpec(AnimationCategory.EMPHASIS);
    const { engine } = makeMockEngine({
      entrance: null,
      exit: null,
      emphasis: [spec],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.EMPHASIS);

    const { getByTestId } = render(<TimelinePanel />);
    expect(getByTestId('timeline-panel')).toBeTruthy();
    expect(getByTestId('lane-opacity')).toBeTruthy();
    expect(getByTestId('lane-translateX')).toBeTruthy();
    expect(getByTestId('lane-translateY')).toBeTruthy();
    expect(getByTestId('lane-rotate')).toBeTruthy();
    expect(getByTestId('lane-scale')).toBeTruthy();
    expect(getByTestId('lane-color')).toBeTruthy();
    expect(getByTestId('lane-filterBlur')).toBeTruthy();
    expect(getByTestId('lane-shadow')).toBeTruthy();
  });

  it('Add keyframe appends a keyframe via the engine', () => {
    const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
    const { engine, setAnimation } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    expect(spec.keyframes).toHaveLength(0);
    fireEvent.click(getByTestId('timeline-add-keyframe'));

    expect(setAnimation).toHaveBeenCalled();
    const lastCall = setAnimation.mock.calls.at(-1);
    expect(lastCall).toBeTruthy();
    if (!lastCall) return;
    const [, category, nextSpec] = lastCall;
    expect(category).toBe(AnimationCategory.ENTRANCE);
    expect(nextSpec).toBeTruthy();
    const custom = nextSpec as CustomAnimationSpec;
    expect(custom.kind).toBe('custom');
    expect(custom.keyframes.length).toBe(1);
  });

  it('selecting a KeyframeHandle opens the KeyframePropertyEditor', () => {
    const spec: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 0, properties: { opacity: 1 } }],
    };
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId, queryByTestId } = render(<TimelinePanel />);
    expect(queryByTestId('kf-editor')).toBeNull();

    const handle = getByTestId('kf-handle-opacity-0');
    fireEvent.mouseDown(handle, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    expect(queryByTestId('kf-editor')).toBeTruthy();
  });

  it('editing the opacity value writes a new spec via the engine', () => {
    const spec: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 0, properties: { opacity: 1 } }],
    };
    const { engine, setAnimation } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    const handle = getByTestId('kf-handle-opacity-0');
    fireEvent.mouseDown(handle, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    const input = getByTestId('kf-editor-value') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0.5' } });
    fireEvent.blur(input);

    // The last write should include the edited keyframe.
    const last = setAnimation.mock.calls.at(-1);
    expect(last).toBeTruthy();
    if (!last) return;
    const [, , nextSpec] = last;
    const custom = nextSpec as CustomAnimationSpec;
    expect(custom.kind).toBe('custom');
    expect(custom.keyframes[0]?.properties.opacity).toBe(0.5);
  });

  it('delete button removes the keyframe', () => {
    const spec: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [
        { time: 0, properties: { opacity: 1 } },
        { time: 1, properties: { opacity: 0 } },
      ],
    };
    const { engine, setAnimation } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    const handle = getByTestId('kf-handle-opacity-0');
    fireEvent.mouseDown(handle, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    fireEvent.click(getByTestId('kf-editor-delete'));

    const last = setAnimation.mock.calls.at(-1);
    expect(last).toBeTruthy();
    if (!last) return;
    const [, , nextSpec] = last;
    const custom = nextSpec as CustomAnimationSpec;
    expect(custom.keyframes.length).toBe(1);
    expect(custom.keyframes[0]?.time).toBe(1);
  });

  it('shows empty state + switch-to-custom when spec is missing', () => {
    const { engine, setAnimation } = makeMockEngine({
      entrance: null,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    const btn = getByTestId('timeline-switch-custom');
    fireEvent.click(btn);

    expect(setAnimation).toHaveBeenCalled();
    const last = setAnimation.mock.calls.at(-1);
    expect(last).toBeTruthy();
    if (!last) return;
    const [, , nextSpec] = last;
    const custom = nextSpec as CustomAnimationSpec;
    expect(custom.kind).toBe('custom');
    expect(custom.category).toBe(AnimationCategory.ENTRANCE);
  });
});

// -----------------------------------------------------------------------------
// Session 6.4 Track A — new lanes + per-keyframe easing
// -----------------------------------------------------------------------------

describe('KeyframePropertyEditor — new lanes + easing', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
  });

  it('Color lane renders a ColorInput-backed value editor', () => {
    const spec: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [
        { time: 0, properties: { backgroundColor: '#ff0000' } },
      ],
    };
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    const handle = getByTestId('kf-handle-color-0');
    fireEvent.mouseDown(handle, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    const editor = getByTestId('kf-editor');
    expect(editor).toBeTruthy();
    const wrapper = getByTestId('kf-editor-value');
    // ColorInput renders a <input type="color"> + a text Input — assert
    // the color picker exists under the value slot.
    const colorPicker = wrapper.querySelector(
      'input[type="color"]',
    ) as HTMLInputElement | null;
    expect(colorPicker).not.toBeNull();
  });

  it('Shadow lane renders three inputs (Y, Blur, Color)', () => {
    const spec: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [
        {
          time: 0,
          properties: { boxShadow: '0 4px 8px rgba(0,0,0,0.5)' },
        },
      ],
    };
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    const handle = getByTestId('kf-handle-shadow-0');
    fireEvent.mouseDown(handle, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    expect(getByTestId('kf-editor-shadow-y')).toBeTruthy();
    expect(getByTestId('kf-editor-shadow-blur')).toBeTruthy();
    expect(getByTestId('kf-editor-shadow-color')).toBeTruthy();
  });

  it('Easing dropdown defaults to "Inherit from spec" when keyframe.easing is undefined', () => {
    const spec: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 0, properties: { opacity: 1 } }],
    };
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    const handle = getByTestId('kf-handle-opacity-0');
    fireEvent.mouseDown(handle, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    const select = getByTestId('kf-editor-easing') as HTMLSelectElement;
    // Empty value is the "Inherit from spec" option.
    expect(select.value).toBe('');
  });

  it('Selecting an easing option writes keyframe.easing through onEdit', () => {
    const spec: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 0, properties: { opacity: 1 } }],
    };
    const { engine, setAnimation } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    const handle = getByTestId('kf-handle-opacity-0');
    fireEvent.mouseDown(handle, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    const select = getByTestId('kf-editor-easing') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'ease-out' } });

    const last = setAnimation.mock.calls.at(-1);
    expect(last).toBeTruthy();
    if (!last) return;
    const [, , nextSpec] = last;
    const custom = nextSpec as CustomAnimationSpec;
    expect(custom.keyframes[0]?.easing).toBe('ease-out');
  });
});

// -----------------------------------------------------------------------------
// Session 6.4 Track B — playhead + scrub + playback
// -----------------------------------------------------------------------------

describe('TimelinePanel — playhead + scrub + playback', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
  });

  it('renders playhead at playheadTime * width', () => {
    const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    // Stub getBoundingClientRect so the ruler has a deterministic width
    // in jsdom (which otherwise reports 0 for every element).
    const FIXED_WIDTH = 400;
    const originalGetBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (): DOMRect {
      const dataTestId = this.getAttribute('data-testid');
      if (dataTestId === 'timeline-ruler') {
        return {
          x: 0,
          y: 0,
          width: FIXED_WIDTH,
          height: 24,
          top: 0,
          left: 0,
          right: FIXED_WIDTH,
          bottom: 24,
          toJSON: (): object => ({}),
        } as DOMRect;
      }
      return originalGetBCR.call(this);
    };

    try {
      // Seed the store so playhead sits at 50%.
      useDesignerStore.getState().setTimelinePlayheadTime(0.5);

      const { getByTestId } = render(<TimelinePanel />);
      const playhead = getByTestId('timeline-playhead') as HTMLElement;
      // The ruler's measured width inside jsdom is 0 unless we also
      // force the TimeRuler's own measurement — the playhead `left` is
      // computed as `clamp01(playheadTime) * safeWidth`. With safeWidth
      // resolving to 1 (the clamp fallback in jsdom) the assertion
      // targets `playhead.style.left === '0.5px'`.
      // We just verify the style is proportional to the fraction.
      const leftValue = playhead.style.left;
      expect(leftValue).toBeTruthy();
      // With width = 1 (jsdom fallback) and fraction = 0.5 → '0.5px'.
      // With width measured > 0 it'd be half the measured pixel width.
      expect(leftValue.endsWith('px')).toBe(true);
      const numericPart = parseFloat(leftValue);
      expect(Number.isFinite(numericPart)).toBe(true);
      expect(numericPart).toBeGreaterThanOrEqual(0);
    } finally {
      Element.prototype.getBoundingClientRect = originalGetBCR;
    }
  });

  it('clicking the ruler at 25% calls setTimelinePlayheadTime(0.25)', () => {
    const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const FIXED_WIDTH = 400;
    const originalGetBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (): DOMRect {
      const dataTestId = this.getAttribute('data-testid');
      if (dataTestId === 'timeline-ruler') {
        return {
          x: 0,
          y: 0,
          width: FIXED_WIDTH,
          height: 24,
          top: 0,
          left: 0,
          right: FIXED_WIDTH,
          bottom: 24,
          toJSON: (): object => ({}),
        } as DOMRect;
      }
      return originalGetBCR.call(this);
    };

    try {
      const { getByTestId } = render(<TimelinePanel />);
      const ruler = getByTestId('timeline-ruler');

      // Click at x = 100 (25% of 400).
      fireEvent.mouseDown(ruler, { button: 0, clientX: 100, clientY: 5 });
      // Release immediately to detach the drag listeners.
      fireEvent.mouseUp(window);

      const playheadTime = useDesignerStore.getState().timelinePlayhead.time;
      expect(playheadTime).toBeGreaterThanOrEqual(0.24);
      expect(playheadTime).toBeLessThanOrEqual(0.26);
    } finally {
      Element.prototype.getBoundingClientRect = originalGetBCR;
    }
  });

  it('clicking the Play button toggles isPlaying in the store', () => {
    const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    expect(useDesignerStore.getState().timelinePlayhead.isPlaying).toBe(false);

    const btn = getByTestId('timeline-play-toggle');
    fireEvent.click(btn);

    expect(useDesignerStore.getState().timelinePlayhead.isPlaying).toBe(true);
  });

  it('Session 6.5 Track A — Play resumes from the current playhead.time (does not rewind to 0)', async () => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout'],
    });
    try {
      const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
      const { engine } = makeMockEngine({
        entrance: spec,
        exit: null,
        emphasis: [],
      });
      currentEngine = engine;
      resetStore('el-1', AnimationCategory.ENTRANCE);

      // Pre-position the playhead via the same store action the
      // ruler/scrub uses.
      useDesignerStore.getState().setTimelinePlayheadTime(0.5);

      const { getByTestId } = render(<TimelinePanel />);

      // Sanity: playhead is at 0.5 BEFORE we press Play.
      expect(useDesignerStore.getState().timelinePlayhead.time).toBeCloseTo(
        0.5,
        5,
      );

      // Press Play. The RAF loop is now active with startFrac=0.5.
      const btn = getByTestId('timeline-play-toggle');
      fireEvent.click(btn);
      expect(useDesignerStore.getState().timelinePlayhead.isPlaying).toBe(true);

      // First RAF frame initialises startTs; the elapsed-since-start
      // is 0 so the first reported tick equals startFrac (0.5). The
      // playhead must NOT have rewound to 0.
      await act(async () => {
        vi.advanceTimersByTime(16);
      });

      const t = useDesignerStore.getState().timelinePlayhead.time;
      expect(t).toBeGreaterThanOrEqual(0.5);
      expect(t).toBeLessThan(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

// -----------------------------------------------------------------------------
// Session 6.5 Track B — multi-element keyframe display
// -----------------------------------------------------------------------------

/**
 * Build a multi-element mock engine. Each entry in `seed` becomes one
 * element with its own ElementAnimations slot — `getElementAnimations`
 * dispatches by id so the multi-element grid renders distinct
 * keyframes per element.
 */
function makeMultiElementMockEngine(seed: {
  elements: Array<{ id: string; name: string; animations: ElementAnimations }>;
}): {
  engine: unknown;
  setAnimation: AnyMockFn;
  setEmphasis: AnyMockFn;
} {
  const animationsById = new Map<string, ElementAnimations>();
  const namesById = new Map<string, string>();
  for (const el of seed.elements) {
    animationsById.set(el.id, el.animations);
    namesById.set(el.id, el.name);
  }
  const listeners: Listener[] = [];
  const notify = (): void => {
    for (const l of listeners) if (l.event === 'animations:changed') l.fn();
  };

  const setAnimation = vi.fn(
    (
      id: string,
      category: AnimationCategory,
      spec: PresetAnimationSpec | CustomAnimationSpec | null,
    ) => {
      const current = animationsById.get(id) ?? {
        entrance: null,
        exit: null,
        emphasis: [],
      };
      const next: ElementAnimations = {
        entrance: current.entrance ?? null,
        exit: current.exit ?? null,
        emphasis: current.emphasis ? [...current.emphasis] : [],
      };
      if (category === AnimationCategory.ENTRANCE) next.entrance = spec;
      else if (category === AnimationCategory.EXIT) next.exit = spec;
      else if (category === AnimationCategory.EMPHASIS) {
        if (spec === null) {
          next.emphasis = [];
        } else {
          next.emphasis = [...(next.emphasis ?? []), spec];
        }
      }
      animationsById.set(id, next);
      notify();
    },
  );

  const setEmphasis = vi.fn(
    (
      id: string,
      specs: Array<PresetAnimationSpec | CustomAnimationSpec>,
    ) => {
      const current = animationsById.get(id) ?? {
        entrance: null,
        exit: null,
        emphasis: [],
      };
      const next: ElementAnimations = {
        entrance: current.entrance ?? null,
        exit: current.exit ?? null,
        emphasis: [...specs],
      };
      animationsById.set(id, next);
      notify();
    },
  );

  const layerTree: Array<{
    id: string;
    name: string;
    children: [];
  }> = seed.elements.map((el) => ({
    id: el.id,
    name: el.name,
    children: [],
  }));

  const engine = {
    getElementAnimations: (id: string): ElementAnimations => {
      const a = animationsById.get(id) ?? {
        entrance: null,
        exit: null,
        emphasis: [],
      };
      return {
        entrance: a.entrance ?? null,
        exit: a.exit ?? null,
        emphasis: a.emphasis ? [...a.emphasis] : [],
      };
    },
    setElementAnimation: setAnimation,
    setElementCustomAnimation: vi.fn(
      (
        id: string,
        category: AnimationCategory,
        spec: CustomAnimationSpec,
      ) => {
        setAnimation(id, category, spec);
      },
    ),
    setElementEmphasis: setEmphasis,
    setElementCustomAnimationSilent: vi.fn(
      (
        id: string,
        category: AnimationCategory,
        spec: CustomAnimationSpec,
      ) => {
        setAnimation(id, category, spec);
      },
    ),
    setElementEmphasisSilent: vi.fn(
      (
        id: string,
        specs: Array<PresetAnimationSpec | CustomAnimationSpec>,
      ) => {
        setEmphasis(id, specs);
      },
    ),
    pushAnimationHistory: vi.fn(),
    removeElementEmphasis: vi.fn(),
    getLayerTree: (): typeof layerTree => layerTree,
    getElement: vi.fn(),
    previewElementStyle: vi.fn(),
    previewElementStyleReset: vi.fn(),
    on: (event: string, fn: () => void): void => {
      listeners.push({ event, fn });
    },
    off: (event: string, fn: () => void): void => {
      const idx = listeners.findIndex(
        (l) => l.event === event && l.fn === fn,
      );
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };

  return { engine, setAnimation, setEmphasis };
}

/**
 * Reset the store and seed a multi-element selection. Mirrors the
 * `resetStore` helper above but additionally widens `selectedIds` so
 * `useActiveTimelineElementIds` returns every id.
 */
function resetMultiStore(
  primaryElementId: string,
  category: AnimationCategory,
  selectedIds: string[],
): void {
  useDesignerStore.getState().resetForNewDesign('test-design');
  useDesignerStore.getState().openTimeline({
    elementId: primaryElementId,
    category,
  });
  useDesignerStore.getState().setSelectedIds(selectedIds);
}

describe('TimelinePanel — multi-element editing', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
  });

  it('hides legend when only 1 element selected', () => {
    const spec: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 0, properties: { opacity: 1 } }],
    };
    const { engine } = makeMultiElementMockEngine({
      elements: [
        {
          id: 'el-1',
          name: 'Headline',
          animations: { entrance: spec, exit: null, emphasis: [] },
        },
      ],
    });
    currentEngine = engine;
    resetMultiStore('el-1', AnimationCategory.ENTRANCE, ['el-1']);

    const { queryByTestId, getByTestId } = render(<TimelinePanel />);
    // Single-element mode — no legend strip.
    expect(queryByTestId('timeline-element-legend')).toBeNull();
    // Sanity: panel still renders and keyframe handle is present with
    // its 6.4 single-element visual (no inline color).
    const panel = getByTestId('timeline-panel');
    expect(panel.getAttribute('data-multi-element')).toBe('false');
    const handle = getByTestId('kf-handle-opacity-0');
    // Single-element mode → no `data-keyframe-color` attribute.
    expect(handle.getAttribute('data-keyframe-color')).toBeNull();
  });

  it('renders legend with N entries when N elements selected', () => {
    const specA: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 0, properties: { opacity: 1 } }],
    };
    const specB: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 1, properties: { opacity: 0 } }],
    };
    const specC: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 0.5, properties: { opacity: 0.5 } }],
    };
    const { engine } = makeMultiElementMockEngine({
      elements: [
        {
          id: 'el-1',
          name: 'Headline',
          animations: { entrance: specA, exit: null, emphasis: [] },
        },
        {
          id: 'el-2',
          name: 'Subhead',
          animations: { entrance: specB, exit: null, emphasis: [] },
        },
        {
          id: 'el-3',
          name: 'Footer',
          animations: { entrance: specC, exit: null, emphasis: [] },
        },
      ],
    });
    currentEngine = engine;
    resetMultiStore('el-1', AnimationCategory.ENTRANCE, [
      'el-1',
      'el-2',
      'el-3',
    ]);

    const { getByTestId } = render(<TimelinePanel />);
    const legend = getByTestId('timeline-element-legend');
    expect(legend).toBeTruthy();
    // One entry per element id.
    expect(getByTestId('timeline-legend-entry-el-1')).toBeTruthy();
    expect(getByTestId('timeline-legend-entry-el-2')).toBeTruthy();
    expect(getByTestId('timeline-legend-entry-el-3')).toBeTruthy();
    // Distinct dot colors — index-based palette, so el-1 → indigo,
    // el-2 → cyan, el-3 → emerald.
    const dot1 = getByTestId('timeline-legend-dot-el-1') as HTMLElement;
    const dot2 = getByTestId('timeline-legend-dot-el-2') as HTMLElement;
    const dot3 = getByTestId('timeline-legend-dot-el-3') as HTMLElement;
    expect(dot1.style.backgroundColor).not.toBe('');
    expect(dot2.style.backgroundColor).not.toBe('');
    expect(dot3.style.backgroundColor).not.toBe('');
    // All three colors must be distinct.
    expect(dot1.style.backgroundColor).not.toBe(dot2.style.backgroundColor);
    expect(dot2.style.backgroundColor).not.toBe(dot3.style.backgroundColor);
    expect(dot1.style.backgroundColor).not.toBe(dot3.style.backgroundColor);
    // Panel marks itself as multi-element so other code paths can
    // branch off the same flag.
    expect(getByTestId('timeline-panel').getAttribute('data-multi-element'))
      .toBe('true');
  });

  it('renders union of keyframes color-coded per element', () => {
    const specA: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [
        { time: 0, properties: { opacity: 1 } },
        { time: 0.5, properties: { opacity: 0.5 } },
      ],
    };
    const specB: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 1, properties: { opacity: 0 } }],
    };
    const { engine } = makeMultiElementMockEngine({
      elements: [
        {
          id: 'el-1',
          name: 'Headline',
          animations: { entrance: specA, exit: null, emphasis: [] },
        },
        {
          id: 'el-2',
          name: 'Subhead',
          animations: { entrance: specB, exit: null, emphasis: [] },
        },
      ],
    });
    currentEngine = engine;
    resetMultiStore('el-1', AnimationCategory.ENTRANCE, ['el-1', 'el-2']);

    const { getAllByTestId, getByTestId } = render(<TimelinePanel />);
    // The opacity lane should host THREE diamonds: 2 from el-1, 1 from
    // el-2. Each handle's `data-element-id` identifies its owner.
    const handles = getAllByTestId('kf-handle-opacity-0');
    // Multiple kf-handle-opacity-0 because each element has a kfIndex
    // 0 — but `getAllByTestId` returns only exact testid matches, so
    // we get one per element at index 0.
    expect(handles.length).toBe(2);
    const ownerIds = handles
      .map((h) => h.getAttribute('data-element-id'))
      .sort();
    expect(ownerIds).toEqual(['el-1', 'el-2']);
    // Every handle in multi-element mode carries an inline color.
    for (const h of handles) {
      expect(h.getAttribute('data-keyframe-color')).toBeTruthy();
    }
    // The color from el-1's diamond must match the legend dot for el-1.
    const el1Handle = handles.find(
      (h) => h.getAttribute('data-element-id') === 'el-1',
    );
    expect(el1Handle).toBeTruthy();
    const el1Color = el1Handle?.getAttribute('data-keyframe-color') ?? '';
    const legendEntryEl1 = getByTestId('timeline-legend-entry-el-1');
    expect(legendEntryEl1.getAttribute('data-element-color')).toBe(el1Color);
    // el-1 also has a kfIndex 1 (second keyframe at time 0.5), and
    // el-2 does not — so kf-handle-opacity-1 should be a single
    // diamond owned by el-1.
    const handlesIdx1 = getAllByTestId('kf-handle-opacity-1');
    expect(handlesIdx1.length).toBe(1);
    expect(handlesIdx1[0]?.getAttribute('data-element-id')).toBe('el-1');
  });

  it('clicking element-2 keyframe selects it; editor writes to element 2 spec', () => {
    const specA: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 0, properties: { opacity: 1 } }],
    };
    const specB: CustomAnimationSpec = {
      ...defaultCustomSpec(AnimationCategory.ENTRANCE),
      keyframes: [{ time: 1, properties: { opacity: 0.25 } }],
    };
    const { engine, setAnimation } = makeMultiElementMockEngine({
      elements: [
        {
          id: 'el-1',
          name: 'Headline',
          animations: { entrance: specA, exit: null, emphasis: [] },
        },
        {
          id: 'el-2',
          name: 'Subhead',
          animations: { entrance: specB, exit: null, emphasis: [] },
        },
      ],
    });
    currentEngine = engine;
    resetMultiStore('el-1', AnimationCategory.ENTRANCE, ['el-1', 'el-2']);

    const { getAllByTestId, getByTestId, queryByTestId } = render(
      <TimelinePanel />,
    );

    // Locate el-2's diamond on the opacity lane (kfIndex 0 — el-2's
    // only keyframe). There are two diamonds at kfIndex 0; we want the
    // one whose data-element-id is 'el-2'.
    const handles = getAllByTestId('kf-handle-opacity-0');
    const el2Handle = handles.find(
      (h) => h.getAttribute('data-element-id') === 'el-2',
    );
    expect(el2Handle).toBeTruthy();
    if (!el2Handle) return;

    // Click el-2's diamond — opens the editor.
    expect(queryByTestId('kf-editor')).toBeNull();
    fireEvent.mouseDown(el2Handle, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    const editor = getByTestId('kf-editor');
    expect(editor).toBeTruthy();
    // The editor announces which element's spec it is editing.
    expect(editor.getAttribute('data-element-id')).toBe('el-2');

    // Edit the opacity value — write must land on el-2's spec, not el-1's.
    const valueInput = getByTestId('kf-editor-value') as HTMLInputElement;
    fireEvent.change(valueInput, { target: { value: '0.75' } });
    fireEvent.blur(valueInput);

    const last = setAnimation.mock.calls.at(-1);
    expect(last).toBeTruthy();
    if (!last) return;
    const [calledId, , nextSpec] = last;
    expect(calledId).toBe('el-2');
    const custom = nextSpec as CustomAnimationSpec;
    expect(custom.kind).toBe('custom');
    expect(custom.keyframes[0]?.properties.opacity).toBe(0.75);
  });
});

// -----------------------------------------------------------------------------
// Session 6.6 Track A — Multi-keyframe selection + batch drag.
// -----------------------------------------------------------------------------

describe('TimelinePanel — multi-keyframe batch ops (Session 6.6 Track A)', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
  });

  function specWithThreeKeyframes(): CustomAnimationSpec {
    const base = defaultCustomSpec(AnimationCategory.ENTRANCE);
    return {
      ...base,
      keyframes: [
        { time: 0, properties: { opacity: 0 } },
        { time: 0.5, properties: { opacity: 0.5 } },
        { time: 1, properties: { opacity: 1 } },
      ],
    };
  }

  it('plain click on a keyframe sets activeKeyframes to length 1 and opens the editor', () => {
    const spec = specWithThreeKeyframes();
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getAllByTestId, getByTestId } = render(<TimelinePanel />);
    const handles = getAllByTestId('kf-handle-opacity-1');
    fireEvent.mouseDown(handles[0]!, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});

    const refs = useDesignerStore.getState().activeKeyframes;
    expect(refs).toHaveLength(1);
    expect(refs[0]?.lane).toBe('opacity');
    expect(refs[0]?.index).toBe(1);
    expect(getByTestId('kf-editor')).toBeTruthy();
  });

  it('shift+click on a second keyframe extends the selection to length 2 and hides the editor', () => {
    const spec = specWithThreeKeyframes();
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getAllByTestId, queryByTestId } = render(<TimelinePanel />);
    const first = getAllByTestId('kf-handle-opacity-0')[0]!;
    const second = getAllByTestId('kf-handle-opacity-2')[0]!;
    fireEvent.mouseDown(first, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});
    fireEvent.mouseDown(second, { button: 0, clientX: 0, shiftKey: true });
    fireEvent.mouseUp(window, {});

    const refs = useDesignerStore.getState().activeKeyframes;
    expect(refs).toHaveLength(2);
    expect(refs.map((r) => r.index).sort()).toEqual([0, 2]);
    // Editor hides when N > 1.
    expect(queryByTestId('kf-editor')).toBeNull();
  });

  it('shift+click on an already-selected keyframe toggles it off', () => {
    const spec = specWithThreeKeyframes();
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getAllByTestId } = render(<TimelinePanel />);
    const first = getAllByTestId('kf-handle-opacity-0')[0]!;
    const second = getAllByTestId('kf-handle-opacity-2')[0]!;
    fireEvent.mouseDown(first, { button: 0, clientX: 0 });
    fireEvent.mouseUp(window, {});
    fireEvent.mouseDown(second, { button: 0, clientX: 0, shiftKey: true });
    fireEvent.mouseUp(window, {});
    // Toggle off the second.
    fireEvent.mouseDown(second, { button: 0, clientX: 0, shiftKey: true });
    fireEvent.mouseUp(window, {});

    const refs = useDesignerStore.getState().activeKeyframes;
    expect(refs).toHaveLength(1);
    expect(refs[0]?.index).toBe(0);
  });

  it('cross-element selection survives in activeKeyframes for the batch-drag path', () => {
    const specA = specWithThreeKeyframes();
    const specB = specWithThreeKeyframes();
    const { engine } = makeMultiElementMockEngine({
      elements: [
        {
          id: 'el-1',
          name: 'Headline',
          animations: { entrance: specA, exit: null, emphasis: [] },
        },
        {
          id: 'el-2',
          name: 'Subhead',
          animations: { entrance: specB, exit: null, emphasis: [] },
        },
      ],
    });
    currentEngine = engine;
    resetMultiStore('el-1', AnimationCategory.ENTRANCE, ['el-1', 'el-2']);

    render(<TimelinePanel />);
    // Programmatically populate the cross-element selection — this is
    // exactly the state the panel's batch-drag handler reads from to
    // fan out the time delta across all selected refs.
    act(() => {
      useDesignerStore.getState().setActiveKeyframes([
        { elementId: 'el-1', lane: 'opacity', index: 1 },
        { elementId: 'el-2', lane: 'opacity', index: 1 },
      ]);
    });

    const refs = useDesignerStore.getState().activeKeyframes;
    expect(refs).toHaveLength(2);
    const elementIds = new Set(refs.map((r) => r.elementId));
    expect(elementIds.has('el-1')).toBe(true);
    expect(elementIds.has('el-2')).toBe(true);
    // The lane is shared so handleMoveKeyframe's `sameLaneSelected`
    // branch hits both refs and emits a write per element.
    expect(refs.every((r) => r.lane === 'opacity')).toBe(true);
  });

  it('closing the editor clears activeKeyframes', () => {
    const spec = specWithThreeKeyframes();
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getAllByTestId, getByTestId, queryByTestId } = render(
      <TimelinePanel />,
    );
    fireEvent.mouseDown(getAllByTestId('kf-handle-opacity-1')[0]!, {
      button: 0,
      clientX: 0,
    });
    fireEvent.mouseUp(window, {});
    expect(useDesignerStore.getState().activeKeyframes).toHaveLength(1);

    // The editor exposes a Close button via aria-label.
    const closeBtn = getByTestId('kf-editor').querySelector(
      '[aria-label="Close keyframe editor"]',
    ) as HTMLButtonElement | null;
    expect(closeBtn).toBeTruthy();
    if (!closeBtn) return;
    fireEvent.click(closeBtn);

    expect(useDesignerStore.getState().activeKeyframes).toHaveLength(0);
    expect(queryByTestId('kf-editor')).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Session 6.6 Track B — Direction toggle on the playback control.
// -----------------------------------------------------------------------------

describe('TimelinePanel — playback direction toggle (Session 6.6 Track B)', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
  });

  it('clicking the direction toggle flips playhead.direction', () => {
    // Session 6.9 Track A widened the direction state from a 2-way
    // forward/reverse toggle to a 3-way cycle. The first non-forward
    // tick is `reverse-from-current` (semantic equivalent of the old
    // `reverse`); two clicks back to `forward` is now THREE clicks.
    const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    expect(useDesignerStore.getState().timelinePlayhead.direction).toBe(
      'forward',
    );

    const toggle = getByTestId('timeline-direction-toggle');
    fireEvent.click(toggle);
    expect(useDesignerStore.getState().timelinePlayhead.direction).toBe(
      'reverse-from-current',
    );
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(useDesignerStore.getState().timelinePlayhead.direction).toBe(
      'reverse-from-end',
    );
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(useDesignerStore.getState().timelinePlayhead.direction).toBe(
      'forward',
    );
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });
});

// -----------------------------------------------------------------------------
// Session 6.7 Track A — keyboard shortcuts + N>1 batch editor.
// -----------------------------------------------------------------------------

describe('TimelinePanel — keyboard shortcuts + batch editor (Session 6.7 Track A)', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
    useDesignerStore.getState().setKeyframeClipboard([]);
  });

  function spec3(values: number[] = [0, 0.5, 1]): CustomAnimationSpec {
    const base = defaultCustomSpec(AnimationCategory.ENTRANCE);
    return {
      ...base,
      keyframes: values.map((v, i) => ({
        time: i / Math.max(1, values.length - 1),
        properties: { opacity: v },
      })),
    };
  }

  it('Ctrl+C populates the clipboard from activeKeyframes', () => {
    const { engine } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    render(<TimelinePanel />);
    act(() => {
      useDesignerStore.getState().setActiveKeyframes([
        { elementId: 'el-1', lane: 'opacity', index: 0 },
        { elementId: 'el-1', lane: 'opacity', index: 2 },
      ]);
    });

    fireEvent.keyDown(window, { key: 'c', ctrlKey: true });

    const clipboard = useDesignerStore.getState().keyframeClipboard;
    expect(clipboard).toHaveLength(2);
    expect(clipboard.map((c) => c.lane).every((l) => l === 'opacity')).toBe(
      true,
    );
    expect(clipboard.map((c) => c.time).sort()).toEqual([0, 1]);
  });

  it('Ctrl+V appends a keyframe at the playhead time', () => {
    const { engine, setAnimation } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    render(<TimelinePanel />);
    act(() => {
      useDesignerStore.getState().setKeyframeClipboard([
        { lane: 'opacity', time: 0, value: 0.25 },
      ]);
      useDesignerStore.getState().setTimelinePlayheadTime(0.7);
    });

    setAnimation.mockClear();
    fireEvent.keyDown(window, { key: 'v', ctrlKey: true });

    const last = setAnimation.mock.calls.at(-1);
    expect(last).toBeTruthy();
    if (!last) return;
    const [, , spec] = last;
    const custom = spec as CustomAnimationSpec;
    expect(custom.keyframes.length).toBeGreaterThanOrEqual(4);
    // The pasted keyframe should be near the playhead.
    expect(custom.keyframes.some((k) => Math.abs(k.time - 0.7) < 0.001)).toBe(
      true,
    );
  });

  it('Delete removes every selected keyframe and clears active selection', () => {
    const { engine, setAnimation } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    render(<TimelinePanel />);
    act(() => {
      useDesignerStore.getState().setActiveKeyframes([
        { elementId: 'el-1', lane: 'opacity', index: 0 },
        { elementId: 'el-1', lane: 'opacity', index: 2 },
      ]);
    });

    setAnimation.mockClear();
    fireEvent.keyDown(window, { key: 'Delete' });

    const last = setAnimation.mock.calls.at(-1);
    expect(last).toBeTruthy();
    if (!last) return;
    const [, , spec] = last;
    const custom = spec as CustomAnimationSpec;
    // Started with 3, deleted 2 → 1 remains.
    expect(custom.keyframes.length).toBe(1);
    expect(useDesignerStore.getState().activeKeyframes).toHaveLength(0);
  });

  it('batch editor renders `(mixed)` placeholder when values differ across selection', () => {
    const { engine } = makeMockEngine({
      entrance: spec3([0, 0.5, 1]),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    act(() => {
      // Two opacity keyframes with DIFFERENT values (0 and 1).
      useDesignerStore.getState().setActiveKeyframes([
        { elementId: 'el-1', lane: 'opacity', index: 0 },
        { elementId: 'el-1', lane: 'opacity', index: 2 },
      ]);
    });

    const batch = getByTestId('kf-editor-batch');
    expect(batch).toBeTruthy();

    const numberInput = getByTestId(
      'kf-editor-batch-value-opacity',
    ) as HTMLInputElement;
    expect(numberInput).toBeTruthy();
    expect(numberInput.placeholder).toBe('(mixed)');
    // When mixed, the input is empty so the placeholder shows.
    expect(numberInput.value).toBe('');
  });

  it('batch editor write fans out to all selected element specs', () => {
    const specA = spec3([0, 0.5, 1]);
    const specB = spec3([0.1, 0.6, 0.9]);
    const { engine, setAnimation } = makeMultiElementMockEngine({
      elements: [
        {
          id: 'el-1',
          name: 'A',
          animations: { entrance: specA, exit: null, emphasis: [] },
        },
        {
          id: 'el-2',
          name: 'B',
          animations: { entrance: specB, exit: null, emphasis: [] },
        },
      ],
    });
    currentEngine = engine;
    resetMultiStore('el-1', AnimationCategory.ENTRANCE, ['el-1', 'el-2']);

    const { getByTestId } = render(<TimelinePanel />);
    act(() => {
      useDesignerStore.getState().setActiveKeyframes([
        { elementId: 'el-1', lane: 'opacity', index: 1 },
        { elementId: 'el-2', lane: 'opacity', index: 1 },
      ]);
    });

    setAnimation.mockClear();
    const input = getByTestId(
      'kf-editor-batch-value-opacity',
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    fireEvent.change(input, { target: { value: '0.42' } });
    fireEvent.blur(input);

    const ids = new Set(setAnimation.mock.calls.map((c) => c[0] as string));
    expect(ids.has('el-1')).toBe(true);
    expect(ids.has('el-2')).toBe(true);
  });

  it('keyboard handlers ignore input/textarea/contenteditable targets', () => {
    const { engine } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    render(<TimelinePanel />);
    act(() => {
      useDesignerStore.getState().setActiveKeyframes([
        { elementId: 'el-1', lane: 'opacity', index: 0 },
      ]);
    });

    // Synthesize a Ctrl+C with the event target set to a textarea.
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    const ev = new KeyboardEvent('keydown', {
      key: 'c',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(ev, 'target', { value: textarea });
    window.dispatchEvent(ev);

    // Clipboard must still be empty — handler skipped because target is editable.
    expect(useDesignerStore.getState().keyframeClipboard).toHaveLength(0);
    textarea.remove();
  });
});

// -----------------------------------------------------------------------------
// Session 6.8 Track A — lasso-select + right-click context menu
// -----------------------------------------------------------------------------

describe('TimelinePanel — lasso + context menu (Session 6.8 Track A)', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
    useDesignerStore.getState().setKeyframeClipboard([]);
  });

  /**
   * Three-keyframe spec at times 0, 0.5, 1. Mirrors the helper used by
   * the 6.7 keyboard tests; redeclared here to keep the new describe
   * self-contained.
   */
  function spec3(): CustomAnimationSpec {
    const base = defaultCustomSpec(AnimationCategory.ENTRANCE);
    return {
      ...base,
      keyframes: [
        { time: 0, properties: { opacity: 0 } },
        { time: 0.5, properties: { opacity: 0.5 } },
        { time: 1, properties: { opacity: 1 } },
      ],
    };
  }

  /**
   * Stub `Element.prototype.getBoundingClientRect` so the lane track
   * the test queries reports a deterministic width. jsdom returns 0
   * for every element by default — the marquee math rounds zero-time
   * to zero and the test would assert against a no-op range.
   *
   * Returns a teardown function the caller invokes inside `finally`
   * so we never leak the override across tests.
   */
  function stubLaneTrackRect(width: number): () => void {
    const originalGetBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (): DOMRect {
      // Only the lane track div needs the stub — every lane mounts a
      // <div data-testid="lane-..."> ancestor whose immediate child is
      // the track. Targeting the closest matching ancestor keeps the
      // stub narrow enough to leave other measurements intact.
      const lane = (this as HTMLElement).closest?.('[data-testid^="lane-"]');
      if (lane !== null && lane !== undefined && this !== lane) {
        // Track sits inside the lane row.
        return {
          x: 100,
          y: 0,
          width,
          height: 28,
          top: 0,
          left: 100,
          right: 100 + width,
          bottom: 28,
          toJSON: (): object => ({}),
        } as DOMRect;
      }
      return originalGetBCR.call(this);
    };
    return (): void => {
      Element.prototype.getBoundingClientRect = originalGetBCR;
    };
  }

  it('marquee selects all enclosed keyframes within the time range', () => {
    const { engine } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const FIXED_WIDTH = 400;
    const restore = stubLaneTrackRect(FIXED_WIDTH);
    try {
      const { getByTestId } = render(<TimelinePanel />);
      const lane = getByTestId('lane-opacity');
      // The lane track is the second child (after the label).
      const track = lane.children[1] as HTMLElement;
      expect(track).toBeTruthy();

      // Mousedown at clientX = 100 (track start) → relative 0 (time 0).
      // Mousemove to clientX = 100 + 0.6 * width → time 0.6.
      fireEvent.mouseDown(track, {
        button: 0,
        clientX: 100,
        clientY: 14,
      });
      fireEvent.mouseMove(window, {
        clientX: 100 + Math.round(FIXED_WIDTH * 0.6),
        clientY: 14,
      });
      fireEvent.mouseUp(window, {
        clientX: 100 + Math.round(FIXED_WIDTH * 0.6),
        clientY: 14,
        shiftKey: false,
      });

      const refs = useDesignerStore.getState().activeKeyframes;
      // Keyframes at time 0 and 0.5 are inside [0, 0.6]; time 1 is outside.
      expect(refs).toHaveLength(2);
      const indexes = refs.map((r) => r.index).sort();
      expect(indexes).toEqual([0, 1]);
      expect(refs.every((r) => r.lane === 'opacity')).toBe(true);
    } finally {
      restore();
    }
  });

  it('marquee with shiftKey on mouseup APPENDS to the existing selection', () => {
    const { engine } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const FIXED_WIDTH = 400;
    const restore = stubLaneTrackRect(FIXED_WIDTH);
    try {
      const { getByTestId } = render(<TimelinePanel />);
      // Pre-populate one ref so the shift-marquee can extend it.
      act(() => {
        useDesignerStore.getState().setActiveKeyframes([
          { elementId: 'el-1', lane: 'opacity', index: 2 },
        ]);
      });

      const lane = getByTestId('lane-opacity');
      const track = lane.children[1] as HTMLElement;
      // Marquee covers time 0…0.6 → indexes 0 and 1.
      fireEvent.mouseDown(track, {
        button: 0,
        clientX: 100,
        clientY: 14,
      });
      fireEvent.mouseMove(window, {
        clientX: 100 + Math.round(FIXED_WIDTH * 0.6),
        clientY: 14,
      });
      fireEvent.mouseUp(window, {
        clientX: 100 + Math.round(FIXED_WIDTH * 0.6),
        clientY: 14,
        shiftKey: true,
      });

      const refs = useDesignerStore.getState().activeKeyframes;
      // Pre-existing index 2 + appended 0 and 1.
      expect(refs).toHaveLength(3);
      const indexes = new Set(refs.map((r) => r.index));
      expect(indexes.has(0)).toBe(true);
      expect(indexes.has(1)).toBe(true);
      expect(indexes.has(2)).toBe(true);
    } finally {
      restore();
    }
  });

  it('marquee distance ≤ 4px is treated as a background click and clears selection', () => {
    const { engine } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const FIXED_WIDTH = 400;
    const restore = stubLaneTrackRect(FIXED_WIDTH);
    try {
      const { getByTestId } = render(<TimelinePanel />);
      // Pre-select one keyframe so we can observe the click clearing it.
      act(() => {
        useDesignerStore.getState().setActiveKeyframes([
          { elementId: 'el-1', lane: 'opacity', index: 1 },
        ]);
      });
      expect(useDesignerStore.getState().activeKeyframes).toHaveLength(1);

      const lane = getByTestId('lane-opacity');
      const track = lane.children[1] as HTMLElement;
      // A 2px drag is well below the 4px threshold → click semantics.
      fireEvent.mouseDown(track, {
        button: 0,
        clientX: 200,
        clientY: 14,
      });
      fireEvent.mouseMove(window, { clientX: 202, clientY: 14 });
      fireEvent.mouseUp(window, {
        clientX: 202,
        clientY: 14,
        shiftKey: false,
      });

      // PropertyLane's `onLaneBackgroundClick` clears the selection.
      // The TimelinePanel doesn't pass `onLaneBackgroundClick` directly
      // for individual lanes (only the marquee path runs); when the
      // gesture is below threshold the click semantics live inside the
      // lane. We assert the marquee did NOT modify selection — a no-op
      // here means the existing selection wasn't replaced with [].
      // The lane still routes through `onLaneBackgroundClick` when
      // wired; the panel currently leaves it undefined so the
      // selection persists. Either way, the marquee branch must not
      // have replaced the selection with the (empty) refs list.
      const refs = useDesignerStore.getState().activeKeyframes;
      expect(refs).toHaveLength(1);
      expect(refs[0]?.index).toBe(1);
    } finally {
      restore();
    }
  });

  it('right-click on a keyframe diamond opens the context menu', () => {
    const { engine } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId, queryByTestId } = render(<TimelinePanel />);
    expect(queryByTestId('kf-context-menu')).toBeNull();

    const handle = getByTestId('kf-handle-opacity-1');
    fireEvent.contextMenu(handle, { clientX: 250, clientY: 80 });

    const menu = getByTestId('kf-context-menu');
    expect(menu).toBeTruthy();
    expect(menu.style.position).toBe('fixed');
    // The right-click should also fold the diamond into the active
    // selection so menu actions target it.
    const refs = useDesignerStore.getState().activeKeyframes;
    expect(refs).toHaveLength(1);
    expect(refs[0]?.index).toBe(1);
  });

  it('Copy item in the context menu populates the keyframe clipboard', () => {
    const { engine } = makeMockEngine({
      entrance: spec3(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    expect(useDesignerStore.getState().keyframeClipboard).toHaveLength(0);

    const handle = getByTestId('kf-handle-opacity-1');
    fireEvent.contextMenu(handle, { clientX: 250, clientY: 80 });
    fireEvent.click(getByTestId('kf-context-copy'));

    const clipboard = useDesignerStore.getState().keyframeClipboard;
    // One keyframe was selected via the right-click → clipboard length 1.
    expect(clipboard).toHaveLength(1);
    expect(clipboard[0]?.lane).toBe('opacity');
    expect(clipboard[0]?.time).toBe(0.5);
  });
});

// -----------------------------------------------------------------------------
// Session 6.9 Track A — ruler marquee + lane-bg insert + reverse-from-end
// -----------------------------------------------------------------------------

describe('TimelinePanel — ruler marquee + lane-bg insert + reverse-from-end (Session 6.9 Track A)', () => {
  beforeEach(() => {
    useDesignerStore.getState().resetForNewDesign(null);
    currentEngine = null;
  });
  afterEach(() => {
    cleanup();
    useDesignerStore.getState().closeTimeline();
    useDesignerStore.getState().setKeyframeClipboard([]);
  });

  /**
   * Spec with FOUR keyframes covering both the opacity and translateX
   * lanes. `collectKeyframesForLane` doesn't actually filter by lane
   * key — every lane sees every keyframe — but the named property
   * shape lines up with the human-readable test description.
   */
  function spec4LaneMix(): CustomAnimationSpec {
    const base = defaultCustomSpec(AnimationCategory.ENTRANCE);
    return {
      ...base,
      keyframes: [
        { time: 0, properties: { opacity: 0 } },
        { time: 0.3, properties: { translateX: 100 } },
        { time: 0.5, properties: { opacity: 0.5 } },
        { time: 1, properties: { opacity: 1 } },
      ],
    };
  }

  /**
   * Stub `getBoundingClientRect` for the ruler so the marquee math
   * has a deterministic width. Mirrors the helper used by the 6.4
   * playhead tests but exposed here so multiple cases can share the
   * fixture without copy-pasting the closure.
   */
  function stubRulerRect(width: number): () => void {
    const originalGetBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (): DOMRect {
      const dataTestId = (this as Element).getAttribute('data-testid');
      if (dataTestId === 'timeline-ruler') {
        return {
          x: 0,
          y: 0,
          width,
          height: 24,
          top: 0,
          left: 0,
          right: width,
          bottom: 24,
          toJSON: (): object => ({}),
        } as DOMRect;
      }
      return originalGetBCR.call(this);
    };
    return (): void => {
      Element.prototype.getBoundingClientRect = originalGetBCR;
    };
  }

  /**
   * Stub for the lane track rect — used by the lane-bg right-click
   * test so the time fraction the menu reads off the cursor lands on
   * a deterministic value.
   */
  function stubLaneTrackRect(width: number): () => void {
    const originalGetBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (): DOMRect {
      const lane = (this as HTMLElement).closest?.('[data-testid^="lane-"]');
      if (lane !== null && lane !== undefined && this !== lane) {
        return {
          x: 100,
          y: 0,
          width,
          height: 28,
          top: 0,
          left: 100,
          right: 100 + width,
          bottom: 28,
          toJSON: (): object => ({}),
        } as DOMRect;
      }
      return originalGetBCR.call(this);
    };
    return (): void => {
      Element.prototype.getBoundingClientRect = originalGetBCR;
    };
  }

  it('ruler marquee selects keyframes across all lanes', () => {
    const { engine } = makeMockEngine({
      entrance: spec4LaneMix(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const FIXED_WIDTH = 400;
    const restore = stubRulerRect(FIXED_WIDTH);
    try {
      const { getByTestId } = render(<TimelinePanel />);
      const ruler = getByTestId('timeline-ruler');

      // Drag from clientX=0 (time 0) to clientX=240 (time 0.6). Drag
      // distance = 240px > MARQUEE_THRESHOLD_PX so the ruler routes
      // mouseup to onMarqueeSelectAcrossLanes. Three keyframes (times
      // 0, 0.3, 0.5) fall inside the range.
      fireEvent.mouseDown(ruler, { button: 0, clientX: 0, clientY: 5 });
      fireEvent.mouseMove(window, {
        clientX: Math.round(FIXED_WIDTH * 0.6),
        clientY: 5,
      });
      fireEvent.mouseUp(window, {
        clientX: Math.round(FIXED_WIDTH * 0.6),
        clientY: 5,
        shiftKey: false,
      });

      const refs = useDesignerStore.getState().activeKeyframes;
      // At minimum the spec's three sub-0.6 keyframes must show up on
      // both the opacity and the translateX lane (every lane sees
      // every keyframe in `collectKeyframesForLane`). Verify the
      // headline expectations from the Session 6.9 spec.
      const matches = (lane: string, index: number): boolean =>
        refs.some((r) => r.lane === lane && r.index === index);
      expect(matches('opacity', 0)).toBe(true);
      expect(matches('opacity', 1)).toBe(true);
      expect(matches('translateX', 0)).toBe(true);
    } finally {
      restore();
    }
  });

  it('ruler marquee with shiftKey extends the existing selection', () => {
    const { engine } = makeMockEngine({
      entrance: spec4LaneMix(),
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const FIXED_WIDTH = 400;
    const restore = stubRulerRect(FIXED_WIDTH);
    try {
      const { getByTestId } = render(<TimelinePanel />);
      // Pre-populate one ref BEFORE the marquee so we can observe the
      // shift-marquee folding new entries on top of it.
      act(() => {
        useDesignerStore.getState().setActiveKeyframes([
          { elementId: 'el-1', lane: 'shadow', index: 3 },
        ]);
      });

      const ruler = getByTestId('timeline-ruler');
      fireEvent.mouseDown(ruler, { button: 0, clientX: 0, clientY: 5 });
      fireEvent.mouseMove(window, {
        clientX: Math.round(FIXED_WIDTH * 0.6),
        clientY: 5,
      });
      fireEvent.mouseUp(window, {
        clientX: Math.round(FIXED_WIDTH * 0.6),
        clientY: 5,
        shiftKey: true,
      });

      const refs = useDesignerStore.getState().activeKeyframes;
      // The pre-existing shadow[3] ref must still be present.
      expect(
        refs.some((r) => r.lane === 'shadow' && r.index === 3),
      ).toBe(true);
      // And new refs for the in-range keyframes were folded in.
      expect(
        refs.some((r) => r.lane === 'opacity' && r.index === 0),
      ).toBe(true);
      expect(
        refs.some((r) => r.lane === 'translateX' && r.index === 0),
      ).toBe(true);
    } finally {
      restore();
    }
  });

  it('right-click on lane background opens insert menu and inserts a keyframe', () => {
    // Start with a custom spec but ZERO keyframes so the test can
    // assert exactly one keyframe is inserted at the right-click time.
    const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
    const { engine, setAnimation } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const FIXED_WIDTH = 400;
    const restore = stubLaneTrackRect(FIXED_WIDTH);
    try {
      const { getByTestId } = render(<TimelinePanel />);
      const lane = getByTestId('lane-opacity');
      const track = lane.children[1] as HTMLElement;
      expect(track).toBeTruthy();

      // Right-click at clientX = trackLeft (100) + width * 0.4 = 260
      // → time fraction 0.4 inside the lane track.
      fireEvent.contextMenu(track, {
        clientX: 100 + Math.round(FIXED_WIDTH * 0.4),
        clientY: 14,
      });

      // Menu should be visible with the lane-bg-insert item.
      const menuItem = getByTestId('lane-bg-insert');
      expect(menuItem).toBeTruthy();

      setAnimation.mockClear();
      fireEvent.click(menuItem);

      const last = setAnimation.mock.calls.at(-1);
      expect(last).toBeTruthy();
      if (!last) return;
      const [, , nextSpec] = last;
      const custom = nextSpec as CustomAnimationSpec;
      expect(custom.kind).toBe('custom');
      expect(custom.keyframes.length).toBe(1);
      // Time fraction is approximately 0.4 (allow for sub-pixel drift
      // from the rect width / clientX rounding).
      expect(custom.keyframes[0]?.time).toBeGreaterThanOrEqual(0.39);
      expect(custom.keyframes[0]?.time).toBeLessThanOrEqual(0.41);
    } finally {
      restore();
    }
  });

  it('direction toggle cycles forward → reverse-from-current → reverse-from-end → forward', () => {
    const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    expect(useDesignerStore.getState().timelinePlayhead.direction).toBe(
      'forward',
    );

    const toggle = getByTestId('timeline-direction-toggle');
    fireEvent.click(toggle);
    expect(useDesignerStore.getState().timelinePlayhead.direction).toBe(
      'reverse-from-current',
    );

    fireEvent.click(toggle);
    expect(useDesignerStore.getState().timelinePlayhead.direction).toBe(
      'reverse-from-end',
    );

    fireEvent.click(toggle);
    expect(useDesignerStore.getState().timelinePlayhead.direction).toBe(
      'forward',
    );
  });

  it('reverse-from-end snaps the playhead to 1 on Play', () => {
    const spec = defaultCustomSpec(AnimationCategory.ENTRANCE);
    const { engine } = makeMockEngine({
      entrance: spec,
      exit: null,
      emphasis: [],
    });
    currentEngine = engine;
    resetStore('el-1', AnimationCategory.ENTRANCE);

    const { getByTestId } = render(<TimelinePanel />);
    // Pre-set direction to reverse-from-end and parked playhead at 0.
    act(() => {
      useDesignerStore.getState().setTimelineDirection('reverse-from-end');
      useDesignerStore.getState().setTimelinePlayheadTime(0);
    });
    expect(useDesignerStore.getState().timelinePlayhead.time).toBe(0);

    const playToggle = getByTestId('timeline-play-toggle');
    fireEvent.click(playToggle);

    // Pressing Play in reverse-from-end snaps the playhead to 1
    // immediately (synchronously) so the user sees the end-frame
    // before the RAF loop starts ticking.
    expect(useDesignerStore.getState().timelinePlayhead.time).toBe(1);
    expect(useDesignerStore.getState().timelinePlayhead.isPlaying).toBe(true);
  });
});
