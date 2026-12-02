import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FullscreenToggle } from '../FullscreenToggle';
import { unlockEmergencyAudio } from '../../utils/audio-unlock';

/**
 * "Force fullscreen (auto)" — per-screen operator setting delivered as the
 * `forceFullscreen` prop (PlayerView passes `config.screen.forceFullscreen ===
 * true`). Pinned guarantees:
 *
 *   1. force ON: any pointerdown / non-Escape keydown while NOT fullscreen
 *      attempts `requestFullscreen`; the Escape keydown is excluded (it is the
 *      exit gesture — re-entering on it would ricochet the exit back in).
 *   2. force OFF / omitted: gestures NEVER call requestFullscreen — today's
 *      behavior byte-identical (regression guard).
 *   3. Exit → next gesture re-enters (persistent listeners run above the
 *      render gate, so they outlive the button).
 *   4. `F` is enter-only while forced (no exit); toggles normally when off.
 *   5. The one-shot button is suppressed while forced.
 *   6. Live prop flip ON→OFF never programmatically exits and stops re-entry.
 *   7. The emergency-audio prime keeps firing from the same gestures in both
 *      modes.
 *
 * jsdom has no Fullscreen API: requestFullscreen/exitFullscreen are stubbed
 * and `document.fullscreenElement` is simulated via a configurable getter +
 * manual `fullscreenchange` dispatch. Harness mirrors DisconnectButton.spec.ts
 * (react-dom/client + createElement + act; no @testing-library).
 */

vi.mock('../../utils/audio-unlock', () => ({
  unlockEmergencyAudio: vi.fn(),
}));

// React 18's act() flag — keeps state flushes deterministic.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
let fsElement: Element | null;
let requestFs: Mock;
let exitFs: Mock;

function renderToggle(props?: { forceFullscreen?: boolean }): void {
  act(() => {
    root.render(createElement(FullscreenToggle, props ?? {}));
  });
}

function queryButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(
    '[data-testid="player-fullscreen-toggle"]',
  );
}

function pointerdown(): void {
  act(() => {
    window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
}

function keydown(key: string): void {
  act(() => {
    window.dispatchEvent(
      new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  });
}

/** Simulate the browser entering/leaving fullscreen (native Esc included). */
function setFullscreen(el: Element | null): void {
  act(() => {
    fsElement = el;
    document.dispatchEvent(new Event('fullscreenchange'));
  });
}

describe('FullscreenToggle — force fullscreen (auto)', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    fsElement = null;
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => fsElement,
    });
    requestFs = vi.fn(() => Promise.resolve());
    exitFs = vi.fn(() => Promise.resolve());
    (
      document.documentElement as HTMLElement & { requestFullscreen: () => Promise<void> }
    ).requestFullscreen = requestFs as unknown as () => Promise<void>;
    (
      document as Document & { exitFullscreen: () => Promise<void> }
    ).exitFullscreen = exitFs as unknown as () => Promise<void>;

    (unlockEmergencyAudio as Mock).mockClear();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
    Reflect.deleteProperty(document, 'exitFullscreen');
    vi.restoreAllMocks();
  });

  it('force ON: a window pointerdown while not fullscreen calls requestFullscreen once', () => {
    renderToggle({ forceFullscreen: true });

    pointerdown();

    expect(requestFs).toHaveBeenCalledTimes(1);
  });

  it('force ON: a non-Escape keydown enters; the Escape keydown does NOT', () => {
    renderToggle({ forceFullscreen: true });

    keydown('Escape');
    expect(requestFs).not.toHaveBeenCalled();

    keydown('a');
    expect(requestFs).toHaveBeenCalledTimes(1);
  });

  it('force OFF (and omitted): gestures never call requestFullscreen (regression guard)', () => {
    renderToggle({ forceFullscreen: false });
    pointerdown();
    keydown('a');
    expect(requestFs).not.toHaveBeenCalled();

    act(() => {
      root.render(createElement(FullscreenToggle));
    });
    pointerdown();
    expect(requestFs).not.toHaveBeenCalled();
  });

  it('force ON: after an exit, the NEXT qualifying gesture re-enters', () => {
    renderToggle({ forceFullscreen: true });

    pointerdown();
    expect(requestFs).toHaveBeenCalledTimes(1);
    setFullscreen(document.documentElement);

    // While fullscreen, gestures do not re-request.
    requestFs.mockClear();
    pointerdown();
    expect(requestFs).not.toHaveBeenCalled();

    // Native exit (Esc / remote Back) → next gesture re-enters.
    setFullscreen(null);
    pointerdown();
    expect(requestFs).toHaveBeenCalledTimes(1);
  });

  it('force ON suppresses the one-shot button; OFF renders it', () => {
    renderToggle({ forceFullscreen: true });
    expect(queryButton()).toBeNull();

    act(() => {
      root.render(createElement(FullscreenToggle, { forceFullscreen: false }));
    });
    expect(queryButton()).not.toBeNull();
  });

  it('force ON + fullscreen: F is swallowed (no exit, no re-request)', () => {
    renderToggle({ forceFullscreen: true });
    setFullscreen(document.documentElement);
    requestFs.mockClear();

    keydown('F');

    expect(exitFs).not.toHaveBeenCalled();
    expect(requestFs).not.toHaveBeenCalled();
  });

  it('force OFF: F still toggles (enter, then exit)', () => {
    renderToggle({ forceFullscreen: false });

    keydown('f');
    expect(requestFs).toHaveBeenCalledTimes(1);

    setFullscreen(document.documentElement);
    keydown('f');
    expect(exitFs).toHaveBeenCalledTimes(1);
  });

  it('live flip ON→OFF while fullscreen: never exits programmatically, and re-entry stops', () => {
    renderToggle({ forceFullscreen: true });
    pointerdown();
    setFullscreen(document.documentElement);

    act(() => {
      root.render(createElement(FullscreenToggle, { forceFullscreen: false }));
    });
    expect(exitFs).not.toHaveBeenCalled();

    setFullscreen(null);
    requestFs.mockClear();
    pointerdown();
    expect(requestFs).not.toHaveBeenCalled();
  });

  it('primes the emergency-audio pipeline on gestures in BOTH modes', () => {
    renderToggle({ forceFullscreen: true });
    pointerdown();
    keydown('a');
    expect(unlockEmergencyAudio).toHaveBeenCalledTimes(2);

    (unlockEmergencyAudio as Mock).mockClear();
    act(() => {
      root.render(createElement(FullscreenToggle, { forceFullscreen: false }));
    });
    pointerdown();
    expect(unlockEmergencyAudio).toHaveBeenCalledTimes(1);
  });
});
