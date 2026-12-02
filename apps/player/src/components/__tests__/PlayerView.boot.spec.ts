import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ScreenOrientation, ScreenStatus, type PlayerConfig } from '@vewport/shared-types';

/**
 * MODE 9 — the config fetch fails and there is no cached config.
 *
 * The boot screen used to render a spinner, "Waiting for configuration..." and
 * then `configError` RAW in red — in Chromium literally "Failed to fetch". A
 * screen already hanging in a shop shows that string to every customer who
 * walks past, and, worse, the mount-time fetch ran EXACTLY ONCE: a device that
 * booted during a two-minute outage stayed on that dead screen until someone
 * power-cycled it.
 *
 * These tests pin the replacement: the designed placeholder (live clock, date,
 * screen name) plus one plain line, an honest "Retrying automatically." — and
 * a retry that genuinely happens and genuinely recovers.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const fetchConfigMock = vi.fn();
const postDiagnosticMock = vi.fn();
let storedConfig: unknown = null;
const configListeners = new Set<(config: PlayerConfig) => void>();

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
    fetchConfig: (signal?: AbortSignal): Promise<unknown> =>
      fetchConfigMock(signal),
    fetchTileConfig: (signal?: AbortSignal): Promise<unknown> =>
      fetchConfigMock(signal),
    postDiagnostic: (id: string, report: unknown): Promise<unknown> =>
      postDiagnosticMock(id, report),
    verifyDisconnectPin: vi.fn(),
  };
});

vi.mock('../../utils/storage', () => ({
  clearAllPlayerState: vi.fn(),
  getStoredConfig: (): unknown => storedConfig,
  getStoredScreen: (): unknown => ({ id: 'scr-1', name: 'Lobby Display' }),
  setStoredConfig: (c: unknown): void => {
    storedConfig = c;
  },
}));

// The engine is irrelevant to the boot screen (it is only constructed once a
// config exists) — stub it so nothing opens a socket.
vi.mock('../../engine', () => ({
  PlayerEngine: class {
    constructor(_options: unknown) { /* no-op */ }
    on(event: string, handler: (config: PlayerConfig) => void): () => void {
      if (event === 'configUpdated') configListeners.add(handler);
      return () => { configListeners.delete(handler); };
    }
    start(): Promise<void> {
      return Promise.resolve();
    }
    stop(): void { /* no-op */ }
    reportRuntimeError(): void { /* no-op */ }
    emitKioskEvent(): Promise<null> {
      return Promise.resolve(null);
    }
  },
}));

vi.mock('../../utils/env', () => ({
  env: {
    apiUrl: 'http://localhost:4400',
    wsUrl: 'ws://localhost:4400',
    apiHost: 'localhost',
    portalHost: 'vewport.test',
    appVersion: 'test',
    isProd: false,
    isDev: true,
    debugLogging: false,
    iceServers: [],
  },
}));

// Imported AFTER the mocks are registered.
import { PlayerView } from '../PlayerView';
import { ApiError } from '../../utils/api';

let container: HTMLDivElement;
let root: Root;

function render(): void {
  act(() => {
    root.render(
      createElement(PlayerView, { token: 'tok', onUnpair: vi.fn() }),
    );
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

describe('PlayerView — cold-boot config failure (mode 9)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T09:15:00'));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    storedConfig = null;
    configListeners.clear();
    fetchConfigMock.mockReset();
    postDiagnosticMock.mockReset();
    postDiagnosticMock.mockResolvedValue({ accepted: true });
    window.localStorage.clear();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('paints the designed placeholder, never the raw error', async () => {
    fetchConfigMock.mockRejectedValue(
      new ApiError(0, 'NETWORK_ERROR', 'Failed to fetch'),
    );

    render();
    await flush();

    const text = container.textContent ?? '';
    // THE regression: the raw transport string must never reach the panel.
    expect(text).not.toContain('Failed to fetch');
    // The designed placeholder: screen name + a live clock.
    expect(text).toContain('Lobby Display');
    expect(text).toMatch(/\d{1,2}:\d{2}/);
    // Calm, non-technical, and honest about what happens next.
    expect(text).toContain('Reconnecting to Vewport');
    expect(text).toContain('Retrying automatically.');
  });

  it('files the raw failure as a diagnostic instead of showing it', async () => {
    fetchConfigMock.mockRejectedValue(
      new ApiError(0, 'NETWORK_ERROR', 'Failed to fetch'),
    );

    render();
    await flush();

    expect(postDiagnosticMock).toHaveBeenCalledTimes(1);
    const [screenId, report] = postDiagnosticMock.mock.calls[0] as [
      string,
      { message: string },
    ];
    expect(screenId).toBe('scr-1');
    expect(report.message).toContain('Failed to fetch');
  });

  it('RETRIES automatically and recovers without a power cycle', async () => {
    fetchConfigMock.mockRejectedValueOnce(
      new ApiError(0, 'NETWORK_ERROR', 'Failed to fetch'),
    );
    render();
    await flush();
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    expect(container.textContent ?? '').toContain('Retrying automatically.');

    // The network comes back before the first backoff elapses.
    fetchConfigMock.mockResolvedValue({
      screen: { id: 'scr-1', name: 'Lobby Display', forceFullscreen: false },
      organization: { id: 'org-1' },
      heartbeatIntervalSeconds: 30,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100);
    });
    await flush();

    expect(fetchConfigMock).toHaveBeenCalledTimes(2);
    // The boot screen is gone — the engine mount owns the screen now.
    expect(container.textContent ?? '').not.toContain('Retrying automatically.');
  });

  it('stops retrying on a 401 (dead token is not a transient blip)', async () => {
    const onUnpair = vi.fn();
    fetchConfigMock.mockRejectedValue(
      new ApiError(401, 'UNAUTHORIZED', 'token rejected'),
    );

    act(() => {
      root.render(createElement(PlayerView, { token: 'tok', onUnpair }));
    });
    await flush();

    expect(onUnpair).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    // One attempt only — no retry storm against a token the server rejected.
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer engine checkpoint when the mount-time config reply arrives late', async () => {
    const cached: PlayerConfig = {
      screen: {
        id: 'scr-1', name: 'Lobby Display', organizationId: 'org-1', slug: 'lobby-1',
        orientation: ScreenOrientation.LANDSCAPE, status: ScreenStatus.ONLINE,
        resolutionW: 1920, resolutionH: 1080, isSample: false, enabled: true,
        lastSeenAt: null, lastIp: null, userAgent: null, currentGroupId: null,
        currentPlaylistId: null, emergencyOverrideUrl: null, metadata: {},
        createdAt: '2026-08-02T09:00:00Z', updatedAt: '2026-08-02T09:00:00Z',
      },
      organization: { id: 'org-1', name: 'Acme', branding: null },
      heartbeatIntervalSeconds: 30, wsNamespace: '/screens',
      activeDesign: null, activePlaylist: null, activeLivestreamUrl: null,
      activeVideoWall: null, activeSchedule: null, showWatermark: false,
      disconnectPinRequired: false, playbackLock: null,
    };
    storedConfig = cached;
    let finish: (config: PlayerConfig) => void = () => { throw new Error('Request not started'); };
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(); await flush();
    const newer: PlayerConfig = { ...cached, lastContent: { kind: 'sleep', assignedAt: '2026-08-02T09:15:00Z', reason: 'assigned' } };
    await act(async () => { for (const handler of configListeners) handler(newer); });
    finish(cached); await flush();
    expect(storedConfig).toBe(newer);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
  });
});
