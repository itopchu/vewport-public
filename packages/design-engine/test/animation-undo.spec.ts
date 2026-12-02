import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AnimationCategory,
  type CustomAnimationSpec,
  type PresetAnimationSpec,
} from '@vewport/shared-types';

import { DesignEngine } from '../src/DesignEngine';
import { createCanvasElement } from './helpers/canvas';

/**
 * Session 6.4 Track C — integration tests covering animation mutations
 * participating in the snapshot-based `HistoryManager` so Ctrl+Z /
 * Ctrl+Shift+Z undo and redo per-element animation specs.
 *
 * Strategy: every test constructs a `DesignEngine` with a 0 ms debounce
 * so `scheduleCapture()` commits synchronously on the next microtask /
 * tick. Each test exercises one slice of the spec:
 *
 *   1. preset add → undo restores "no animation" → redo restores spec
 *   2. custom spec edit round-trips through undo
 *   3. silent setter does NOT push history until `pushAnimationHistory`
 *   4. emphasis silent round-trip (drag-granularity)
 *   5. removeElementEmphasis is undoable
 */

interface Harness {
  engine: DesignEngine;
}

function setup(): Harness {
  const element = createCanvasElement();
  const engine = new DesignEngine(element, {
    width: 1920,
    height: 1080,
    // 0 ms debounce so `scheduleCapture()` commits on the next tick and
    // tests don't have to push fake timers around.
    historyDebounceMs: 0,
  });
  return { engine };
}

function preset(
  overrides: Partial<PresetAnimationSpec> = {},
): PresetAnimationSpec {
  return {
    kind: 'preset',
    preset: 'fade-in',
    category: AnimationCategory.ENTRANCE,
    durationMs: 500,
    delayMs: 0,
    easing: 'ease-out',
    ...overrides,
  };
}

function customSpec(
  overrides: Partial<CustomAnimationSpec> = {},
): CustomAnimationSpec {
  return {
    kind: 'custom',
    name: 'Test timeline',
    category: AnimationCategory.EMPHASIS,
    durationMs: 1000,
    delayMs: 0,
    easing: 'ease-in-out',
    iterationCount: 1,
    keyframes: [
      { time: 0, properties: { opacity: 1 } },
      { time: 1, properties: { opacity: 0 } },
    ],
    ...overrides,
  };
}

function waitForCapture(): Promise<void> {
  // Allow the 0 ms setTimeout inside `scheduleCapture` to fire, then
  // yield once more so the bus event settles.
  return new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
}

describe('DesignEngine — animation undo/redo (Track C)', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('preset entrance set → undo clears it → redo restores it', async () => {
    const { engine } = harness;
    expect(engine.getElementAnimations('elm-1').entrance).toBeNull();

    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.ENTRANCE,
      preset({ preset: 'zoom-in' }),
    );
    await waitForCapture();

    expect(engine.getElementAnimations('elm-1').entrance).not.toBeNull();
    expect(engine.canUndo()).toBe(true);

    await engine.undo();
    expect(engine.getElementAnimations('elm-1').entrance).toBeNull();
    expect(engine.canRedo()).toBe(true);

    await engine.redo();
    const restored = engine.getElementAnimations('elm-1').entrance;
    expect(restored).not.toBeNull();
    if (restored && restored.kind === 'preset') {
      expect(restored.preset).toBe('zoom-in');
    } else {
      throw new Error('expected preset entrance after redo');
    }
  });

  it('custom spec edit round-trips through undo / redo', async () => {
    const { engine } = harness;

    const first = customSpec({
      category: AnimationCategory.ENTRANCE,
      keyframes: [
        { time: 0, properties: { opacity: 1 } },
        { time: 1, properties: { opacity: 0 } },
      ],
    });
    engine.setElementCustomAnimation('elm-1', AnimationCategory.ENTRANCE, first);
    await waitForCapture();

    const second = customSpec({
      category: AnimationCategory.ENTRANCE,
      keyframes: [
        { time: 0, properties: { opacity: 0 } },
        { time: 0.5, properties: { opacity: 0.5 } },
        { time: 1, properties: { opacity: 1 } },
      ],
    });
    engine.setElementCustomAnimation('elm-1', AnimationCategory.ENTRANCE, second);
    await waitForCapture();

    const current = engine.getElementAnimations('elm-1').entrance;
    expect(current?.kind).toBe('custom');
    if (current?.kind === 'custom') {
      expect(current.keyframes).toHaveLength(3);
    }

    await engine.undo();
    const afterUndo = engine.getElementAnimations('elm-1').entrance;
    expect(afterUndo?.kind).toBe('custom');
    if (afterUndo?.kind === 'custom') {
      expect(afterUndo.keyframes).toHaveLength(2);
      expect(afterUndo.keyframes[0]?.properties.opacity).toBe(1);
    }

    await engine.redo();
    const afterRedo = engine.getElementAnimations('elm-1').entrance;
    expect(afterRedo?.kind).toBe('custom');
    if (afterRedo?.kind === 'custom') {
      expect(afterRedo.keyframes).toHaveLength(3);
      expect(afterRedo.keyframes[1]?.properties.opacity).toBe(0.5);
    }
  });

  it('silent setter does NOT push a history entry until pushAnimationHistory', async () => {
    const { engine } = harness;

    // Baseline: establish a captured state.
    engine.setElementCustomAnimation(
      'elm-1',
      AnimationCategory.ENTRANCE,
      customSpec({
        category: AnimationCategory.ENTRANCE,
        keyframes: [
          { time: 0, properties: { opacity: 1 } },
          { time: 1, properties: { opacity: 0 } },
        ],
      }),
    );
    await waitForCapture();
    // past stack now holds the initial snapshot + this committed entry.
    const baselinePast = 2;

    // Simulate a drag: three silent writes. None of them should push a
    // history entry — the stack stays at `baselinePast` throughout.
    for (let i = 1; i <= 3; i += 1) {
      engine.setElementCustomAnimationSilent(
        'elm-1',
        AnimationCategory.ENTRANCE,
        customSpec({
          category: AnimationCategory.ENTRANCE,
          keyframes: [
            { time: 0, properties: { opacity: 1 } },
            { time: i / 10, properties: { opacity: 0.5 } },
            { time: 1, properties: { opacity: 0 } },
          ],
        }),
      );
    }
    await waitForCapture();
    // Silent writes should not have scheduled anything.
    expect(getPastSize(engine)).toBe(baselinePast);

    // Flush the drag as a single entry.
    engine.pushAnimationHistory();
    expect(getPastSize(engine)).toBe(baselinePast + 1);
  });

  it('emphasis silent drag round-trips as a single undoable entry', async () => {
    const { engine } = harness;

    // Baseline — a 2-keyframe emphasis spec captured as one entry.
    const start = customSpec({
      category: AnimationCategory.EMPHASIS,
      keyframes: [
        { time: 0, properties: { opacity: 1 } },
        { time: 1, properties: { opacity: 0.5 } },
      ],
    });
    engine.setElementEmphasis('elm-1', [start]);
    await waitForCapture();
    const baselinePast = getPastSize(engine);

    // Simulate dragging the second keyframe's time from 1 → 0.8 → 0.6.
    for (const t of [0.9, 0.8, 0.7, 0.6]) {
      engine.setElementEmphasisSilent('elm-1', [
        customSpec({
          category: AnimationCategory.EMPHASIS,
          keyframes: [
            { time: 0, properties: { opacity: 1 } },
            { time: t, properties: { opacity: 0.5 } },
          ],
        }),
      ]);
    }
    await waitForCapture();
    expect(getPastSize(engine)).toBe(baselinePast);

    engine.pushAnimationHistory();
    expect(getPastSize(engine)).toBe(baselinePast + 1);

    // Undo should restore the pre-drag spec (keyframe time 1).
    await engine.undo();
    const afterUndo = engine.getElementAnimations('elm-1').emphasis?.[0];
    expect(afterUndo?.kind).toBe('custom');
    if (afterUndo?.kind === 'custom') {
      expect(afterUndo.keyframes[1]?.time).toBe(1);
    }

    // Redo — the final drag state.
    await engine.redo();
    const afterRedo = engine.getElementAnimations('elm-1').emphasis?.[0];
    expect(afterRedo?.kind).toBe('custom');
    if (afterRedo?.kind === 'custom') {
      expect(afterRedo.keyframes[1]?.time).toBeCloseTo(0.6, 5);
    }
  });

  it('removeElementEmphasis is undoable', async () => {
    const { engine } = harness;

    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.EMPHASIS,
      preset({ preset: 'pulse', category: AnimationCategory.EMPHASIS }),
    );
    await waitForCapture();
    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.EMPHASIS,
      preset({ preset: 'shake', category: AnimationCategory.EMPHASIS }),
    );
    await waitForCapture();
    expect(engine.getElementAnimations('elm-1').emphasis).toHaveLength(2);

    engine.removeElementEmphasis('elm-1', 0);
    await waitForCapture();
    expect(engine.getElementAnimations('elm-1').emphasis).toHaveLength(1);

    await engine.undo();
    expect(engine.getElementAnimations('elm-1').emphasis).toHaveLength(2);

    await engine.redo();
    const after = engine.getElementAnimations('elm-1').emphasis;
    expect(after).toHaveLength(1);
    const only = after?.[0];
    if (only && only.kind === 'preset') {
      expect(only.preset).toBe('shake');
    }
  });
});

/**
 * Reach into the engine's history manager for the past-stack size
 * without widening the public API. `HistoryManager.pastSize()` exists
 * and is already covered by `HistoryManager.spec.ts`; we expose it
 * here via a typed cast-through rather than adding another public
 * accessor on `DesignEngine`.
 */
function getPastSize(engine: DesignEngine): number {
  const bag = engine as unknown as {
    historyManager: { pastSize: () => number };
  };
  return bag.historyManager.pastSize();
}
