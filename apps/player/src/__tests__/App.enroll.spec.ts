import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { createElement, act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PlayerConfig, Screen } from '@vewport/shared-types';

/**
 * P3.3 — the player `?enroll=<token>` no-code provisioning deep link.
 *
 * These tests pin the App boot state machine for the enroll flow end-to-end
 * against the REAL boot.ts / storage.ts / constants.ts (only the network layer
 * `api.enroll` is mocked), so the storage path, param-strip, and
 * reload-idempotence are exercised the same way they run in the browser:
 *
 *   1. A valid `?enroll=<token>` on a fresh device → calls enroll() once,
 *      persists `{ token, screen, config }`, STRIPS the param from the URL, and
 *      boots straight to the PlayerView (no flash of the PairingScreen).
 *   2. A RELOAD after a successful enroll (param already stripped, token stored)
 *      does NOT call enroll() again and boots paired.
 *   3. An invalid token (server 410) → falls back to the PairingScreen, with the
 *      dead param stripped and no retry loop.
 *
 * Rendered with `react-dom/client` into jsdom — same harness as
 * PairingScreen.spec.ts (the app has no @testing-library/react dep).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// --- Mock ONLY the network layer; storage/boot/constants stay real. ----------
const enrollMock: Mock = vi.fn();

vi.mock('../utils/api', () => {
  class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError,
    describeError: (e: unknown): string =>
      e instanceof Error ? e.message : String(e),
    // The PairingScreen (rendered in the fallback case) pulls these on mount.
    // Keep them inert so the unpaired branch doesn't reach the wire.
    pair: vi.fn(),
    requestPairingCode: vi.fn(() => new Promise<never>(() => undefined)),
    pollPairingStatus: vi.fn(() => new Promise<never>(() => undefined)),
    enroll: (token: string, opts?: unknown): Promise<unknown> =>
      enrollMock(token, opts),
  };
});

// PlayerView reaches into the engine/socket on mount; stub it to a marker so the
// "booted paired" assertion doesn't drag the whole render stack into the test.
vi.mock('../components/PlayerView', () => ({
  PlayerView: ({ token }: { token: string }): JSX.Element =>
    createElement('div', { 'data-testid': 'player-view', 'data-token': token }),
}));

// QR generation in the (fallback) PairingScreen is async + irrelevant here.
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(() => Promise.resolve('data:image/png;base64,')) },
}));

import { App } from '../App';
import {
  getStoredConfig,
  getStoredScreen,
  getStoredToken,
} from '../utils/storage';

const TOKEN_PARAM = 'enrolltoken-abcdef-0123456789';

const fakeScreen = (slug: string): Screen =>
  ({ id: 'scr_1', slug, name: 'Lobby' } as unknown as Screen);
const fakeConfig = (): PlayerConfig =>
  ({ screenId: 'scr_1' } as unknown as PlayerConfig);

function setEnrollUrl(token: string): void {
  // Bare player URL (no slug) carrying the enroll deep link.
  window.history.replaceState(null, '', '/?enroll=' + token);
}

function flush(): Promise<void> {
  // Let the microtask queue (the awaited enroll() promise + the state flush it
  // schedules) settle.
  return act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('App — ?enroll= deep link (P3.3)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    enrollMock.mockReset();
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  // Render under StrictMode — exactly like production main.tsx — so the dev
  // double-invoke of effects is exercised. The single-use enroll must still POST
  // exactly once (enrollStartedRef latch) and the successful bundle must commit
  // even across StrictMode's mount→cleanup→remount.
  function mount(): void {
    root = createRoot(container);
    act(() => {
      root.render(createElement(StrictMode, null, createElement(App)));
    });
  }

  it('valid enroll: persists the bundle, strips the param, and boots paired', async () => {
    enrollMock.mockResolvedValue({
      token: 'screen-token-xyz',
      screen: fakeScreen('lobby-1-GGMP'),
      config: fakeConfig(),
    });
    setEnrollUrl(TOKEN_PARAM);

    mount();

    // First paint is the "Enrolling…" splash, not the pairing screen.
    expect(container.querySelector('[data-testid="player-view"]')).toBeNull();
    expect(container.textContent).toContain('Enrolling');

    await flush();

    // enroll() called exactly once with the deep-link token.
    expect(enrollMock).toHaveBeenCalledTimes(1);
    expect(enrollMock).toHaveBeenCalledWith(TOKEN_PARAM, undefined);

    // Bundle persisted on the real storage path.
    expect(getStoredToken()).toBe('screen-token-xyz');
    expect(getStoredScreen()?.slug).toBe('lobby-1-GGMP');
    expect(getStoredConfig()).not.toBeNull();

    // Param stripped from the URL (idempotent — gone for good).
    expect(window.location.search).toBe('');
    expect(new URLSearchParams(window.location.search).has('enroll')).toBe(false);

    // Booted straight to playback with the minted screen token.
    const view = container.querySelector('[data-testid="player-view"]');
    expect(view).not.toBeNull();
    expect(view?.getAttribute('data-token')).toBe('screen-token-xyz');
  });

  it('a reload after a successful enroll does NOT re-enroll', async () => {
    enrollMock.mockResolvedValue({
      token: 'screen-token-xyz',
      screen: fakeScreen('lobby-1-GGMP'),
      config: fakeConfig(),
    });
    setEnrollUrl(TOKEN_PARAM);

    mount();
    await flush();
    expect(enrollMock).toHaveBeenCalledTimes(1);

    // Simulate a reload: tear down + re-mount with the SAME (stripped) URL and
    // the SAME localStorage — exactly the state after the first enroll landed.
    act(() => {
      root.unmount();
    });
    enrollMock.mockClear();

    root = createRoot(container);
    act(() => {
      root.render(createElement(App));
    });
    await flush();

    // The stored token wins; no second enroll POST (the single-use token is spent).
    expect(enrollMock).not.toHaveBeenCalled();
    const view = container.querySelector('[data-testid="player-view"]');
    expect(view?.getAttribute('data-token')).toBe('screen-token-xyz');
  });

  it('invalid enroll (410): falls back to the PairingScreen, no loop', async () => {
    enrollMock.mockRejectedValue(
      Object.assign(new Error('Gone'), { status: 410, code: 'GONE' }),
    );
    setEnrollUrl(TOKEN_PARAM);

    mount();
    await flush();

    expect(enrollMock).toHaveBeenCalledTimes(1);
    // Nothing persisted.
    expect(getStoredToken()).toBeNull();
    // Dead param stripped so a reload doesn't re-attempt the spent token.
    expect(new URLSearchParams(window.location.search).has('enroll')).toBe(false);
    // Dropped to the pairing screen (no PlayerView, no stuck "Enrolling…").
    expect(container.querySelector('[data-testid="player-view"]')).toBeNull();
    expect(container.textContent).not.toContain('Enrolling');
    expect(container.textContent).toContain('Add this screen');
  });

  it('no enroll param on a fresh device: shows the PairingScreen directly', async () => {
    window.history.replaceState(null, '', '/');

    mount();
    await flush();

    expect(enrollMock).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="player-view"]')).toBeNull();
    expect(container.textContent).toContain('Add this screen');
  });
});
