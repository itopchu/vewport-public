import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ScreenOrientation,
  ScreenStatus,
  type PlayerConfig,
  type Screen,
  type ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * Video-wall full fork Phase 4 — the CLIENT-SIDE tile behaviour of PlayerEngine.
 *
 * Contract under test:
 *   (a) a TILE config reload polls `fetchTileConfigConditional` (→
 *       `/player/tile/config`), NOT `fetchConfigConditional`.
 *   (b) a SCREEN config reload still polls `fetchConfigConditional` (→
 *       `/player/config`). Zero behaviour change for a screen.
 *   (c) a TILE never starts the screen-only HTTP side-channels: the
 *       SnapshotCapturer (`/player/screens/:id/snapshot/*`) is not started, and
 *       the DiagnosticsReporter (`/screens/:id/diagnostics`) is constructed
 *       DISABLED. A screen starts both exactly as before.
 *
 * Strategy mirrors PlayerEngine.reconnect.spec.ts: mock the collaborators so the
 * engine boots in jsdom, capture the socket `reconnect` handler to drive a
 * config reload, and spy on the two fetch variants + the side-channel
 * lifecycles. The REAL `../../utils/deviceKind` helper runs (the discriminant is
 * exactly what we're validating end-to-end from the config).
 */

// ---- Mocks (must come before `import { PlayerEngine }`) ------------------

interface MockSocketHandlerMap {
  reconnect: Array<(payload: { attempt: number }) => void>;
  'config:updated': Array<
    (payload: { screenId?: string; videoWallId?: string }) => void
  >;
}

const mockSocketHandlers: MockSocketHandlerMap = {
  reconnect: [],
  'config:updated': [],
};

vi.mock('../SocketManager', () => {
  class MockSocketManager {
    constructor(_options: { url: string; token: string }) {
      /* no-op */
    }
    connect(): void { /* no-op */ }
    disconnect(): void { /* no-op */ }
    startHeartbeat(): void { /* no-op */ }
    setHeartbeatIntervalSeconds(): void { /* no-op */ }
    getClockOffsetMs(): number { return 0; }
    on(event: string, handler: (payload: unknown) => void): () => void {
      if (event === 'reconnect') {
        mockSocketHandlers.reconnect.push(
          handler as (payload: { attempt: number }) => void,
        );
      }
      if (event === 'config:updated') {
        mockSocketHandlers['config:updated'].push(
          handler as (payload: {
            screenId?: string;
            videoWallId?: string;
          }) => void,
        );
      }
      return () => {
        if (event === 'reconnect') {
          const idx = mockSocketHandlers.reconnect.indexOf(
            handler as (payload: { attempt: number }) => void,
          );
          if (idx >= 0) mockSocketHandlers.reconnect.splice(idx, 1);
        }
        if (event === 'config:updated') {
          const idx = mockSocketHandlers['config:updated'].indexOf(
            handler as (payload: {
              screenId?: string;
              videoWallId?: string;
            }) => void,
          );
          if (idx >= 0) mockSocketHandlers['config:updated'].splice(idx, 1);
        }
      };
    }
    getSocket(): null { return null; }
  }
  return { SocketManager: MockSocketManager };
});

vi.mock('../ContentRenderer', () => {
  class MockContentRenderer {
    constructor(_options: unknown) { /* no-op */ }
    renderPlaceholder(_screen: Screen): void { /* no-op */ }
    setOffline(_isOffline: boolean): void { /* no-op */ }
    showIdentifyOverlay(_screen: Screen): void { /* no-op */ }
    showWatermark(_on: boolean): void { /* no-op */ }
    showHoldingScreen(_lock: unknown): void { /* no-op */ }
    reseedVideoWall(): void { /* no-op */ }
    applyVideoWallTick(_tick: unknown): void { /* no-op */ }
    setContent = vi.fn((_payload: ScreenContentPayload): void => { /* spy */ });
    emitCurrentEnded(_reason: string): void { /* no-op */ }
    unmount(): void { /* no-op */ }
    getContentRoot(): HTMLElement { return document.createElement('div'); }
    getCurrentKind(): null { return null; }
  }
  return { ContentRenderer: MockContentRenderer };
});

// SnapshotCapturer — spy on start() so we can assert it is NOT started for a tile.
const snapshotStartSpy = vi.fn();
vi.mock('../SnapshotCapturer', () => {
  class MockSnapshotCapturer {
    constructor(_options: unknown) { /* no-op */ }
    start(): void { snapshotStartSpy(); }
    stop(): void { /* no-op */ }
    captureNow(_reason: string): void { /* no-op */ }
    onContentSwapped(): void { /* no-op */ }
  }
  return { SnapshotCapturer: MockSnapshotCapturer };
});

// AnalyticsReporter — spy on start() so we can assert it is NOT started for a tile.
const analyticsStartSpy = vi.fn();
vi.mock('../AnalyticsReporter', () => {
  class MockAnalyticsReporter {
    constructor(_options: unknown) { /* no-op */ }
    start(): void { analyticsStartSpy(); }
    stop(): void { /* no-op */ }
    onContentChanged(_prev: unknown, _next: unknown, _reason: string): void { /* no-op */ }
  }
  return { AnalyticsReporter: MockAnalyticsReporter };
});

// DiagnosticsReporter — record the `enabled` option handed to the constructor.
const diagnosticsEnabledCalls: Array<boolean | undefined> = [];
vi.mock('../DiagnosticsReporter', () => {
  class MockDiagnosticsReporter {
    constructor(options: { enabled?: boolean }) {
      diagnosticsEnabledCalls.push(options.enabled);
    }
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
  ApiError: class ApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  fetchConfigConditional: vi.fn(),
  fetchTileConfigConditional: vi.fn(),
  describeError: (e: unknown): string =>
    e instanceof Error ? e.message : String(e),
}));

vi.mock('../../utils/storage', () => ({
  setStoredConfig: vi.fn(),
  getStoredConfig: vi.fn().mockReturnValue(null),
}));

vi.mock('../../utils/env', () => ({
  env: {
    apiUrl: 'http://localhost:4400/v1',
    wsUrl: 'ws://localhost:4400',
    appVersion: '0.0.0-test',
    isProd: false,
    isDev: true,
    iceServers: [],
  },
}));

vi.mock('../../utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Recorder mode must read false so the engine takes the full boot path.
vi.mock('../../utils/constants', () => ({
  isRecorderMode: (): boolean => false,
}));

// ---- Now import the thing under test --------------------------------------

import { PlayerEngine } from '../PlayerEngine';
import * as api from '../../utils/api';

const fetchScreenMock = api.fetchConfigConditional as unknown as Mock;
const fetchTileMock = api.fetchTileConfigConditional as unknown as Mock;

// ---- Fixtures -------------------------------------------------------------

function makeScreen(deviceKind?: string): Screen {
  return {
    id: 'screen-1',
    organizationId: 'org-1',
    name: 'Lobby',
    slug: 'lobby-1',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    deviceKind: deviceKind as Screen['deviceKind'],
    status: ScreenStatus.ONLINE,
    isSample: false,
    enabled: true,
    lastSeenAt: null,
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
  } as Screen;
}

function makeConfig(deviceKind?: string): PlayerConfig {
  return {
    screen: makeScreen(deviceKind),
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

function triggerReconnect(attempt = 1): void {
  for (const handler of mockSocketHandlers.reconnect) {
    handler({ attempt });
  }
}

function triggerConfigUpdated(payload: {
  screenId?: string;
  videoWallId?: string;
}): void {
  for (const handler of mockSocketHandlers['config:updated']) {
    handler(payload);
  }
}

// ---- Tests ----------------------------------------------------------------

describe('PlayerEngine tile routing', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mockSocketHandlers.reconnect.length = 0;
    mockSocketHandlers['config:updated'].length = 0;
    fetchScreenMock.mockReset();
    fetchTileMock.mockReset();
    snapshotStartSpy.mockReset();
    analyticsStartSpy.mockReset();
    diagnosticsEnabledCalls.length = 0;
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  it('(a) a TILE config reload hits fetchTileConfigConditional, never the screen fetch', async () => {
    fetchTileMock.mockResolvedValue({
      notModified: false,
      config: makeConfig('tile'),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'tile-tkn',
      config: makeConfig('tile'),
      mount,
    });
    await engine.start();

    triggerReconnect();
    await vi.waitFor(() => {
      expect(fetchTileMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchScreenMock).not.toHaveBeenCalled();
    engine.stop();
  });

  it('(b) a SCREEN config reload hits fetchConfigConditional, never the tile fetch', async () => {
    fetchScreenMock.mockResolvedValue({
      notModified: false,
      config: makeConfig(undefined),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'screen-tkn',
      config: makeConfig(undefined),
      mount,
    });
    await engine.start();

    triggerReconnect();
    await vi.waitFor(() => {
      expect(fetchScreenMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchTileMock).not.toHaveBeenCalled();
    engine.stop();
  });

  it('F1: a wall-room config:updated ({ videoWallId }) makes a TILE refetch via the tile config endpoint', async () => {
    fetchTileMock.mockResolvedValue({
      notModified: false,
      config: makeConfig('tile'),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'tile-tkn',
      config: makeConfig('tile'),
      mount,
    });
    await engine.start();

    // The F1 wall-room emit carries videoWallId (no screenId) — the tile must
    // still route the refetch through /player/tile/config.
    triggerConfigUpdated({ videoWallId: 'wall-1' });
    await vi.waitFor(() => {
      expect(fetchTileMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchScreenMock).not.toHaveBeenCalled();
    engine.stop();
  });

  it('F1: a per-screen config:updated ({ screenId }) still routes a SCREEN through the screen config endpoint', async () => {
    fetchScreenMock.mockResolvedValue({
      notModified: false,
      config: makeConfig(undefined),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'screen-tkn',
      config: makeConfig(undefined),
      mount,
    });
    await engine.start();

    triggerConfigUpdated({ screenId: 'screen-1' });
    await vi.waitFor(() => {
      expect(fetchScreenMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchTileMock).not.toHaveBeenCalled();
    engine.stop();
  });

  it('(c) a TILE does not start analytics or the snapshot capturer, and disables diagnostics', async () => {
    const engine = new PlayerEngine({
      token: 'tile-tkn',
      config: makeConfig('tile'),
      mount,
    });
    await engine.start();

    expect(snapshotStartSpy).not.toHaveBeenCalled();
    expect(analyticsStartSpy).not.toHaveBeenCalled();
    expect(diagnosticsEnabledCalls).toEqual([false]);
    engine.stop();
  });

  it('a SCREEN starts analytics + snapshots and enables diagnostics (unchanged)', async () => {
    const engine = new PlayerEngine({
      token: 'screen-tkn',
      config: makeConfig(undefined),
      mount,
    });
    await engine.start();

    expect(snapshotStartSpy).toHaveBeenCalledTimes(1);
    expect(analyticsStartSpy).toHaveBeenCalledTimes(1);
    expect(diagnosticsEnabledCalls).toEqual([true]);
    engine.stop();
  });
});
