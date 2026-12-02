import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * P2.1 PLAYER — mutual-confirmation pairing (PAIRING_REQUIRE_CONFIRMATION on).
 *
 * With the flag ON, `POST /v1/player/pairing-status` returns a three-arm union:
 *   { paired:false }                                  // waiting for a scan
 *   { paired:false, verifying:true, phrase }          // phase-1: phrase PEEK
 *   ({ paired:true } & PlayerPairBundle)              // phase-2: token bundle
 *
 * These tests pin the player half of the contract:
 *   1. verifying → the phrase is rendered PROMINENTLY and polling continues;
 *   2. paired   → persistAndFinish runs (token/screen/config stored, onPaired);
 *   3. phrase-expiry → after a verifying poll drops back to bare { paired:false }
 *      the player mints exactly one FRESH code (the consumed code is dead) and
 *      returns to the code view (phrase cleared).
 *
 * Rendered with `react-dom/client` into jsdom — same harness as
 * PairingScreen.spec.ts (the app has no @testing-library/react dep). `qrcode`
 * and the api/storage utils are mocked so nothing reaches the wire.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// --- Mock the network + storage + QR layers BEFORE importing the component. ---
const requestPairingCodeMock = vi.fn();
const pollPairingStatusMock: Mock = vi.fn();
const setStoredTokenMock = vi.fn();
const setStoredScreenMock = vi.fn();
const setStoredConfigMock = vi.fn();
const onPairedMock = vi.fn();

vi.mock('../../utils/api', () => {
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
    // Mode 4 — the ON-SCREEN mapping. The component must never paint a raw
    // transport message, so it renders this, not `describeError`.
    describeErrorForOperator: (e: unknown): string =>
      e instanceof ApiError && (e.code === 'NETWORK_ERROR' || e.status === 0)
        ? "Can't reach Vewport — check this screen's internet connection."
        : e instanceof Error
          ? e.message
          : String(e),
    pair: vi.fn(),
    requestPairingCode: (): Promise<unknown> => requestPairingCodeMock(),
    pollPairingStatus: (deviceId: string, signal?: AbortSignal): Promise<unknown> =>
      pollPairingStatusMock(deviceId, signal),
  };
});

vi.mock('../../utils/storage', () => ({
  setStoredToken: (t: string): void => setStoredTokenMock(t),
  setStoredScreen: (s: unknown): void => setStoredScreenMock(s),
  setStoredConfig: (c: unknown): void => setStoredConfigMock(c),
}));

vi.mock('../../utils/env', () => ({
  env: {
    appVersion: 'test',
    apiUrl: 'http://localhost',
    playerUrl: 'http://localhost',
    apiHost: 'localhost',
    portalHost: 'vewport.test',
    portalOrigin: 'https://vewport.test',
    debugLogging: false,
  },
}));

vi.mock('qrcode', () => ({
  default: { toDataURL: (): Promise<string> => Promise.resolve('data:image/png;base64,QR') },
}));

// Imported AFTER the mocks are registered.
import { PairingScreen } from '../PairingScreen';

let container: HTMLDivElement;
let root: Root;

function render(): void {
  act(() => {
    root.render(createElement(PairingScreen, { onPaired: onPairedMock }));
  });
}

function phraseText(): string | null {
  const el = container.querySelector<HTMLElement>(
    '[data-testid="pairing-verify-phrase"]',
  );
  return el ? (el.textContent ?? '') : null;
}

function countdownText(): string | null {
  const el = container.querySelector<HTMLElement>(
    '[data-testid="pairing-countdown"]',
  );
  return el ? (el.textContent ?? '') : null;
}

// Let queued microtasks (awaited poll/requestCode promises + setState) flush
// inside act() so the rendered tree reflects new state.
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

// A minimal but type-shaped PlayerPairBundle for the paired arm. The component
// only forwards token/screen/config to the storage setters, so the inner shapes
// need not be exhaustively valid for these UI-level tests.
const pairedBundle = {
  paired: true as const,
  token: 'tok-xyz',
  screen: { id: 'scr-1', slug: 'lobby' } as unknown,
  config: { heartbeatIntervalSeconds: 30 } as unknown,
};

describe('PairingScreen — P2.1 mutual-confirmation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-14T12:00:00.000Z'));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.clear();

    requestPairingCodeMock.mockReset();
    pollPairingStatusMock.mockReset();
    setStoredTokenMock.mockReset();
    setStoredScreenMock.mockReset();
    setStoredConfigMock.mockReset();
    onPairedMock.mockReset();

    // A long-lived code so the code-TTL re-roll never fires during these tests —
    // we want to isolate the verify/paired/phrase-expiry transitions.
    requestPairingCodeMock.mockResolvedValue({
      code: 'ABCDEF',
      deviceId: 'dev-1',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders the verification phrase prominently and keeps polling', async () => {
    pollPairingStatusMock.mockResolvedValue({
      paired: false,
      verifying: true,
      phrase: 'PURPLE-TIGER-42',
    });

    render();
    await flush();

    // Immediate first tick resolves to verifying → the phrase view is shown.
    expect(phraseText()).toBe('PURPLE-TIGER-42');
    // The code/countdown view is replaced by the confirm view.
    expect(countdownText()).toBeNull();
    // Not paired yet — no persistence, no onPaired.
    expect(setStoredTokenMock).not.toHaveBeenCalled();
    expect(onPairedMock).not.toHaveBeenCalled();

    // Polling continues underneath: another poll cycle keeps the phrase up.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await flush();
    expect(phraseText()).toBe('PURPLE-TIGER-42');
    expect(pollPairingStatusMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('persists the bundle and calls onPaired when the operator confirms (paired:true)', async () => {
    // First poll: verifying (phrase up). Next poll: paired (operator confirmed).
    pollPairingStatusMock
      .mockResolvedValueOnce({
        paired: false,
        verifying: true,
        phrase: 'GREEN-OTTER-7',
      })
      .mockResolvedValue(pairedBundle);

    render();
    await flush();
    expect(phraseText()).toBe('GREEN-OTTER-7');

    // Advance to the next poll tick → paired:true → persistAndFinish.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await flush();

    expect(setStoredTokenMock).toHaveBeenCalledWith('tok-xyz');
    expect(setStoredScreenMock).toHaveBeenCalledWith(pairedBundle.screen);
    expect(setStoredConfigMock).toHaveBeenCalledWith(pairedBundle.config);
    expect(onPairedMock).toHaveBeenCalledTimes(1);
  });

  it('re-requests a fresh code when the phrase expires (verifying → bare paired:false)', async () => {
    const second = {
      code: 'GHJKMN',
      deviceId: 'dev-2',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    };
    requestPairingCodeMock
      .mockResolvedValueOnce({
        code: 'ABCDEF',
        deviceId: 'dev-1',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      })
      .mockResolvedValueOnce(second);

    // First poll: verifying. Then the phrase lapses server-side → bare
    // { paired:false } on the next poll.
    pollPairingStatusMock
      .mockResolvedValueOnce({
        paired: false,
        verifying: true,
        phrase: 'BLUE-FOX-99',
      })
      .mockResolvedValue({ paired: false });

    render();
    await flush();

    expect(phraseText()).toBe('BLUE-FOX-99');
    expect(requestPairingCodeMock).toHaveBeenCalledTimes(1);

    // Next poll returns bare paired:false → phrase expired → mint a fresh code.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await flush();

    expect(requestPairingCodeMock).toHaveBeenCalledTimes(2);
    // Phrase view is gone; the new code's countdown view is back.
    expect(phraseText()).toBeNull();
    expect(countdownText()).not.toBeNull();
    // No bind happened.
    expect(setStoredTokenMock).not.toHaveBeenCalled();
    expect(onPairedMock).not.toHaveBeenCalled();
  });
});
