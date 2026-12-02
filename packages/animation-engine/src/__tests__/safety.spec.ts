import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AnimationCategory,
  type CustomAnimationSpec,
  type DesignAnimations,
  type PresetAnimationSpec,
} from '@vewport/shared-types';

import {
  playAnimation,
  playEmphasisLoop,
} from '../runner';
import {
  MIN_FLASH_PERIOD_MS,
  prefersReducedMotion,
  reduceSpecForMotion,
} from '../reduced-motion';
import {
  setAnimationEngineLogger,
  type AnimationEngineLogger,
} from '../logger';

/**
 * Same fake-WAAPI install as runner.spec / custom-keyframes.spec: jsdom has
 * no Web Animations API, so we record every `el.animate(...)` call.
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

type MatchMediaFn = (query: string) => { matches: boolean };
let originalMatchMedia: MatchMediaFn | undefined;

function setReducedMotion(reduce: boolean): void {
  (globalThis as unknown as { matchMedia: MatchMediaFn }).matchMedia = (
    query: string,
  ): { matches: boolean } => ({
    matches: query.includes('prefers-reduced-motion: reduce') ? reduce : false,
  });
}

function mountEl(id: string, parent?: Element): HTMLElement {
  const el = document.createElement('div');
  el.dataset.elementId = id;
  (parent ?? document.body).appendChild(el);
  return el;
}

function presetSpec(overrides: Partial<PresetAnimationSpec> = {}): PresetAnimationSpec {
  return {
    kind: 'preset',
    preset: 'slide-in-left',
    category: AnimationCategory.ENTRANCE,
    durationMs: 400,
    delayMs: 0,
    easing: 'ease-out',
    ...overrides,
  };
}

function customSpec(overrides: Partial<CustomAnimationSpec> = {}): CustomAnimationSpec {
  return {
    kind: 'custom',
    name: 'test',
    category: AnimationCategory.ENTRANCE,
    durationMs: 400,
    delayMs: 0,
    easing: 'ease-in',
    iterationCount: 1,
    keyframes: [
      { time: 0, properties: { opacity: 0 } },
      { time: 1, properties: { opacity: 1 } },
    ],
    ...overrides,
  };
}

describe('animation safety', () => {
  beforeEach(() => {
    calls.length = 0;
    installAnimateStub();
    originalMatchMedia = (globalThis as unknown as { matchMedia?: MatchMediaFn })
      .matchMedia;
    setReducedMotion(false);
  });

  afterEach(() => {
    uninstallAnimateStub();
    document.body.replaceChildren();
    if (originalMatchMedia === undefined) {
      delete (globalThis as unknown as { matchMedia?: MatchMediaFn }).matchMedia;
    } else {
      (globalThis as unknown as { matchMedia: MatchMediaFn }).matchMedia =
        originalMatchMedia;
    }
    setAnimationEngineLogger(null);
  });

  describe('prefers-reduced-motion gate', () => {
    it('detects the preference via matchMedia', () => {
      setReducedMotion(true);
      expect(prefersReducedMotion()).toBe(true);
      setReducedMotion(false);
      expect(prefersReducedMotion()).toBe(false);
    });

    it('collapses an entrance slide to an instant opacity fade-in', async () => {
      setReducedMotion(true);
      const el = mountEl('a');
      await playAnimation(el, presetSpec({ preset: 'slide-in-left', durationMs: 800 }));
      expect(calls.length).toBe(1);
      const kf = calls[0]!.keyframes as Array<Record<string, unknown>>;
      // No transform anywhere — opacity-only.
      for (const frame of kf) {
        expect('transform' in frame).toBe(false);
      }
      expect(kf[0]!.opacity).toBe(0);
      expect(kf[kf.length - 1]!.opacity).toBe(1);
      // Duration is reduced to the near-instant crossfade, not the 800ms.
      expect(calls[0]!.options.duration).toBeLessThanOrEqual(200);
    });

    it('collapses an exit to an instant opacity fade-out', async () => {
      setReducedMotion(true);
      const el = mountEl('a');
      await playAnimation(
        el,
        presetSpec({
          preset: 'slide-out-right',
          category: AnimationCategory.EXIT,
        }),
      );
      const kf = calls[0]!.keyframes as Array<Record<string, unknown>>;
      expect(kf[0]!.opacity).toBe(1);
      expect(kf[kf.length - 1]!.opacity).toBe(0);
      for (const frame of kf) {
        expect('transform' in frame).toBe(false);
      }
    });

    it('reduces an emphasis pulse to a static visible hold (no scale, single play)', async () => {
      setReducedMotion(true);
      const el = mountEl('a');
      await playAnimation(
        el,
        presetSpec({ preset: 'pulse', category: AnimationCategory.EMPHASIS }),
      );
      const kf = calls[0]!.keyframes as Array<Record<string, unknown>>;
      for (const frame of kf) {
        expect('transform' in frame).toBe(false);
        expect(frame.opacity).toBe(1);
      }
      expect(calls[0]!.options.iterations).toBe(1);
    });

    it('reduceSpecForMotion forces iterationCount to a single play even for infinite specs', () => {
      const reduced = reduceSpecForMotion(
        customSpec({ category: AnimationCategory.EMPHASIS, iterationCount: 'infinite' }),
      );
      expect(reduced.iterationCount).toBe(1);
    });

    it('does NOT suppress motion when reduced motion is off', async () => {
      setReducedMotion(false);
      const el = mountEl('a');
      await playAnimation(el, presetSpec({ preset: 'slide-in-left' }));
      const kf = calls[0]!.keyframes as Array<Record<string, unknown>>;
      expect('transform' in kf[0]!).toBe(true);
    });

    it('playEmphasisLoop runs no coroutine under reduced motion but still returns a dispose', async () => {
      setReducedMotion(true);
      const stage = document.createElement('div');
      document.body.appendChild(stage);
      mountEl('a', stage);
      const design: DesignAnimations = {
        byElementId: {
          a: { emphasis: [presetSpec({ preset: 'pulse', category: AnimationCategory.EMPHASIS })] },
        },
      };
      const ctrl = new AbortController();
      const dispose = playEmphasisLoop(stage, design, ctrl.signal);
      await new Promise<void>((resolve) => setTimeout(resolve, 15));
      expect(calls.length).toBe(0);
      expect(typeof dispose).toBe('function');
      ctrl.abort();
      dispose();
    });
  });

  describe('photosensitivity flash cap', () => {
    it('clamps a fast flash up to the minimum safe period', async () => {
      const el = mountEl('a');
      await playAnimation(
        el,
        presetSpec({ preset: 'flash', category: AnimationCategory.EMPHASIS, durationMs: 150 }),
      );
      expect(calls[0]!.options.duration).toBe(MIN_FLASH_PERIOD_MS);
    });

    it('leaves a slow flash duration untouched', async () => {
      const el = mountEl('a');
      await playAnimation(
        el,
        presetSpec({ preset: 'flash', category: AnimationCategory.EMPHASIS, durationMs: 2000 }),
      );
      expect(calls[0]!.options.duration).toBe(2000);
    });

    it('emits a warning through the injected logger when clamping', async () => {
      const messages: string[] = [];
      const spy: AnimationEngineLogger = { warn: (m: string) => messages.push(m) };
      setAnimationEngineLogger(spy);
      const el = mountEl('a');
      await playAnimation(
        el,
        presetSpec({ preset: 'flash', category: AnimationCategory.EMPHASIS, durationMs: 100 }),
      );
      expect(messages.some((m) => m.includes('photosensitivity'))).toBe(true);
      expect(messages.every((m) => m.startsWith('[animation-engine]'))).toBe(true);
    });
  });

  describe('custom keyframe normalization', () => {
    it('clamps out-of-range times into [0,1] and sorts them', async () => {
      const el = mountEl('a');
      await playAnimation(
        el,
        customSpec({
          keyframes: [
            { time: 2, properties: { opacity: 1 } },
            { time: -1, properties: { opacity: 0 } },
            { time: 0.5, properties: { opacity: 0.5 } },
          ],
        }),
      );
      const kf = calls[0]!.keyframes as Array<Record<string, unknown>>;
      const offsets = kf.map((f) => f.offset);
      expect(offsets).toEqual([0, 0.5, 1]);
    });

    it('drops non-finite times and warns through the logger', async () => {
      const messages: string[] = [];
      setAnimationEngineLogger({ warn: (m: string) => messages.push(m) });
      const el = mountEl('a');
      await playAnimation(
        el,
        customSpec({
          keyframes: [
            { time: Number.NaN, properties: { opacity: 0 } },
            { time: 0, properties: { opacity: 0 } },
            { time: 1, properties: { opacity: 1 } },
          ],
        }),
      );
      const kf = calls[0]!.keyframes as Array<Record<string, unknown>>;
      expect(kf).toHaveLength(2);
      expect(messages.some((m) => m.includes('non-finite'))).toBe(true);
    });
  });

  describe('injectable logger', () => {
    it('setAnimationEngineLogger(null) restores the default and returns the previous logger', () => {
      const spy: AnimationEngineLogger = { warn: () => {} };
      const prev = setAnimationEngineLogger(spy);
      expect(typeof prev.warn).toBe('function');
      const restored = setAnimationEngineLogger(null);
      expect(restored).toBe(spy);
    });
  });
});
