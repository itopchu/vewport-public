import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * T0-3 — a deterministic render crash must NOT reload a live screen every 10
 * seconds forever, and a production screen must never paint the raw exception.
 *
 * These tests pin both halves of the fix:
 *   1. the persisted crash budget (same per-URL localStorage bucket as the
 *      playback watchdog): crashes 1–3 each schedule the self-heal reload,
 *      the 4th within the hour does NOT — it holds the standby card;
 *   2. the rendered text is non-technical: the screen name + a calm line,
 *      never the exception message (debug builds excepted).
 *
 * Harness mirrors PairingScreen.spec.ts — `react-dom/client` into jsdom (the
 * app has no @testing-library/react dep). A "reload" is simulated by
 * unmounting and mounting a FRESH tree: that is exactly what the real reload
 * does — in-memory boundary state gone, localStorage kept.
 *
 * `reloadNow` is spied on the prototype (jsdom's `window.location` is
 * non-configurable, and the seam IS the contract — same idiom as
 * PlayerEngine.watchdog.spec.ts).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// The boundary POSTs a diagnostic on every catch — keep it off the wire.
const postDiagnosticMock = vi.fn(() => Promise.resolve(undefined));
vi.mock('../../utils/api', () => ({
  postDiagnostic: (): Promise<unknown> => postDiagnosticMock(),
}));

// Production gate: `debugLogging` false = the raw message must not be painted.
const mockEnv = vi.hoisted(() => ({ debugLogging: false }));
vi.mock('../../utils/env', () => ({ env: mockEnv }));

import { ErrorBoundary } from '../ErrorBoundary';
import { CRASH_RELOAD_BUDGET } from '../../utils/crash-storage';
import { STORAGE_KEYS } from '../../utils/constants';

const CRASH_MESSAGE = 'Cannot read properties of undefined (reading "xY7z")';

/** A child that throws on every render — the deterministic crash. */
function Boom(): ReactNode {
  throw new Error(CRASH_MESSAGE);
}

/** Prototype seam — private on the class, reachable for the spy. */
interface ReloadSeam {
  reloadNow: () => void;
}

describe('ErrorBoundary — persisted crash-reload budget (T0-3)', () => {
  let container: HTMLElement;
  let root: Root | null;
  let reloadSpy: MockInstance;
  let consoleErrorSpy: MockInstance;

  /** Mount a fresh boundary around the crashing child — one "boot". */
  function boot(): void {
    const previous = root;
    if (previous) {
      act(() => {
        previous.unmount();
      });
    }
    root = createRoot(container);
    act(() => {
      root?.render(createElement(ErrorBoundary, null, createElement(Boom)));
    });
  }

  beforeEach(() => {
    window.localStorage.clear();
    mockEnv.debugLogging = false;
    postDiagnosticMock.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = null;
    vi.useFakeTimers();
    reloadSpy = vi
      .spyOn(ErrorBoundary.prototype as unknown as ReloadSeam, 'reloadNow')
      .mockImplementation(() => undefined);
    // React logs every boundary catch through console.error — keep the
    // suite output readable without hiding real assertions.
    consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    container.remove();
    reloadSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    vi.useRealTimers();
    window.localStorage.clear();
  });

  it('reloads once per crash for the first three crashes within the hour', () => {
    for (let crash = 1; crash <= CRASH_RELOAD_BUDGET; crash += 1) {
      boot();
      expect(reloadSpy).toHaveBeenCalledTimes(crash - 1);
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(reloadSpy).toHaveBeenCalledTimes(crash);
    }
  });

  it('stops reloading on the crash after the budget and holds the standby card', () => {
    for (let crash = 1; crash <= CRASH_RELOAD_BUDGET; crash += 1) {
      boot();
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
    }
    expect(reloadSpy).toHaveBeenCalledTimes(CRASH_RELOAD_BUDGET);

    // Crash 4 within the same hour: no countdown, no reload — for a full hour.
    boot();
    expect(container.textContent).toContain('Standing by');
    expect(container.textContent).not.toContain('Resuming in');
    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000);
    });
    expect(reloadSpy).toHaveBeenCalledTimes(CRASH_RELOAD_BUDGET);
  });

  it('re-arms after a clean hour (the budget window forgets old crashes)', () => {
    for (let crash = 1; crash <= CRASH_RELOAD_BUDGET; crash += 1) {
      boot();
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
    }
    // An hour of healthy playback ages every recorded crash out of the window.
    act(() => {
      vi.advanceTimersByTime(61 * 60 * 1000);
    });
    boot();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(reloadSpy).toHaveBeenCalledTimes(CRASH_RELOAD_BUDGET + 1);
  });

  it('persists the budget in the per-URL player bucket, not a parallel key', () => {
    boot();
    expect(STORAGE_KEYS.crash).toMatch(/^vewport\.player\..+\.crash$/);
    expect(window.localStorage.getItem(STORAGE_KEYS.crash)).not.toBeNull();
  });

  it('never paints the raw exception on a production screen', () => {
    boot();
    expect(container.textContent).not.toContain(CRASH_MESSAGE);
    expect(container.textContent).not.toContain('crashed');
    expect(container.textContent).toContain('Reconnecting');
    expect(container.textContent).toContain('Resuming in 10 seconds');
    // …but it is still reported as a diagnostic (config absent here, so the
    // POST short-circuits — the catch path itself is what must not throw).
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('shows the raw exception only in a debug build', () => {
    mockEnv.debugLogging = true;
    boot();
    expect(container.textContent).toContain(CRASH_MESSAGE);
  });
});
