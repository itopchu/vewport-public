import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ScreenOrientation,
  ScreenStatus,
  type PlayerConfig,
  type Screen,
  type ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * Phase 7 — Player periodic config refresh.
 *
 * The contract under test:
 *   - Server signs media URLs with a 12h TTL for the player payload.
 *   - PlayerEngine.start() schedules a 6h periodic /player/config
 *     refetch so URLs never get within reach of expiry.
 *   - stop() clears the timer.
 *
 * Strategy: same mock seam as PlayerEngine.reconnect.spec.ts — mock
 * SocketManager / ContentRenderer / AnalyticsReporter / env so the
 * engine boots in jsdom, then use vi.useFakeTimers() to advance the
 * clock past the 6h boundary and assert fetchConfig was called.
 */

// ---- Mocks (must come before `import { PlayerEngine }`) ------------------

interface MockSocketHandlerMap {
  reconnect: Array<(payload: { attempt: number }) => void>;
}

const mockSocketHandlers: MockSocketHandlerMap = {
  reconnect: [],
};

vi.mock('../SocketManager', () => {
  class MockSocketManager {
    constructor(_options: { url: string; token: string }) {
      // nothing
    }
    connect(): void { /* no-op */ }
    disconnect(): void { /* no-op */ }
    startHeartbeat(): void { /* no-op */ }
    setHeartbeatIntervalSeconds(): void { /* no-op */ }
    on(event: string, handler: (payload: unknown) => void): () => void {
      if (event === 'reconnect') {
        mockSocketHandlers.reconnect.push(
          handler as (payload: { attempt: number }) => void,
        );
      }
      return () => {
        if (event === 'reconnect') {
          const idx = mockSocketHandlers.reconnect.indexOf(
            handler as (payload: { attempt: number }) => void,
          );
          if (idx >= 0) mockSocketHandlers.reconnect.splice(idx, 1);
        }
      };
    }
    getSocket(): null {
      return null;
    }
  }
  return { SocketManager: MockSocketManager };
});

vi.mock('../ContentRenderer', () => {
  class MockContentRenderer {
    constructor(_options: unknown) { /* no-op */ }
    renderPlaceholder(_screen: Screen): void { /* no-op */ }
    setOffline(_isOffline: boolean): void { /* no-op */ }
    showIdentifyOverlay(_screen: Screen): void { /* no-op */ }
    // applyBranding() calls both of these on every config update.
    showWatermark(_on: boolean): void { /* no-op */ }
    showHoldingScreen(_lock: unknown): void { /* no-op */ }
    setContent = vi.fn((_payload: ScreenContentPayload): void => { /* spy */ });
    emitCurrentEnded(_reason: string): void { /* no-op */ }
    unmount(): void { /* no-op */ }
    // Phase B — snapshot capture surface.
    getContentRoot(): HTMLElement { return document.createElement('div'); }
    getCurrentKind(): null { return null; }
  }
  return { ContentRenderer: MockContentRenderer };
});

vi.mock('../AnalyticsReporter', () => {
  class MockAnalyticsReporter {
    constructor(_options: unknown) { /* no-op */ }
    start(): void { /* no-op */ }
    stop(): void { /* no-op */ }
    onContentChanged(_prev: unknown, _next: unknown, _reason: string): void { /* no-op */ }
  }
  return { AnalyticsReporter: MockAnalyticsReporter };
});

vi.mock('../DiagnosticsReporter', () => {
  class MockDiagnosticsReporter {
    constructor(_options: unknown) { /* no-op */ }
    reportError(_payload: unknown): void { /* no-op */ }
    reportRecovery(_message: string): void { /* no-op */ }
    // Mode 29 — the engine flushes the offline diagnostics spool on
    // every (re)connection, so the mock must carry the method.
    flushSpool(): void { /* no-op */ }
    dispose(): void { /* no-op */ }
  }
  return { DiagnosticsReporter: MockDiagnosticsReporter };
});

vi.mock('../LivePreviewReceiver', () => {
  class MockLivePreviewReceiver {
    constructor(_options: unknown) { /* no-op */ }
    destroy(): void { /* no-op */ }
  }
  return { LivePreviewReceiver: MockLivePreviewReceiver };
});

vi.mock('../../utils/api', () => ({
  fetchConfig: vi.fn(),
  fetchConfigConditional: vi.fn(),
  describeError: (e: unknown): string =>
    e instanceof Error ? e.message : String(e),
}));

vi.mock('../../utils/storage', () => ({
  setStoredConfig: vi.fn(),
  getStoredConfig: vi.fn().mockReturnValue(null),
}));

vi.mock('../../utils/env', () => ({
  env: {
    apiUrl: 'http://localhost:4000/v1',
    wsUrl: 'http://localhost:4000',
    appVersion: '0.0.0-test',
    isProd: false,
    isDev: true,
    iceServers: [],
  },
}));

vi.mock('../../utils/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// ---- Now import the thing under test --------------------------------------

import { PlayerEngine } from '../PlayerEngine';
import * as api from '../../utils/api';

// The engine now uses the conditional fetch (If-None-Match → 304); a 200 path
// resolves { notModified:false, config, etag }.
const fetchConfigMock = api.fetchConfigConditional as unknown as Mock;

// ---- Fixtures -------------------------------------------------------------

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

function makeScreen(): Screen {
  return {
    id: 'screen-1',
    organizationId: 'org-1',
    name: 'Lobby',
    slug: 'lobby-1',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    isSample: false,
    enabled: true,
    lastSeenAt: '2026-05-27T01:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-05-27T01:00:00.000Z',
    updatedAt: '2026-05-27T01:00:00.000Z',
  };
}

function makeConfig(): PlayerConfig {
  return {
    screen: makeScreen(),
    organization: { id: 'org-1', name: 'Acme', branding: null },
    heartbeatIntervalSeconds: 30,
    wsNamespace: '/screens',
    activeDesign: null,
    activePlaylist: null,
    activeLivestreamUrl: null,
    activeVideoWall: null,
    activeSchedule: null,
    showWatermark: false,
    disconnectPinRequired: false,
    playbackLock: null,
  };
}

// ---- Tests ----------------------------------------------------------------

describe('PlayerEngine 6h URL refresh timer', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mockSocketHandlers.reconnect.length = 0;
    fetchConfigMock.mockReset();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not call fetchConfig before 6h elapses', async () => {
    fetchConfigMock.mockResolvedValue({ notModified: false, config: makeConfig(), etag: null });
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();

    // Advance ~5h 59m — still inside the window.
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS - 60_000);
    expect(fetchConfigMock).not.toHaveBeenCalled();
    engine.stop();
  });

  it('fires exactly one fetchConfig after 6h', async () => {
    fetchConfigMock.mockResolvedValue({ notModified: false, config: makeConfig(), etag: null });
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();

    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('fires every 6h thereafter (setInterval, not setTimeout)', async () => {
    fetchConfigMock.mockResolvedValue({ notModified: false, config: makeConfig(), etag: null });
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();

    // First fire at 6h.
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);

    // Second fire at 12h.
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(2);

    // Third fire at 18h — proves the interval keeps rearming, not a
    // one-shot setTimeout.
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(3);

    engine.stop();
  });

  it('stop() clears the timer — no further fetchConfig calls after stop', async () => {
    fetchConfigMock.mockResolvedValue({ notModified: false, config: makeConfig(), etag: null });
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();

    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);

    engine.stop();
    fetchConfigMock.mockClear();
    // Advance well past two more intervals — nothing should fire.
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS * 3);
    expect(fetchConfigMock).not.toHaveBeenCalled();
  });
});
