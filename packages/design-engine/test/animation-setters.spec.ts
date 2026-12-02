import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AnimationCategory,
  type CustomAnimationSpec,
  type DesignAnimations,
  type PresetAnimationSpec,
} from '@vewport/shared-types';

import { DesignEngine } from '../src/DesignEngine';
import { createCanvasElement } from './helpers/canvas';

interface Harness {
  engine: DesignEngine;
}

function setup(): Harness {
  const element = createCanvasElement();
  const engine = new DesignEngine(element, {
    width: 1920,
    height: 1080,
    historyDebounceMs: 10,
  });
  return { engine };
}

function spec(overrides: Partial<PresetAnimationSpec> = {}): PresetAnimationSpec {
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
      { time: 1, properties: { opacity: 0.5 } },
    ],
    ...overrides,
  };
}

type PresetLike = { preset?: unknown } | null | undefined;
function specPreset(s: PresetLike): string | null {
  if (s && typeof s === 'object' && 'preset' in s && typeof s.preset === 'string') {
    return s.preset;
  }
  return null;
}

describe('DesignEngine — animation setters', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('setElementAnimation(entrance) stores the spec and getElementAnimations reads it back', () => {
    const { engine } = harness;
    const s = spec({ preset: 'zoom-in' });
    engine.setElementAnimation('elm-1', AnimationCategory.ENTRANCE, s);
    const out = engine.getElementAnimations('elm-1');
    expect(out.entrance).toEqual(s);
    expect(out.exit).toBeNull();
    expect(out.emphasis).toEqual([]);
  });

  it('setElementAnimation(exit) stores a separate exit spec without clobbering entrance', () => {
    const { engine } = harness;
    const entrance = spec({ preset: 'slide-in-left' });
    const exit = spec({
      preset: 'fade-out',
      category: AnimationCategory.EXIT,
      easing: 'ease-in',
    });
    engine.setElementAnimation('elm-1', AnimationCategory.ENTRANCE, entrance);
    engine.setElementAnimation('elm-1', AnimationCategory.EXIT, exit);
    const out = engine.getElementAnimations('elm-1');
    expect(out.entrance).toEqual(entrance);
    expect(out.exit).toEqual(exit);
  });

  it('setElementAnimation(emphasis) appends to the array', () => {
    const { engine } = harness;
    const s1 = spec({ preset: 'pulse', category: AnimationCategory.EMPHASIS });
    const s2 = spec({ preset: 'shake', category: AnimationCategory.EMPHASIS });
    engine.setElementAnimation('elm-1', AnimationCategory.EMPHASIS, s1);
    engine.setElementAnimation('elm-1', AnimationCategory.EMPHASIS, s2);
    const out = engine.getElementAnimations('elm-1');
    expect(out.emphasis).toHaveLength(2);
    expect(specPreset(out.emphasis?.[0])).toBe('pulse');
    expect(specPreset(out.emphasis?.[1])).toBe('shake');
  });

  it('setElementAnimation(null) clears the slot without touching the others', () => {
    const { engine } = harness;
    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.ENTRANCE,
      spec({ preset: 'fade-in' }),
    );
    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.EXIT,
      spec({ preset: 'fade-out', category: AnimationCategory.EXIT }),
    );
    engine.setElementAnimation('elm-1', AnimationCategory.ENTRANCE, null);
    const out = engine.getElementAnimations('elm-1');
    expect(out.entrance).toBeNull();
    expect(specPreset(out.exit)).toBe('fade-out');
  });

  it('getDesignAnimations merges every element and skips empties', () => {
    const { engine } = harness;
    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.ENTRANCE,
      spec({ preset: 'fade-in' }),
    );
    engine.setElementAnimation(
      'elm-2',
      AnimationCategory.EXIT,
      spec({ preset: 'slide-out-right', category: AnimationCategory.EXIT }),
    );
    // Set then clear — elm-3 must NOT appear in the result.
    engine.setElementAnimation(
      'elm-3',
      AnimationCategory.ENTRANCE,
      spec({ preset: 'zoom-in' }),
    );
    engine.setElementAnimation('elm-3', AnimationCategory.ENTRANCE, null);

    const merged: DesignAnimations = engine.getDesignAnimations();
    expect(Object.keys(merged.byElementId).sort()).toEqual(['elm-1', 'elm-2']);
    expect(specPreset(merged.byElementId['elm-1']!.entrance)).toBe('fade-in');
    expect(specPreset(merged.byElementId['elm-2']!.exit)).toBe('slide-out-right');
  });

  it('serialize + deserialize round-trips animations', async () => {
    const { engine } = harness;
    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.ENTRANCE,
      spec({ preset: 'slide-in-up' }),
    );
    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.EMPHASIS,
      spec({ preset: 'pulse', category: AnimationCategory.EMPHASIS, iterationCount: 3 }),
    );
    const blob = engine.serialize();
    expect(specPreset(blob.animations?.byElementId['elm-1']?.entrance)).toBe(
      'slide-in-up',
    );
    expect(blob.animations?.byElementId['elm-1']?.emphasis?.[0]?.iterationCount).toBe(3);

    // Fresh engine, load the blob back.
    const element = createCanvasElement();
    const engine2 = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    await engine2.deserialize(blob);
    const out = engine2.getElementAnimations('elm-1');
    expect(specPreset(out.entrance)).toBe('slide-in-up');
    expect(out.emphasis).toHaveLength(1);
    expect(specPreset(out.emphasis?.[0])).toBe('pulse');
    engine2.dispose();
  });

  it('setElementAnimation accepts a custom spec and round-trips via serialize/deserialize', async () => {
    const { engine } = harness;
    const cSpec = customSpec({
      name: 'Emphasis pulse',
      keyframes: [
        { time: 0, properties: { opacity: 1 } },
        { time: 0.5, properties: { opacity: 0.3 } },
        { time: 1, properties: { opacity: 1 } },
      ],
    });
    engine.setElementAnimation('elm-1', AnimationCategory.EMPHASIS, cSpec);

    const blob = engine.serialize();
    const storedEmphasis = blob.animations?.byElementId['elm-1']?.emphasis?.[0];
    expect(storedEmphasis).toBeDefined();
    expect(storedEmphasis?.kind).toBe('custom');

    const element = createCanvasElement();
    const engine2 = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    await engine2.deserialize(blob);
    const out = engine2.getElementAnimations('elm-1');
    expect(out.emphasis).toHaveLength(1);
    const round = out.emphasis?.[0];
    expect(round?.kind).toBe('custom');
    if (round?.kind === 'custom') {
      expect(round.name).toBe('Emphasis pulse');
      expect(round.keyframes).toHaveLength(3);
      expect(round.keyframes[1]?.properties.opacity).toBe(0.3);
    }
    engine2.dispose();
  });

  it('getKeyframesFor returns null for preset specs', () => {
    const { engine } = harness;
    engine.setElementAnimation(
      'elm-1',
      AnimationCategory.ENTRANCE,
      spec({ preset: 'fade-in' }),
    );
    expect(engine.getKeyframesFor('elm-1', AnimationCategory.ENTRANCE)).toBeNull();
  });

  it('getKeyframesFor returns the keyframes array for custom specs', () => {
    const { engine } = harness;
    const cSpec = customSpec({
      keyframes: [
        { time: 0, properties: { opacity: 1 } },
        { time: 1, properties: { opacity: 0 } },
      ],
    });
    engine.setElementAnimation('elm-1', AnimationCategory.EMPHASIS, cSpec);
    const out = engine.getKeyframesFor('elm-1', AnimationCategory.EMPHASIS);
    expect(out).not.toBeNull();
    expect(out).toHaveLength(2);
    expect(out?.[0]?.properties.opacity).toBe(1);
    expect(out?.[1]?.properties.opacity).toBe(0);
  });

  it('loadFromDesignAnimations promotes legacy kind-less shape via migrateLegacyAnimationSpec', async () => {
    const { engine } = harness;
    const legacyBlob = engine.serialize();
    // Author a legacy spec (no `kind`) directly into the blob, simulating
    // a design persisted before 5.5.
    const legacySpec = {
      preset: 'fade-in',
      category: AnimationCategory.ENTRANCE,
      durationMs: 700,
      delayMs: 50,
      easing: 'ease-out',
    };
    legacyBlob.animations = {
      byElementId: {
        'elm-1': {
          entrance: legacySpec as unknown as PresetAnimationSpec,
          exit: null,
          emphasis: [],
        },
      },
    };

    const element = createCanvasElement();
    const engine2 = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    await engine2.deserialize(legacyBlob);
    const stored = engine2.getElementAnimations('elm-1').entrance;
    expect(stored).not.toBeNull();
    expect(stored?.kind).toBe('preset');
    if (stored?.kind === 'preset') {
      expect(stored.preset).toBe('fade-in');
      expect(stored.durationMs).toBe(700);
      expect(stored.delayMs).toBe(50);
    }
    engine2.dispose();
  });
});
