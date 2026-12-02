import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TransitionType, type TransitionConfig } from '@vewport/shared-types';
import {
  fadeIn,
  fadeOut,
  runTransition,
  slideIn,
  slideOut,
  wipeIn,
  wipeOut,
} from '../transitions';

/**
 * jsdom doesn't implement the Web Animations API. We install a fake
 * `animate` on `HTMLElement.prototype` that records invocations and
 * resolves synchronously via `finish` dispatch.
 */
interface RecordedAnimateCall {
  keyframes: Keyframe[];
  options?: KeyframeAnimationOptions | number;
}
const calls: RecordedAnimateCall[] = [];
let originalAnimate: unknown;

function installAnimateStub(): void {
  originalAnimate = (
    HTMLElement.prototype as unknown as {
      animate?: (...args: unknown[]) => Animation;
    }
  ).animate;
  (HTMLElement.prototype as unknown as {
    animate: (
      keyframes: Keyframe[],
      options?: KeyframeAnimationOptions | number,
    ) => Animation;
  }).animate = function fakeAnimate(
    keyframes: Keyframe[],
    options?: KeyframeAnimationOptions | number,
  ): Animation {
    calls.push({ keyframes, options });
    const listeners: Record<string, Array<() => void>> = { finish: [], cancel: [] };
    const anim = {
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
    });
    return anim as unknown as Animation;
  };
}

function uninstallAnimateStub(): void {
  if (originalAnimate === undefined) {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
  } else {
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = originalAnimate;
  }
}

function mountEl(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

describe('transitions', () => {
  beforeEach(() => {
    calls.length = 0;
    installAnimateStub();
  });

  afterEach(() => {
    uninstallAnimateStub();
    document.body.replaceChildren();
  });

  it('fadeOut / fadeIn each invoke el.animate with opacity keyframes', async () => {
    const el = mountEl();
    await fadeOut(el, 200);
    await fadeIn(el, 200);
    expect(calls.length).toBe(2);
    expect(calls[0]!.keyframes[0]).toEqual({ opacity: '1' });
    expect(calls[0]!.keyframes[1]).toEqual({ opacity: '0' });
  });

  it('slideOut (left) uses translate3d keyframes', async () => {
    const el = mountEl();
    await slideOut(el, 'left', 200);
    expect(calls[0]!.keyframes[0]).toMatchObject({
      transform: 'translate3d(0,0,0)',
      opacity: '1',
    });
    expect(calls[0]!.keyframes[1]).toMatchObject({
      transform: 'translate3d(-100%, 0, 0)',
      opacity: '0',
    });
  });

  it('slideIn (up) uses translate3d Y keyframes', async () => {
    const el = mountEl();
    await slideIn(el, 'up', 200);
    expect(calls[0]!.keyframes[0]).toMatchObject({
      transform: 'translate3d(0, 100%, 0)',
    });
    expect(calls[0]!.keyframes[1]).toMatchObject({
      transform: 'translate3d(0,0,0)',
    });
  });

  it('wipeOut uses clip-path inset keyframes', async () => {
    const el = mountEl();
    await wipeOut(el, 200);
    expect(calls[0]!.keyframes[0]).toMatchObject({ clipPath: 'inset(0 0 0 0)' });
    expect(calls[0]!.keyframes[1]).toMatchObject({ clipPath: 'inset(0 100% 0 0)' });
  });

  it('wipeIn uses reverse inset keyframes', async () => {
    const el = mountEl();
    await wipeIn(el, 200);
    expect(calls[0]!.keyframes[0]).toMatchObject({ clipPath: 'inset(0 100% 0 0)' });
    expect(calls[0]!.keyframes[1]).toMatchObject({ clipPath: 'inset(0 0 0 0)' });
  });

  it('runTransition(FADE) runs outPhase then inPhase', async () => {
    const outgoing = mountEl();
    const incoming = mountEl();
    const transition: TransitionConfig = {
      type: TransitionType.FADE,
      durationMs: 400,
    };
    await runTransition(outgoing, incoming, transition);
    expect(calls.length).toBe(2);
    const outOpts = calls[0]!.options as KeyframeAnimationOptions;
    const inOpts = calls[1]!.options as KeyframeAnimationOptions;
    expect(outOpts.duration).toBe(200);
    expect(inOpts.duration).toBe(200);
  });

  it('runTransition with no outgoing skips the out phase', async () => {
    const incoming = mountEl();
    const transition: TransitionConfig = {
      type: TransitionType.SLIDE_LEFT,
      durationMs: 400,
    };
    await runTransition(null, incoming, transition);
    expect(calls.length).toBe(1);
  });

  it('runTransition(ZOOM_IN) zooms (transform scale), not fade', async () => {
    await runTransition(mountEl(), mountEl(), {
      type: TransitionType.ZOOM_IN,
      durationMs: 400,
    });
    expect(calls.length).toBe(2);
    expect(calls[0]!.keyframes[1]).toMatchObject({ transform: 'scale(0.9)' });
    expect(calls[1]!.keyframes[0]).toMatchObject({ transform: 'scale(0.85)' });
  });

  it('runTransition(ZOOM_OUT) scales from large', async () => {
    await runTransition(mountEl(), mountEl(), {
      type: TransitionType.ZOOM_OUT,
      durationMs: 400,
    });
    expect(calls[0]!.keyframes[1]).toMatchObject({ transform: 'scale(1.12)' });
    expect(calls[1]!.keyframes[0]).toMatchObject({ transform: 'scale(1.15)' });
  });

  it('runTransition(WIPE_RIGHT) uses mirrored clip-path inset', async () => {
    await runTransition(mountEl(), mountEl(), {
      type: TransitionType.WIPE_RIGHT,
      durationMs: 400,
    });
    expect(calls[0]!.keyframes[1]).toMatchObject({ clipPath: 'inset(0 0 0 100%)' });
    expect(calls[1]!.keyframes[0]).toMatchObject({ clipPath: 'inset(0 0 0 100%)' });
  });

  it('runTransition(FLIP) uses rotateY 3D keyframes', async () => {
    await runTransition(mountEl(), mountEl(), {
      type: TransitionType.FLIP,
      durationMs: 400,
    });
    expect(String(calls[0]!.keyframes[1]!.transform)).toContain('rotateY(90deg)');
    expect(String(calls[1]!.keyframes[0]!.transform)).toContain('rotateY(-90deg)');
  });

  it('runTransition(DISSOLVE) uses opacity + blur', async () => {
    await runTransition(mountEl(), mountEl(), {
      type: TransitionType.DISSOLVE,
      durationMs: 400,
    });
    expect(calls[0]!.keyframes[1]).toMatchObject({ filter: 'blur(6px)' });
    expect(calls[1]!.keyframes[0]).toMatchObject({ filter: 'blur(6px)' });
  });

  it('runTransition(NONE) runs no animations (instant cut)', async () => {
    await runTransition(mountEl(), mountEl(), {
      type: TransitionType.NONE,
      durationMs: 400,
    });
    expect(calls.length).toBe(0);
  });

  it('runTransition falls back to fade for an unknown type', async () => {
    await runTransition(mountEl(), mountEl(), {
      type: 'bogus' as TransitionType,
      durationMs: 400,
    });
    expect(calls.length).toBe(2);
    expect(calls[0]!.keyframes[0]).toEqual({ opacity: '1' });
    expect(calls[1]!.keyframes[0]).toEqual({ opacity: '0' });
  });
});
