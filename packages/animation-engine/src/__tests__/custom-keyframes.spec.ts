import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AnimationCategory,
  migrateLegacyAnimationSpec,
  type CustomAnimationSpec,
  type DesignAnimations,
} from '@vewport/shared-types';

import { playAnimation, playEmphasisLoop } from '../runner';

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
    // Use a macrotask so loop tests can bound iteration count via setTimeout.
    setTimeout(() => {
      (listeners.finish ?? []).forEach((cb) => cb());
      resolveFinished(anim);
    }, 0);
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

function mountEl(id: string, parent?: Element): HTMLElement {
  const el = document.createElement('div');
  el.dataset.elementId = id;
  (parent ?? document.body).appendChild(el);
  return el;
}

function customSpec(overrides: Partial<CustomAnimationSpec> = {}): CustomAnimationSpec {
  return {
    kind: 'custom',
    name: 'Test custom',
    category: AnimationCategory.EMPHASIS,
    durationMs: 600,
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

describe('custom keyframes + emphasis loop', () => {
  beforeEach(() => {
    calls.length = 0;
    installAnimateStub();
  });

  afterEach(() => {
    uninstallAnimateStub();
    document.body.replaceChildren();
  });

  it('playAnimation with kind=custom maps keyframes to WAAPI offsets + flattened properties', async () => {
    const el = mountEl('a');
    await playAnimation(
      el,
      customSpec({
        keyframes: [
          { time: 0, properties: { opacity: 1, transform: 'translateX(0px)' } },
          { time: 0.5, properties: { opacity: 0.3 } },
          { time: 1, properties: { opacity: 1, transform: 'translateX(40px)' } },
        ],
      }),
    );
    expect(calls.length).toBe(1);
    const kf = calls[0]!.keyframes;
    expect(kf).toHaveLength(3);
    expect(kf[0]).toEqual({ offset: 0, opacity: 1, transform: 'translateX(0px)' });
    expect(kf[1]).toEqual({ offset: 0.5, opacity: 0.3 });
    expect(kf[2]).toEqual({ offset: 1, opacity: 1, transform: 'translateX(40px)' });
  });

  it('custom keyframes with iterationCount=Infinity pass iterations="infinite"', async () => {
    const el = mountEl('a');
    await playAnimation(el, customSpec({ iterationCount: Infinity }));
    expect(calls[0]!.options.iterations).toBe('infinite');
  });

  it('playEmphasisLoop runs sequential specs per element', async () => {
    const stage = document.createElement('div');
    document.body.appendChild(stage);
    mountEl('a', stage);

    const design: DesignAnimations = {
      byElementId: {
        a: {
          emphasis: [
            customSpec({ name: 'first', keyframes: [{ time: 1, properties: { opacity: 0.1 } }] }),
            customSpec({ name: 'second', keyframes: [{ time: 1, properties: { opacity: 0.2 } }] }),
          ],
        },
      },
    };

    const ctrl = new AbortController();
    const dispose = playEmphasisLoop(stage, design, ctrl.signal);

    // Let a few iterations happen, then cancel.
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    ctrl.abort();
    dispose();

    expect(calls.length).toBeGreaterThanOrEqual(2);
    // Verify order: first call is "first" spec (opacity 0.1), second is "second" (opacity 0.2)
    const firstKf = calls[0]!.keyframes[0] as { opacity?: number } | undefined;
    const secondKf = calls[1]!.keyframes[0] as { opacity?: number } | undefined;
    expect(firstKf?.opacity).toBe(0.1);
    expect(secondKf?.opacity).toBe(0.2);
  });

  it('playEmphasisLoop aborts mid-loop when the signal fires', async () => {
    const stage = document.createElement('div');
    document.body.appendChild(stage);
    mountEl('a', stage);

    const design: DesignAnimations = {
      byElementId: {
        a: {
          emphasis: [customSpec()],
        },
      },
    };

    const ctrl = new AbortController();
    const dispose = playEmphasisLoop(stage, design, ctrl.signal);

    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    const snapshot = calls.length;
    ctrl.abort();
    dispose();
    // Wait long enough that any in-flight loop would have queued another call.
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const after = calls.length;
    expect(after - snapshot).toBeLessThanOrEqual(1);
  });

  it('playEmphasisLoop skips elements missing from stage without throwing', async () => {
    const stage = document.createElement('div');
    document.body.appendChild(stage);
    // Deliberately NOT mounting any element with data-element-id.

    const design: DesignAnimations = {
      byElementId: {
        'missing-id': { emphasis: [customSpec()] },
      },
    };

    const ctrl = new AbortController();
    const dispose = playEmphasisLoop(stage, design, ctrl.signal);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    ctrl.abort();
    dispose();
    expect(calls.length).toBe(0);
  });

  it('migrateLegacyAnimationSpec promotes a kind-less preset shape', () => {
    const legacy = {
      preset: 'fade-in',
      category: AnimationCategory.ENTRANCE,
      durationMs: 500,
      delayMs: 100,
      easing: 'ease-out',
    };
    const promoted = migrateLegacyAnimationSpec(legacy);
    expect(promoted.kind).toBe('preset');
    if (promoted.kind === 'preset') {
      expect(promoted.preset).toBe('fade-in');
      expect(promoted.durationMs).toBe(500);
      expect(promoted.delayMs).toBe(100);
      expect(promoted.easing).toBe('ease-out');
      expect(promoted.category).toBe(AnimationCategory.ENTRANCE);
    }
  });
});
