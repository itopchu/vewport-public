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
 * P1.4 — the on-screen pairing code carries a short, ROTATING TTL, so the
 * player must (a) show the operator a VISIBLE countdown derived from the
 * response `expiresAt`, and (b) re-request a fresh code when the current one
 * expires while still unpaired. These tests pin both:
 *   1. the countdown text decrements once a second from `expiresAt`;
 *   2. at expiry the existing poll loop re-requests exactly one fresh code
 *      (no double-fetch) and the countdown picks up the new `expiresAt`.
 *
 * Rendered with `react-dom/client` into jsdom (the app has no
 * @testing-library/react dep) — same harness as DisconnectButton.spec.ts.
 *
 * `qrcode` and the api/storage utils are mocked so nothing reaches the wire and
 * the QR effect resolves synchronously-enough under fake timers.
 */

// React 18's act() flag — silences the "not wrapped in act(...)" warning and
// keeps state flushes deterministic.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// --- Mock the network + storage + QR layers BEFORE importing the component. ---
const requestPairingCodeMock = vi.fn();
const pollPairingStatusMock: Mock = vi.fn();

vi.mock('../../utils/api', () => {
  // Re-declare the error class locally — the component does `instanceof ApiError`.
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
    // Consumed by the DeviceAuthPicker child once a chooseOnDevice claim
    // arrives; a resolved empty list keeps that render path inert here.
    listDeviceAuthScreens: (): Promise<unknown> =>
      Promise.resolve({ organizationName: 'Acme', screens: [] }),
    bindDeviceAuth: vi.fn(),
  };
});

vi.mock('../../utils/storage', () => ({
  setStoredToken: vi.fn(),
  setStoredScreen: vi.fn(),
  setStoredConfig: vi.fn(),
}));

vi.mock('../../utils/env', () => ({
  env: {
    appVersion: 'test',
    apiUrl: 'http://localhost',
    playerUrl: 'http://localhost',
    // A2/A3 — the pairing copy names the dashboard host; A11 — the field
    // diagnostics line names the API host. Both come from env, never a literal.
    apiHost: 'localhost',
    portalHost: 'vewport.test',
    // Full origin for the claim deep link the QR encodes. Kept in lockstep
    // with `portalHost` above, as the real env derives both from one source.
    portalOrigin: 'https://vewport.test',
    // Raw failure text is painted only in a debug build; keep it off here so
    // the tests exercise the production (plain-language-only) rendering.
    debugLogging: false,
  },
}));

// Captures every payload handed to the QR encoder so tests can assert WHAT
// the QR encodes (the claim deep link), not just that one rendered.
const qrPayloads: string[] = [];
vi.mock('qrcode', () => ({
  default: {
    toDataURL: (payload: string): Promise<string> => {
      qrPayloads.push(payload);
      return Promise.resolve('data:image/png;base64,QR');
    },
  },
}));

// Imported AFTER the mocks are registered.
import { PairingScreen } from '../PairingScreen';
// The MOCKED ApiError class — the component narrows with `instanceof`, so a
// test failure must be a real instance of THIS class, not a look-alike.
import { ApiError } from '../../utils/api';

let container: HTMLDivElement;
let root: Root;

function render(): void {
  act(() => {
    root.render(createElement(PairingScreen, { onPaired: vi.fn() }));
  });
}

function countdownText(): string {
  const el = container.querySelector<HTMLElement>(
    '[data-testid="pairing-countdown"]',
  );
  if (!el) throw new Error('countdown not rendered');
  return el.textContent ?? '';
}

function diagnosticsText(): string {
  const el = container.querySelector<HTMLElement>(
    '[data-testid="pairing-diagnostics"]',
  );
  if (!el) throw new Error('field diagnostics not rendered');
  return el.textContent ?? '';
}

// Let queued microtasks (the awaited requestPairingCode promise + setState)
// flush inside act() so the rendered tree reflects the new code.
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('PairingScreen — P1.4 rotating-code countdown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-14T12:00:00.000Z'));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    // No code stored → the component mints a fresh one on mount.
    window.localStorage.clear();

    qrPayloads.length = 0;
    requestPairingCodeMock.mockReset();
    pollPairingStatusMock.mockReset();
    pollPairingStatusMock.mockResolvedValue({ paired: false });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('switches to the on-screen picker when the poll delivers a device-auth claim (I-38)', async () => {
    requestPairingCodeMock.mockResolvedValue({
      code: 'ABCDEF',
      deviceId: 'dev-1',
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    });
    pollPairingStatusMock.mockResolvedValue({
      paired: false,
      chooseOnDevice: true,
      sessionToken: 'sess-1',
      organizationName: 'Acme',
    });

    render();
    await flush();
    // First poll tick fires immediately inside the poll effect.
    await flush();

    expect(
      container.querySelector('[data-testid="device-auth-picker"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain('Choose a screen for this display');
  });

  it('encodes the dashboard claim deep link (not the bare code) in the QR', async () => {
    requestPairingCodeMock.mockResolvedValue({
      code: 'ABCDEF',
      deviceId: 'dev-1',
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    });

    render();
    await flush();

    // Phone-native path: any camera app opens the claim page with the code
    // prefilled. The dashboard's in-app scanner extracts the `code=` param
    // from the same payload, so one QR serves both flows.
    expect(qrPayloads).toContain('https://vewport.test/claim?code=ABCDEF');
  });

  it('shows a countdown derived from expiresAt and decrements it once a second', async () => {
    // Code valid for 30s from "now".
    requestPairingCodeMock.mockResolvedValue({
      code: 'ABCDEF',
      deviceId: 'dev-1',
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });

    render();
    await flush();

    expect(countdownText()).toBe('Code refreshes in 30s');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(countdownText()).toBe('Code refreshes in 29s');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(countdownText()).toBe('Code refreshes in 24s');

    // Exactly one code request so far (the initial mint) — the countdown ticking
    // must NOT itself fetch.
    expect(requestPairingCodeMock).toHaveBeenCalledTimes(1);
  });

  it('re-requests a fresh code at expiry (exactly once via the poll loop) and the countdown picks up the new TTL', async () => {
    const first = {
      code: 'ABCDEF',
      deviceId: 'dev-1',
      expiresAt: new Date(Date.now() + 4_000).toISOString(),
    };
    const second = {
      code: 'GHJKMN',
      deviceId: 'dev-2',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    requestPairingCodeMock
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);

    render();
    await flush();

    expect(countdownText()).toBe('Code refreshes in 4s');
    expect(requestPairingCodeMock).toHaveBeenCalledTimes(1);

    // Mid-life: the 2s poll tick finds the code NOT yet expired → no re-request,
    // countdown keeps decrementing. Wiring the countdown to the existing poll
    // loop (not a second fetch) is the whole point — assert no extra request.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(countdownText()).toBe('Code refreshes in 2s');
    expect(requestPairingCodeMock).toHaveBeenCalledTimes(1);

    // Advance past expiry. The poll loop (2s cadence) hits a tick where
    // `Date.now() >= expiresAt` and re-requests exactly one fresh code — the
    // countdown owns the visible ticking, the poll loop owns the re-roll, so
    // there is NO double-fetch.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await flush();

    expect(requestPairingCodeMock).toHaveBeenCalledTimes(2);
    // Countdown now reflects the freshly-minted code. Its `expiresAt` is an
    // ABSOLUTE timestamp fixed at setup (now + 60s); ~4s of fake time has
    // elapsed by the time it is minted, so the live remaining is 56s — proving
    // the countdown tracks the new code's real expiry, not a hardcoded value.
    expect(countdownText()).toBe('Code refreshes in 56s');
  });
});

/**
 * MODE 4 — a pairing network error used to paint `describeError(err)`, which
 * is `err.message` verbatim: for a NETWORK_ERROR that is literally "Failed to
 * fetch" in Chromium. This screen hangs on a wall in a shop; a raw fetch
 * string there is a business-visible failure.
 *
 * A2/A3/A11 are pinned alongside: the copy must name the dashboard HOST an
 * installer has to open, and the corner must carry enough field data to make
 * a "the code won't generate" support call answerable.
 */
describe('PairingScreen — plain-language failures + field diagnostics', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T09:30:00.000Z'));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.clear();
    requestPairingCodeMock.mockReset();
    pollPairingStatusMock.mockReset();
    pollPairingStatusMock.mockResolvedValue({ paired: false });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('never paints the raw transport message — a NETWORK_ERROR reads as plain English', async () => {
    // Exactly what utils/api.ts constructs when fetch throws.
    requestPairingCodeMock.mockRejectedValue(
      new ApiError(0, 'NETWORK_ERROR', 'Failed to fetch'),
    );

    render();
    await flush();

    const text = container.textContent ?? '';
    expect(text).not.toContain('Failed to fetch');
    expect(text).toContain("Can't reach Vewport");
    expect(text).toContain('Retrying automatically.');
    // The raw text is diagnostics-only: hidden outside a debug build.
    expect(
      container.querySelector('[data-testid="pairing-error-raw"]'),
    ).toBeNull();
  });

  it('names the dashboard host so an installer knows where to go', async () => {
    requestPairingCodeMock.mockResolvedValue({
      code: 'ABCDEF',
      deviceId: 'dev-1',
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });

    render();
    await flush();

    const host = container.querySelector<HTMLElement>(
      '[data-testid="pairing-portal-host"]',
    );
    expect(host).not.toBeNull();
    // From env (VITE_PORTAL_URL / derived), never a literal in the component.
    // The waiting screen now deep-names the choose-on-TV approve path.
    expect(host?.textContent).toBe('vewport.test/activate');
  });

  it('shows the API host, its reachability and the local time in the corner', async () => {
    requestPairingCodeMock.mockRejectedValue(
      new ApiError(0, 'NETWORK_ERROR', 'Failed to fetch'),
    );

    render();
    await flush();

    const line = diagnosticsText();
    expect(line).toContain('localhost');
    expect(line).toContain('UNREACHABLE');
    // A local-time readout (a wrong device clock is a real pairing failure).
    expect(line).toMatch(/\d{1,2}:\d{2}/);
  });

  it('flips the reachability readout to "reachable" once the host answers', async () => {
    requestPairingCodeMock.mockResolvedValue({
      code: 'ABCDEF',
      deviceId: 'dev-1',
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });

    render();
    await flush();

    expect(diagnosticsText()).toContain('reachable');
    expect(diagnosticsText()).not.toContain('UNREACHABLE');
  });
});
