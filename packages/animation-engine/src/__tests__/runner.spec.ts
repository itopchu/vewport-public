import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AnimationCategory,
  type AnimationEasing,
  type CustomAnimationSpec,
  type DesignAnimations,
  type PresetAnimationSpec,
} from '@vewport/shared-types';

import {
  playAnimation,
  playAnimationsParallel,
  playAnimationsSequential,
  playDesignAnimations,
} from '../runner';

/**
 * jsdom doesn't implement the Web Animations API — we install a fake
 * `animate` on `Element.prototype` that records every call and resolves
 * synchronously via microtask. Mirrors the pattern in
 * packages/renderer/src/__tests__/transitions.spec.ts.
 */
interface RecordedAnimateCall {
  target: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
}

interface FakeAnimation {
  finished: Promise<FakeAnimation>;
  addEventListener(event: string, cb: () => void): void;
  removeEventListener(event: string, cb: () => void): void;
  cancel(): void;
}

const calls: RecordedAnimateCall[] = [];
let originalAnimate: unknown;

function installAnimateStub(): void {
  const proto = HTMLElement.prototype as unknown as {
    animate?: (kf: Keyframe[], opts: KeyframeAnimationOptions) => FakeAnimation;
  };
  originalAnimate = proto.animate;
  proto.animate = function fakeAnimate(
    this: Element,
    keyframes: Keyframe[],
    options: KeyframeAnimationOptions,
  ): FakeAnimation {
    calls.push({ target: this, keyframes, options });
    let resolveFinished: (a: FakeAnimation) => void = () => {};
    const finished = new Promise<FakeAnimation>((resolve) => {
      resolveFinished = resolve;
    });
    const listeners: Record<string, Array<() => void>> = { finish: [], cancel: [] };
    const anim: FakeAnimation = {
      finished,
      addEventListener(event: string, cb: () => void): void {
        (listeners[event] ??= []).push(cb);
      },
      removeEventListener(event: string, cb: () => void): void {
        listeners[event] = (listeners[event] ?? []).filter((x) => x !== cb);
      },
      cancel(): void {
        (listeners.cancel ?? []).forEach((cb) => cb());
      },
    };
    queueMicrotask(() => {
      (listeners.finish ?? []).forEach((cb) => cb());
      resolveFinished(anim);
    });
    return anim;
  };
}

function uninstallAnimateStub(): void {
  const proto = HTMLElement.prototype as unknown as { animate?: unknown };
  if (originalAnimate === undefined) {
    delete proto.animate;
  } else {
    proto.animate = originalAnimate;
  }
}

function mountEl(id: string): HTMLElement {
  const el = document.createElement('div');
  el.dataset.elementId = id;
  document.body.appendChild(el);
  return el;
}

function spec(overrides: Partial<PresetAnimationSpec> = {}): PresetAnimationSpec {
  return {
    kind: 'preset',
    preset: 'fade-in',
    category: AnimationCategory.ENTRANCE,
    durationMs: 400,
    delayMs: 0,
    easing: 'ease-out',
    ...overrides,
  };
}

describe('runner', () => {
  beforeEach(() => {
    calls.length = 0;
    installAnimateStub();
  });

  afterEach(() => {
    uninstallAnimateStub();
    document.body.replaceChildren();
  });

  it('playAnimation calls el.animate with keyframes + translated options', async () => {
    const el = mountEl('a');
    await playAnimation(el, spec({ durationMs: 500, delayMs: 100, easing: 'linear' }));
    expect(calls.length).toBe(1);
    expect(calls[0]!.target).toBe(el);
    expect(calls[0]!.options).toMatchObject({
      duration: 500,
      delay: 100,
      easing: 'linear',
      iterations: 1,
      fill: 'both',
    });
  });

  it('playAnimation honours iterationCount from the spec', async () => {
    const el = mountEl('a');
    await playAnimation(el, spec({ preset: 'pulse', iterationCount: 3 }));
    expect(calls[0]!.options.iterations).toBe(3);
  });

  it('playAnimation coerces negative duration/delay to 0', async () => {
    const el = mountEl('a');
    await playAnimation(el, spec({ durationMs: -200, delayMs: -50 }));
    expect(calls[0]!.options.duration).toBe(0);
    expect(calls[0]!.options.delay).toBe(0);
  });

  it('playAnimationsSequential awaits each animation in order', async () => {
    const a = mountEl('a');
    const b = mountEl('b');
    await playAnimationsSequential([
      { el: a, spec: spec() },
      { el: b, spec: spec({ preset: 'fade-out' }) },
    ]);
    expect(calls.length).toBe(2);
    expect(calls[0]!.target).toBe(a);
    expect(calls[1]!.target).toBe(b);
  });

  it('playAnimationsParallel runs every spec and resolves once all finish', async () => {
    const a = mountEl('a');
    const b = mountEl('b');
    const c = mountEl('c');
    await playAnimationsParallel([
      { el: a, spec: spec() },
      { el: b, spec: spec() },
      { el: c, spec: spec() },
    ]);
    expect(calls.length).toBe(3);
    const targets = calls.map((c) => c.target);
    expect(targets).toContain(a);
    expect(targets).toContain(b);
    expect(targets).toContain(c);
  });

  it('playAnimationsParallel with empty list resolves without calling animate', async () => {
    await playAnimationsParallel([]);
    expect(calls.length).toBe(0);
  });

  it('playDesignAnimations resolves elements via data-element-id by default', async () => {
    const stage = document.createElement('div');
    const a = mountEl('elm-1');
    const b = mountEl('elm-2');
    stage.appendChild(a);
    stage.appendChild(b);

    const design: DesignAnimations = {
      byElementId: {
        'elm-1': { entrance: spec({ preset: 'fade-in' }) },
        'elm-2': { entrance: spec({ preset: 'slide-in-left' }) },
      },
    };

    await playDesignAnimations(stage, design, AnimationCategory.ENTRANCE);
    expect(calls.length).toBe(2);
    const targets = calls.map((c) => c.target);
    expect(targets).toContain(a);
    expect(targets).toContain(b);
  });

  it('playDesignAnimations skips unknown element ids and unused categories', async () => {
    const stage = document.createElement('div');
    const a = mountEl('elm-1');
    stage.appendChild(a);

    const design: DesignAnimations = {
      byElementId: {
        'elm-1': {
          entrance: spec({ preset: 'fade-in' }),
          exit: spec({ preset: 'fade-out', category: AnimationCategory.EXIT }),
        },
        'missing-id': { entrance: spec() },
      },
    };

    // Request only ENTRANCE — EXIT spec must be ignored, missing element
    // must be skipped (not throw), and the one valid spec must run.
    await playDesignAnimations(stage, design, AnimationCategory.ENTRANCE);
    expect(calls.length).toBe(1);
    expect(calls[0]!.target).toBe(a);
  });

  it('playDesignAnimations noop on null animations', async () => {
    const stage = document.createElement('div');
    await playDesignAnimations(stage, null, AnimationCategory.ENTRANCE);
    await playDesignAnimations(stage, undefined, AnimationCategory.EXIT);
    expect(calls.length).toBe(0);
  });
});

describe('runner — custom spec per-keyframe easing', () => {
  beforeEach(() => {
    calls.length = 0;
    installAnimateStub();
  });

  afterEach(() => {
    uninstallAnimateStub();
    document.body.replaceChildren();
  });

  function customSpec(
    overrides: Partial<CustomAnimationSpec> = {},
  ): CustomAnimationSpec {
    return {
      kind: 'custom',
      name: 'test',
      category: AnimationCategory.ENTRANCE,
      durationMs: 400,
      delayMs: 0,
      easing: 'ease-in',
      keyframes: [
        { time: 0, properties: { opacity: 0 } },
        { time: 0.5, properties: { opacity: 0.5 } },
        { time: 1, properties: { opacity: 1 } },
      ],
      ...overrides,
    };
  }

  it('passes per-keyframe easing through to WAAPI Keyframe[]', async () => {
    const el = mountEl('a');
    const spec = customSpec({
      keyframes: [
        { time: 0, properties: { opacity: 0 } },
        { time: 0.5, properties: { opacity: 0.5 }, easing: 'ease-out' },
        { time: 1, properties: { opacity: 1 } },
      ],
    });
    await playAnimation(el, spec);
    expect(calls.length).toBe(1);
    const frames = calls[0]!.keyframes as unknown as Array<
      Record<string, unknown>
    >;
    const mid = frames.find((f) => f.offset === 0.5);
    expect(mid).toBeDefined();
    // Emitted as the design-token curve, not the CSS `ease-out` keyword.
    expect(mid!.easing).toBe('cubic-bezier(0, 0, 0.2, 1)');
  });

  it('omits easing on keyframes that do not set it', async () => {
    const el = mountEl('a');
    const spec = customSpec({
      keyframes: [
        { time: 0, properties: { opacity: 0 } },
        { time: 1, properties: { opacity: 1 } },
      ],
    });
    await playAnimation(el, spec);
    const frames = calls[0]!.keyframes as unknown as Array<
      Record<string, unknown>
    >;
    for (const frame of frames) {
      expect('easing' in frame).toBe(false);
    }
  });

  it('mixes spec-level easing with per-keyframe overrides', async () => {
    const el = mountEl('a');
    const spec = customSpec({
      easing: 'ease-in',
      keyframes: [
        { time: 0, properties: { opacity: 0 } },
        { time: 0.5, properties: { opacity: 0.5 }, easing: 'ease-out' },
        { time: 1, properties: { opacity: 1 } },
      ],
    });
    await playAnimation(el, spec);
    expect(calls.length).toBe(1);
    // Both levels resolve through the same design-token curve table.
    expect(calls[0]!.options.easing).toBe('cubic-bezier(0.4, 0, 1, 1)');
    const frames = calls[0]!.keyframes as unknown as Array<
      Record<string, unknown>
    >;
    const first = frames.find((f) => f.offset === 0);
    const mid = frames.find((f) => f.offset === 0.5);
    const last = frames.find((f) => f.offset === 1);
    expect(first).toBeDefined();
    expect(mid).toBeDefined();
    expect(last).toBeDefined();
    expect('easing' in first!).toBe(false);
    expect(mid!.easing).toBe('cubic-bezier(0, 0, 0.2, 1)');
    expect('easing' in last!).toBe(false);
  });
});

/**
 * Locks the union → emitted-CSS mapping to the design tokens in
 * `design/tokens/vewport.tokens.json` (foundation → motion → ease-*).
 *
 * These are NOT the CSS keywords of the same name: the keyword `ease-out`
 * is `cubic-bezier(0, 0, 0.58, 1)` and `ease-in-out` is
 * `cubic-bezier(0.42, 0, 0.58, 1)`. If one of these assertions fails, either
 * a token changed (mirror it in `TOKEN_EASING` in `runner.ts`) or someone
 * reverted the engine to emitting keywords — do not "fix" it by relaxing the
 * expectation.
 */
describe('runner — easing resolves to design-token curves', () => {
  beforeEach(() => {
    calls.length = 0;
    installAnimateStub();
  });

  afterEach(() => {
    uninstallAnimateStub();
    document.body.replaceChildren();
  });

  const TOKEN_CURVES: ReadonlyArray<[AnimationEasing, string]> = [
    ['linear', 'linear'],
    ['ease-in', 'cubic-bezier(0.4, 0, 1, 1)'],
    ['ease-out', 'cubic-bezier(0, 0, 0.2, 1)'],
    ['ease-in-out', 'cubic-bezier(0.4, 0, 0.2, 1)'],
  ];

  for (const [easing, expected] of TOKEN_CURVES) {
    it(`emits the token curve for "${easing}"`, async () => {
      const el = mountEl('e-' + easing);
      await playAnimation(el, spec({ easing }));
      expect(calls).toHaveLength(1);
      expect(calls[0]!.options.easing).toBe(expected);
    });
  }

  it('never emits a bare CSS easing keyword for a non-linear curve', async () => {
    for (const [easing] of TOKEN_CURVES.filter(([e]) => e !== 'linear')) {
      calls.length = 0;
      const el = mountEl('k-' + easing);
      await playAnimation(el, spec({ easing }));
      expect(calls[0]!.options.easing).not.toBe(easing);
      expect(calls[0]!.options.easing).toMatch(/^cubic-bezier\(/);
    }
  });
});

describe('runner — base-rotation composition (R-005)', () => {
  beforeEach(() => {
    calls.length = 0;
    installAnimateStub();
  });

  afterEach(() => {
    uninstallAnimateStub();
    document.body.replaceChildren();
  });

  function rotatedEl(id: string, angle: number): HTMLElement {
    const el = mountEl(id);
    el.setAttribute('data-base-rotate', String(angle));
    return el;
  }

  it('prepends the authored base rotation to every transform keyframe of a transform preset', async () => {
    const el = rotatedEl('r', 45);
    await playAnimation(el, spec({ preset: 'pulse' })); // scale-only transform frames
    expect(calls).toHaveLength(1);
    const kfs = calls[0]!.keyframes as unknown as Array<Record<string, unknown>>;
    expect(kfs.length).toBeGreaterThan(0);
    for (const kf of kfs) {
      expect(typeof kf.transform).toBe('string');
      expect(kf.transform as string).toMatch(/^rotate\(45deg\) /);
    }
    // The final resting frame composes back to exactly the authored rotation.
    expect(kfs[kfs.length - 1]!.transform).toBe('rotate(45deg) scale(1)');
  });

  it('leaves transform keyframes untouched when the element has no base rotation', async () => {
    const el = mountEl('r0'); // no data-base-rotate
    await playAnimation(el, spec({ preset: 'pulse' }));
    const kfs = calls[0]!.keyframes as unknown as Array<Record<string, unknown>>;
    expect(kfs[kfs.length - 1]!.transform).toBe('scale(1)');
    for (const kf of kfs) {
      expect(kf.transform as string).not.toMatch(/rotate/);
    }
  });

  it('does NOT add a transform to an opacity-only preset on a rotated element', async () => {
    const el = rotatedEl('rf', 30);
    await playAnimation(el, spec({ preset: 'fade-in' })); // opacity only
    const kfs = calls[0]!.keyframes as unknown as Array<Record<string, unknown>>;
    for (const kf of kfs) {
      expect(kf.transform).toBeUndefined();
    }
  });

  it('ignores a non-finite base-rotate value', async () => {
    const el = mountEl('rn');
    el.setAttribute('data-base-rotate', 'not-a-number');
    await playAnimation(el, spec({ preset: 'pulse' }));
    const kfs = calls[0]!.keyframes as unknown as Array<Record<string, unknown>>;
    expect(kfs[kfs.length - 1]!.transform).toBe('scale(1)');
  });
});
