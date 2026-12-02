import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ScreenOrientation,
  ScreenStatus,
  type PlayerConfig,
  type Screen,
  type ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * Session 6.2 — Track C / C9. Reconnect-refetch regression.
 *
 * When the socket layer fires `reconnect` after a disconnect, the engine
 * must re-pull the latest config from the API (admin may have reassigned
 * content while we were offline) and route it through ContentRenderer.
 *
 * Strategy:
 *   - `vi.mock` SocketManager so its `.on('reconnect', cb)` captures the
 *     callback into a shared store the test triggers manually. Connect,
 *     startHeartbeat, disconnect are all no-op stubs — we only care about
 *     the `on('reconnect', ...)` wiring.
 *   - `vi.mock` ContentRenderer so `setContent` is a spy we can assert on.
 *   - `vi.mock` AnalyticsReporter so the dispatcher does nothing in jsdom.
 *   - `vi.mock` `../../utils/api` to control what `fetchConfig()` returns.
 *   - `vi.mock` `../../utils/storage` so `setStoredConfig` is a spy.
 *   - `vi.mock` `../../utils/env` so constructor doesn't throw on missing
 *     VITE_* variables (the `required()` check in env.ts throws otherwise).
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
      // nothing — the engine calls connect() + startHeartbeat() for us.
    }
    connect(): void {
      // no-op
    }
    disconnect(): void {
      // no-op
    }
    startHeartbeat(): void {
      // no-op
    }
    setHeartbeatIntervalSeconds(): void {
      /* no-op */
    }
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
    /**
     * Phase 7 / Track B: PlayerEngine asks the SocketManager for the
     * underlying socket so it can attach the LivePreviewReceiver. The
     * reconnect tests don't exercise WebRTC at all — returning `null`
     * signals "not yet connected" and the engine logs a warn + skips.
     */
    getSocket(): null {
      return null;
    }
  }
  return { SocketManager: MockSocketManager };
});

vi.mock('../ContentRenderer', () => {
  class MockContentRenderer {
    constructor(_options: unknown) {
      // no-op
    }
    renderPlaceholder(_screen: Screen): void {
      // no-op
    }
    setOffline(_isOffline: boolean): void {
      // no-op
    }
    showIdentifyOverlay(_screen: Screen): void {
      // no-op
    }
    // Plan-driven branding surface — PlayerEngine.applyConfigContent calls
    // both on every config apply (cold boot + resync).
    showWatermark(_show: boolean): void {
      // no-op
    }
    showHoldingScreen(_lock: unknown): void {
      // no-op
    }
    isPlaybackLocked(): boolean {
      return false;
    }
    setContent = vi.fn((_payload: ScreenContentPayload): void => {
      // spy
    });
    emitCurrentEnded(_reason: string): void {
      // no-op
    }
    unmount(): void {
      // no-op
    }
    // Phase B — snapshot capture surface. PlayerEngine constructor
    // wires a SnapshotCapturer that reads these on each tick; missing
    // stubs surface as Unhandled Rejections.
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
      // no-op
    }
    start(): void {
      // no-op
    }
    stop(): void {
      // no-op
    }
    onContentChanged(
      _prev: unknown,
      _next: unknown,
      _reason: string,
    ): void {
      // no-op
    }
  }
  return { AnalyticsReporter: MockAnalyticsReporter };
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
  },
}));

// ---- Now import the thing under test --------------------------------------

import { PlayerEngine } from '../PlayerEngine';
import * as api from '../../utils/api';
import * as storage from '../../utils/storage';

const fetchConfigMock = api.fetchConfigConditional as unknown as Mock;
const setStoredConfigMock = storage.setStoredConfig as unknown as Mock;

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
    lastSeenAt: '2026-04-24T09:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:00:00.000Z',
  };
}

function makeConfig(activeDesignId: string | null = null): PlayerConfig {
  return {
    screen: makeScreen(),
    organization: { id: 'org-1', name: 'Acme', branding: null },
    heartbeatIntervalSeconds: 30,
    wsNamespace: '/screens',
    activeDesign:
      activeDesignId === null
        ? null
        : {
            id: activeDesignId,
            name: 'Welcome ' + activeDesignId,
            canvasData: {
              version: 1,
              width: 1920,
              height: 1080,
              backgroundColor: '#000000',
              canvasJSON: {},
              layerConfig: [],
              animationConfig: {},
              metadata: {
                lastModified: '2026-04-24T09:00:00.000Z',
                engineVersion: '0.0.0-test',
              },
            },
          },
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

// ---- Tests ----------------------------------------------------------------

describe('PlayerEngine reconnect refetch', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mockSocketHandlers.reconnect.length = 0;
    fetchConfigMock.mockReset();
    setStoredConfigMock.mockReset();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  it('firing reconnect re-fetches the config exactly once', async () => {
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: makeConfig('design-fresh'), etag: null });
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(null),
      mount,
    });
    await engine.start();

    expect(fetchConfigMock).not.toHaveBeenCalled();
    triggerReconnect();
    // reloadConfigFromServer is dispatched through `void` — the fetchConfig
    // invocation itself is synchronous (awaiting comes after).
    await vi.waitFor(() => {
      expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    });
    engine.stop();
  });

  it('the fetched config is persisted via setStoredConfig', async () => {
    const next = makeConfig('design-persisted');
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: next, etag: null });
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(null),
      mount,
    });
    await engine.start();

    triggerReconnect();
    await vi.waitFor(() => {
      expect(setStoredConfigMock).toHaveBeenCalledTimes(1);
    });
    expect(setStoredConfigMock).toHaveBeenCalledWith(next);
    engine.stop();
  });

  it('configUpdated event fires after reconnect refetch resolves', async () => {
    const next = makeConfig('design-emitted');
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: next, etag: null });
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(null),
      mount,
    });
    const configUpdates: PlayerConfig[] = [];
    engine.on('configUpdated', (cfg) => {
      configUpdates.push(cfg);
    });
    await engine.start();

    triggerReconnect();
    await vi.waitFor(() => {
      expect(configUpdates).toHaveLength(1);
    });
    expect(configUpdates[0]).toBe(next);
    engine.stop();
  });
});
