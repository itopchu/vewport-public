import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ScreenOrientation,
  ScreenStatus,
  type ActiveSchedule,
  type PlayerConfig,
  type Screen,
  type ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * Sprint-1 item 1.2 — client-armed schedule-boundary refetch.
 *
 * The contract under test (PlayerEngine.armScheduleBoundaryTimer):
 *   - On each applied config, ONE timer is armed at
 *     nextBoundaryAt − getClockOffsetMs() − Date.now() that fires the
 *     conditional-ETag config refetch (reloadConfigFromServer,
 *     source='schedule-boundary').
 *   - The timer is one-shot; a freshly applied config re-arms it.
 *   - Absent/past nextBoundaryAt arms nothing; delays are clamped to a 1s
 *     minimum and skipped entirely beyond the 2^31−1 ms setTimeout cap.
 *   - stop() clears any pending timer.
 *
 * Strategy: same mock seam as PlayerEngine.url-refresh.spec.ts — mock
 * SocketManager / ContentRenderer / AnalyticsReporter / SnapshotCapturer /
 * env so the engine boots in jsdom, then vi.useFakeTimers() (with a pinned
 * system time so nextBoundaryAt math is deterministic) to walk the clock up
 * to the boundary and assert fetchConfigConditional fires.
 */

// ---- Mocks (must come before `import { PlayerEngine }`) ------------------

/** Clock offset the mocked SocketManager reports (server − local, ms). */
let mockClockOffsetMs = 0;

vi.mock('../SocketManager', () => {
  class MockSocketManager {
    constructor(_options: { url: string; token: string }) {
      // nothing
    }
    connect(): void { /* no-op */ }
    disconnect(): void { /* no-op */ }
    startHeartbeat(): void { /* no-op */ }
    setHeartbeatIntervalSeconds(): void { /* no-op */ }
    stopHeartbeat(): void { /* no-op */ }
    on(_event: string, _handler: (payload: unknown) => void): () => void {
      return () => { /* no-op */ };
    }
    getSocket(): null {
      return null;
    }
    getClockOffsetMs(): number {
      return mockClockOffsetMs;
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
    showWatermark(_on: boolean): void { /* no-op */ }
    showHoldingScreen(_lock: unknown): void { /* no-op */ }
    setContent = vi.fn((_payload: ScreenContentPayload): void => { /* spy */ });
    emitCurrentEnded(_reason: string): void { /* no-op */ }
    unmount(): void { /* no-op */ }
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

// Mocked (unlike url-refresh.spec) so the ONLY timers alive are the engine's
// own — vi.getTimerCount() assertions below depend on that.
vi.mock('../SnapshotCapturer', () => {
  class MockSnapshotCapturer {
    constructor(_options: unknown) { /* no-op */ }
    start(): void { /* no-op */ }
    stop(): void { /* no-op */ }
    captureNow(_reason: string): void { /* no-op */ }
    onContentSwapped(): void { /* no-op */ }
  }
  return { SnapshotCapturer: MockSnapshotCapturer };
});

vi.mock('../../utils/api', () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
  fetchConfig: vi.fn(),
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

/** Pinned fake "now" so nextBoundaryAt arithmetic is deterministic. */
const BASE_ISO = '2026-07-15T12:00:00.000Z';
const BASE_MS = Date.parse(BASE_ISO);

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

function makeSchedule(nextBoundaryAt: string | null): ActiveSchedule {
  return {
    id: 'sched-1',
    name: 'Opening hours',
    resolvedAt: BASE_ISO,
    nextBoundaryAt,
  };
}

function makeConfig(activeSchedule: ActiveSchedule | null): PlayerConfig {
  return {
    screen: makeScreen(),
    organization: { id: 'org-1', name: 'Acme', branding: null },
    heartbeatIntervalSeconds: 30,
    wsNamespace: '/screens',
    activeDesign: null,
    activePlaylist: null,
    activeLivestreamUrl: null,
    activeVideoWall: null,
    activeSchedule,
    showWatermark: false,
    disconnectPinRequired: false,
    playbackLock: null,
  };
}

function boundaryIn(ms: number): string {
  return new Date(BASE_MS + ms).toISOString();
}

// ---- Tests ----------------------------------------------------------------

describe('PlayerEngine schedule-boundary timer', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mockClockOffsetMs = 0;
    fetchConfigMock.mockReset();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(BASE_ISO));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('arms at nextBoundaryAt − clock offset and fires the schedule-boundary refetch', async () => {
    // Server is 10s AHEAD of this device, so the server-time boundary at
    // +60s happens at local +50s.
    mockClockOffsetMs = 10_000;
    fetchConfigMock.mockResolvedValue({
      notModified: false,
      config: makeConfig(null),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(makeSchedule(boundaryIn(60_000))),
      mount,
    });
    await engine.start();

    await vi.advanceTimersByTimeAsync(49_000);
    expect(fetchConfigMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('is one-shot: no second fire without a new boundary', async () => {
    // The refetched config carries no schedule → nothing re-arms.
    fetchConfigMock.mockResolvedValue({
      notModified: false,
      config: makeConfig(null),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(makeSchedule(boundaryIn(30_000))),
      mount,
    });
    await engine.start();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);

    // Walk well past the original boundary (but < 6h so the url-refresh
    // interval can't pollute the count) — still exactly one fetch.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('re-arms from the freshly applied config', async () => {
    // First boundary at +30s; the refetched config announces the NEXT
    // boundary at +90s. Once that second boundary is reached, the same
    // (now-past) boundary comes back → the third arm is skipped.
    fetchConfigMock.mockResolvedValue({
      notModified: false,
      config: makeConfig(makeSchedule(boundaryIn(90_000))),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(makeSchedule(boundaryIn(30_000))),
      mount,
    });
    await engine.start();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);

    // Re-armed at +90s (60s from here).
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchConfigMock).toHaveBeenCalledTimes(2);

    // The +90s boundary is now in the past → no further fires.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fetchConfigMock).toHaveBeenCalledTimes(2);
    engine.stop();
  });

  it('stop() clears a pending boundary timer', async () => {
    fetchConfigMock.mockResolvedValue({
      notModified: false,
      config: makeConfig(null),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(makeSchedule(boundaryIn(30_000))),
      mount,
    });
    await engine.start();

    await vi.advanceTimersByTimeAsync(10_000);
    engine.stop();

    await vi.advanceTimersByTimeAsync(100_000);
    expect(fetchConfigMock).not.toHaveBeenCalled();
  });

  it('arms nothing when activeSchedule / nextBoundaryAt is absent', async () => {
    const noSchedule = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(null),
      mount,
    });
    await noSchedule.start();
    // Only the 6h url-refresh interval is alive.
    expect(vi.getTimerCount()).toBe(1);
    noSchedule.stop();

    const nullBoundary = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(makeSchedule(null)),
      mount,
    });
    await nullBoundary.start();
    expect(vi.getTimerCount()).toBe(1);
    nullBoundary.stop();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(fetchConfigMock).not.toHaveBeenCalled();
  });

  it('arms nothing when nextBoundaryAt is already past', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(makeSchedule(boundaryIn(-1_000))),
      mount,
    });
    await engine.start();
    expect(vi.getTimerCount()).toBe(1); // url-refresh interval only

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(fetchConfigMock).not.toHaveBeenCalled();
    engine.stop();
  });

  it('arms nothing beyond the 2^31−1 ms setTimeout cap', async () => {
    // ~24.9 days out — past the signed-32-bit delay cap. The 6h url-refresh
    // cycle re-applies config (and re-arms) long before such a boundary.
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(makeSchedule(boundaryIn(2 ** 31 + 10_000))),
      mount,
    });
    await engine.start();
    expect(vi.getTimerCount()).toBe(1); // url-refresh interval only
    engine.stop();
  });

  it('clamps a sub-second boundary up to the 1s minimum delay', async () => {
    fetchConfigMock.mockResolvedValue({
      notModified: false,
      config: makeConfig(null),
      etag: null,
    });
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(makeSchedule(boundaryIn(200))),
      mount,
    });
    await engine.start();

    // 200ms elapsed — the raw delay has passed, but the clamp holds fire.
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchConfigMock).not.toHaveBeenCalled();

    // 1s total — clamped timer fires.
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    engine.stop();
  });
});
