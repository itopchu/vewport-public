import { TransitionType, type TransitionConfig } from '@vewport/shared-types';

/**
 * Transition primitives implemented via the Web Animations API. Lives in
 * `packages/renderer` so the admin web app's `PlaylistPreview` can reuse
 * them without pulling GSAP into the web bundle (Decision #78).
 *
 * Each primitive returns a promise that resolves when the animation
 * finishes. Easing is `ease-in-out` for symmetry between out + in halves.
 *
 * The element must have `transform-origin: 0 0` set before the animation
 * runs — the stage layers set this up at creation time.
 */
const EASING = 'cubic-bezier(0.22, 0.61, 0.36, 1)'; // ease-out-ish

function run(
  el: HTMLElement,
  keyframes: Keyframe[],
  durationMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    if (!el.animate || durationMs <= 0) {
      Object.assign(el.style, keyframes[keyframes.length - 1] as Partial<CSSStyleDeclaration>);
      resolve();
      return;
    }
    const animation = el.animate(keyframes, {
      duration: durationMs,
      easing: EASING,
      fill: 'forwards',
    });
    const done = (): void => {
      animation.removeEventListener('finish', done);
      animation.removeEventListener('cancel', done);
      resolve();
    };
    animation.addEventListener('finish', done);
    animation.addEventListener('cancel', done);
  });
}

export function fadeOut(el: HTMLElement, durationMs: number): Promise<void> {
  return run(
    el,
    [{ opacity: '1' }, { opacity: '0' }],
    durationMs,
  );
}

export function fadeIn(el: HTMLElement, durationMs: number): Promise<void> {
  return run(
    el,
    [{ opacity: '0' }, { opacity: '1' }],
    durationMs,
  );
}

function slideOffsets(
  direction: 'left' | 'right' | 'up' | 'down',
): { out: string; in: string } {
  switch (direction) {
    case 'left':
      return { out: 'translate3d(-100%, 0, 0)', in: 'translate3d(100%, 0, 0)' };
    case 'right':
      return { out: 'translate3d(100%, 0, 0)', in: 'translate3d(-100%, 0, 0)' };
    case 'up':
      return { out: 'translate3d(0, -100%, 0)', in: 'translate3d(0, 100%, 0)' };
    case 'down':
      return { out: 'translate3d(0, 100%, 0)', in: 'translate3d(0, -100%, 0)' };
  }
}

export function slideOut(
  el: HTMLElement,
  direction: 'left' | 'right' | 'up' | 'down',
  durationMs: number,
): Promise<void> {
  const { out } = slideOffsets(direction);
  return run(
    el,
    [{ transform: 'translate3d(0,0,0)', opacity: '1' }, { transform: out, opacity: '0' }],
    durationMs,
  );
}

export function slideIn(
  el: HTMLElement,
  direction: 'left' | 'right' | 'up' | 'down',
  durationMs: number,
): Promise<void> {
  const { in: start } = slideOffsets(direction);
  return run(
    el,
    [{ transform: start, opacity: '0' }, { transform: 'translate3d(0,0,0)', opacity: '1' }],
    durationMs,
  );
}

export function wipeOut(
  el: HTMLElement,
  durationMs: number,
  direction: 'left' | 'right' = 'left',
): Promise<void> {
  // WIPE_LEFT clips from the right edge inward; WIPE_RIGHT mirrors from the left.
  const to = direction === 'left' ? 'inset(0 100% 0 0)' : 'inset(0 0 0 100%)';
  return run(el, [{ clipPath: 'inset(0 0 0 0)' }, { clipPath: to }], durationMs);
}

export function wipeIn(
  el: HTMLElement,
  durationMs: number,
  direction: 'left' | 'right' = 'left',
): Promise<void> {
  const from = direction === 'left' ? 'inset(0 100% 0 0)' : 'inset(0 0 0 100%)';
  return run(el, [{ clipPath: from }, { clipPath: 'inset(0 0 0 0)' }], durationMs);
}

/**
 * Zoom: `mode: 'in'` grows the incoming layer from small (and recedes the
 * outgoing); `mode: 'out'` shrinks the incoming from large (and advances the
 * outgoing). Both fade for a clean blend on any background.
 */
export function zoomOut(
  el: HTMLElement,
  durationMs: number,
  mode: 'in' | 'out' = 'in',
): Promise<void> {
  const to = mode === 'in' ? 'scale(0.9)' : 'scale(1.12)';
  return run(
    el,
    [{ transform: 'scale(1)', opacity: '1' }, { transform: to, opacity: '0' }],
    durationMs,
  );
}

export function zoomIn(
  el: HTMLElement,
  durationMs: number,
  mode: 'in' | 'out' = 'in',
): Promise<void> {
  const from = mode === 'in' ? 'scale(0.85)' : 'scale(1.15)';
  return run(
    el,
    [{ transform: from, opacity: '0' }, { transform: 'scale(1)', opacity: '1' }],
    durationMs,
  );
}

/** Flip: a 3D card-turn on the Y axis (perspective baked in so it reads as depth). */
export function flipOut(el: HTMLElement, durationMs: number): Promise<void> {
  return run(
    el,
    [
      { transform: 'perspective(1200px) rotateY(0deg)', opacity: '1' },
      { transform: 'perspective(1200px) rotateY(90deg)', opacity: '0' },
    ],
    durationMs,
  );
}

export function flipIn(el: HTMLElement, durationMs: number): Promise<void> {
  return run(
    el,
    [
      { transform: 'perspective(1200px) rotateY(-90deg)', opacity: '0' },
      { transform: 'perspective(1200px) rotateY(0deg)', opacity: '1' },
    ],
    durationMs,
  );
}

/** Dissolve: opacity + a soft blur, distinct from a clean fade. */
export function dissolveOut(el: HTMLElement, durationMs: number): Promise<void> {
  return run(
    el,
    [{ opacity: '1', filter: 'blur(0px)' }, { opacity: '0', filter: 'blur(6px)' }],
    durationMs,
  );
}

export function dissolveIn(el: HTMLElement, durationMs: number): Promise<void> {
  return run(
    el,
    [{ opacity: '0', filter: 'blur(6px)' }, { opacity: '1', filter: 'blur(0px)' }],
    durationMs,
  );
}

/**
 * Run the chosen transition between an outgoing and incoming element.
 * `outgoing` may be null on first mount (no animation out, just in).
 */
export async function runTransition(
  outgoing: HTMLElement | null,
  incoming: HTMLElement,
  transition: TransitionConfig,
): Promise<void> {
  const { type, durationMs } = transition;
  const half = Math.max(50, Math.floor(durationMs / 2));

  const outPhase = (): Promise<void> => {
    if (!outgoing) return Promise.resolve();
    switch (type) {
      case TransitionType.NONE:
        return Promise.resolve();
      case TransitionType.FADE:
        return fadeOut(outgoing, half);
      case TransitionType.SLIDE_LEFT:
        return slideOut(outgoing, 'left', half);
      case TransitionType.SLIDE_RIGHT:
        return slideOut(outgoing, 'right', half);
      case TransitionType.SLIDE_UP:
        return slideOut(outgoing, 'up', half);
      case TransitionType.SLIDE_DOWN:
        return slideOut(outgoing, 'down', half);
      case TransitionType.ZOOM_IN:
        return zoomOut(outgoing, half, 'in');
      case TransitionType.ZOOM_OUT:
        return zoomOut(outgoing, half, 'out');
      case TransitionType.WIPE_LEFT:
        return wipeOut(outgoing, half, 'left');
      case TransitionType.WIPE_RIGHT:
        return wipeOut(outgoing, half, 'right');
      case TransitionType.FLIP:
        return flipOut(outgoing, half);
      case TransitionType.DISSOLVE:
        return dissolveOut(outgoing, half);
      default:
        return fadeOut(outgoing, half);
    }
  };

  const inPhase = (): Promise<void> => {
    switch (type) {
      case TransitionType.NONE:
        incoming.style.opacity = '1';
        return Promise.resolve();
      case TransitionType.FADE:
        return fadeIn(incoming, half);
      case TransitionType.SLIDE_LEFT:
        return slideIn(incoming, 'left', half);
      case TransitionType.SLIDE_RIGHT:
        return slideIn(incoming, 'right', half);
      case TransitionType.SLIDE_UP:
        return slideIn(incoming, 'up', half);
      case TransitionType.SLIDE_DOWN:
        return slideIn(incoming, 'down', half);
      case TransitionType.ZOOM_IN:
        return zoomIn(incoming, half, 'in');
      case TransitionType.ZOOM_OUT:
        return zoomIn(incoming, half, 'out');
      case TransitionType.WIPE_LEFT:
        return wipeIn(incoming, half, 'left');
      case TransitionType.WIPE_RIGHT:
        return wipeIn(incoming, half, 'right');
      case TransitionType.FLIP:
        return flipIn(incoming, half);
      case TransitionType.DISSOLVE:
        return dissolveIn(incoming, half);
      default:
        return fadeIn(incoming, half);
    }
  };

  await outPhase();
  await inPhase();
}
