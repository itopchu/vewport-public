import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ScreenCommand,
  ScreenOrientation,
  ScreenStatus,
  type PlayerConfig,
  type Screen,
  type ScreenContentPayload,
} from '@vewport/shared-types';
import type { CommandEnvelope } from '../SocketManager';

/**
 * Regression coverage for two PlayerEngine fixes:
 *
 *   1. SCREENSHOT command — previously acknowledged-but-dropped. It must
 *      now drive `snapshotCapturer.captureNow('command:screenshot')` so an
 *      operator-requested screenshot actually uploads the current frame.
 *
 *   2. Cold-connect re-hydrate — the engine boots from the cached config.
 *      Content the operator changed during the cold-connect window never
 *      reached us via fan-out, so the FIRST `connect` must re-pull config
 *      exactly once (and only once — reconnects use the dedicated handler).
 *
 * Strategy mirrors PlayerEngine.url-refresh.spec.ts: mock every collaborator
 * so the engine boots in jsdom, capture the socket's `connect` + `command`
 * handlers into a shared store, and spy on a mocked SnapshotCapturer.
 */

// ---- Mocks (must come before `import { PlayerEngine }`) ------------------

interface MockSocketHandlerMap {
  connect: Array<() => void>;
  reconnect: Array<(payload: { attempt: number }) => void>;
  command: Array<(envelope: CommandEnvelope) => void>;
}

const mockSocketHandlers: MockSocketHandlerMap = {
  connect: [],
  reconnect: [],
  command: [],
};

vi.mock('../SocketManager', () => {
  class MockSocketManager {
    constructor(_options: { url: string; token: string }) {
      /* no-op */
    }
    connect(): void {
      /* no-op */
    }
    disconnect(): void {
      /* no-op */
    }
    startHeartbeat(): void {
      /* no-op */
    }
    setHeartbeatIntervalSeconds(): void {
      /* no-op */
    }
    getClockOffsetMs(): number {
      return 0;
    }
    on(event: string, handler: (payload: unknown) => void): () => void {
      if (event === 'connect') {
        mockSocketHandlers.connect.push(handler as () => void);
      } else if (event === 'reconnect') {
        mockSocketHandlers.reconnect.push(
          handler as (payload: { attempt: number }) => void,
        );
      } else if (event === 'command') {
        mockSocketHandlers.command.push(
          handler as (envelope: CommandEnvelope) => void,
        );
      }
      return () => {
        /* no-op unsub for these tests */
      };
    }
    getSocket(): null {
      return null;
    }
  }
  return { SocketManager: MockSocketManager };
});

const captureNowSpy = vi.fn((_reason: string): void => {
  /* spy */
});

vi.mock('../SnapshotCapturer', () => {
  class MockSnapshotCapturer {
    constructor(_options: unknown) {
      /* no-op */
    }
    start(): void {
      /* no-op */
    }
    stop(): void {
      /* no-op */
    }
    onContentSwapped(): void {
      /* no-op */
    }
    captureNow = captureNowSpy;
  }
  return { SnapshotCapturer: MockSnapshotCapturer };
});

vi.mock('../ContentRenderer', () => {
  class MockContentRenderer {
    constructor(_options: unknown) {
      /* no-op */
    }
    renderPlaceholder(_screen: Screen): void {
      /* no-op */
    }
    setOffline(_isOffline: boolean): void {
      /* no-op */
    }
    showIdentifyOverlay(_screen: Screen): void {
      /* no-op */
    }
    // Plan-driven branding surface — PlayerEngine.applyConfigContent calls
    // both on every config apply (cold boot + resync).
    showWatermark(_show: boolean): void {
      /* no-op */
    }
    showHoldingScreen(_lock: unknown): void {
      /* no-op */
    }
    isPlaybackLocked(): boolean {
      return false;
    }
    setContent = vi.fn((_payload: ScreenContentPayload): void => {
      /* spy */
    });
    emitCurrentEnded(_reason: string): void {
      /* no-op */
    }
    unmount(): void {
      /* no-op */
    }
    applyVideoWallTick(_tick: unknown): void {
      /* no-op */
    }
    getContentRoot(): HTMLElement {
      return document.createElement('div');
    }
    getCurrentKind(): null {
      return null;
    }
  }
  return { ContentRenderer: MockContentRenderer };
});

vi.mock('../AnalyticsReporter', () => {
  class MockAnalyticsReporter {
    constructor(_options: unknown) {
      /* no-op */
    }
    start(): void {
      /* no-op */
    }
    stop(): void {
      /* no-op */
    }
    onContentChanged(_prev: unknown, _next: unknown, _reason: string): void {
      /* no-op */
    }
  }
  return { AnalyticsReporter: MockAnalyticsReporter };
});

vi.mock('../DiagnosticsReporter', () => {
  class MockDiagnosticsReporter {
    constructor(_options: unknown) {
      /* no-op */
    }
    reportError(_payload: unknown): void {
      /* no-op */
    }
    reportRecovery(_message: string): void {
      /* no-op */
    }
    // Mode 29 — the engine flushes the offline diagnostics spool on
    // every (re)connection, so the mock must carry the method.
    flushSpool(): void { /* no-op */ }
    dispose(): void {
      /* no-op */
    }
  }
  return { DiagnosticsReporter: MockDiagnosticsReporter };
});

vi.mock('../LivePreviewReceiver', () => {
  class MockLivePreviewReceiver {
    constructor(_options: unknown) {
      /* no-op */
    }
    destroy(): void {
      /* no-op */
    }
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

const fetchConfigMock = api.fetchConfigConditional as unknown as Mock;

// ---- Fixtures -------------------------------------------------------------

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
    lastSeenAt: '2026-06-02T01:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-06-02T01:00:00.000Z',
    updatedAt: '2026-06-02T01:00:00.000Z',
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

function makeCommand(command: ScreenCommand): CommandEnvelope {
  return {
    command,
    issuedAt: '2026-06-02T01:00:00.000Z',
    issuedByUserId: 'user-1',
    screenId: 'screen-1',
  };
}

function fireConnect(): void {
  for (const handler of mockSocketHandlers.connect) handler();
}

function fireReconnect(attempt = 1): void {
  for (const handler of mockSocketHandlers.reconnect) handler({ attempt });
}

function fireCommand(command: ScreenCommand): void {
  const envelope = makeCommand(command);
  for (const handler of mockSocketHandlers.command) handler(envelope);
}

// ---- Tests ----------------------------------------------------------------

describe('PlayerEngine SCREENSHOT command', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mockSocketHandlers.connect.length = 0;
    mockSocketHandlers.reconnect.length = 0;
    mockSocketHandlers.command.length = 0;
    fetchConfigMock.mockReset();
    fetchConfigMock.mockResolvedValue({ notModified: false, config: makeConfig(), etag: null });
    captureNowSpy.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  it('drives snapshotCapturer.captureNow on a SCREENSHOT command', async () => {
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();
    captureNowSpy.mockClear(); // ignore the start()/cold-connect captures

    fireCommand(ScreenCommand.SCREENSHOT);

    expect(captureNowSpy).toHaveBeenCalledTimes(1);
    expect(captureNowSpy).toHaveBeenCalledWith('command:screenshot');
    engine.stop();
  });

  it('does not capture for non-screenshot commands (IDENTIFY)', async () => {
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();
    captureNowSpy.mockClear();

    fireCommand(ScreenCommand.IDENTIFY);

    expect(captureNowSpy).not.toHaveBeenCalled();
    engine.stop();
  });

  it('emits the command event for the React shell as well as capturing', async () => {
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    const received: ScreenCommand[] = [];
    engine.on('command', (cmd) => {
      received.push(cmd.command);
    });
    await engine.start();
    captureNowSpy.mockClear();

    fireCommand(ScreenCommand.SCREENSHOT);

    expect(received).toEqual([ScreenCommand.SCREENSHOT]);
    expect(captureNowSpy).toHaveBeenCalledWith('command:screenshot');
    engine.stop();
  });
});

describe('PlayerEngine cold-connect re-hydrate', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mockSocketHandlers.connect.length = 0;
    mockSocketHandlers.reconnect.length = 0;
    mockSocketHandlers.command.length = 0;
    fetchConfigMock.mockReset();
    fetchConfigMock.mockResolvedValue({ notModified: false, config: makeConfig(), etag: null });
    captureNowSpy.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  it('re-pulls config exactly once on the first connect', async () => {
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();
    expect(fetchConfigMock).not.toHaveBeenCalled();

    fireConnect();
    await vi.waitFor(() => {
      expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    });
    engine.stop();
  });

  it('does not re-pull again on a subsequent connect (only the cold one)', async () => {
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();

    fireConnect();
    await vi.waitFor(() => {
      expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    });

    // A second `connect` (some transports re-emit it after a drop) must
    // NOT trigger another cold-connect refetch — the reconnect handler
    // owns post-disconnect re-hydration.
    fireConnect();
    await Promise.resolve();
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('reconnect still re-hydrates independently of the cold-connect guard', async () => {
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();

    fireConnect();
    await vi.waitFor(() => {
      expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    });

    fireReconnect();
    await vi.waitFor(() => {
      expect(fetchConfigMock).toHaveBeenCalledTimes(2);
    });
    engine.stop();
  });
});
