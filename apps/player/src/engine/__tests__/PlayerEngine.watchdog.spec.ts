import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from 'vitest';
import {
  ScreenCommand,
  ScreenOrientation,
  ScreenStatus,
  type PlayerConfig,
  type Screen,
  type ScreenContentPayload,
} from '@vewport/shared-types';
import type { PlaylistPlayheadSnapshot } from '../PlaylistRunner';

/**
 * Sprint-4 item 4.1 — playback watchdog.
 *
 * The contract under test (PlayerEngine.samplePlayheadForHeartbeat /
 * checkPlaybackStall):
 *   - Each heartbeat samples the TOP-LEVEL playlist runner's playhead and
 *     returns `{ itemId, index, elapsedMs, lastAdvanceAtMs }` for the beat's
 *     deviceInfo (null when nothing playlist-like is mounted).
 *   - Self-heal trips ONLY for a genuinely stalled, timer-driven, bounded
 *     item in a multi-item playlist while CONNECTED: the same
 *     `itemId@startedAtMs` observed with zero progress until
 *     max(3 × duration, 5 min) of connected wall time accumulates.
 *   - It NEVER trips for: unbounded items, end-based advance modes,
 *     single-item playlists, idle states (null playhead — sleep / design /
 *     wall / placeholder), disconnected stretches, recorder mode, or
 *     clock jumps (per-gap credit is capped at 45s).
 *   - On trip it reloads ONCE via the SAME internal path the server REFRESH
 *     command uses (`reloadPlayer`).
 *
 * Strategy: same mock seam as PlayerEngine.schedule-boundary.spec.ts. The
 * mocked SocketManager captures its constructor options so the test can
 * invoke `getPlayhead` — exactly what the real SocketManager does once per
 * CONNECTED heartbeat — and captures `on(...)` handlers so tests can drive
 * connect/disconnect/command. `reloadPlayer` is spied on the prototype
 * (jsdom's `window.location` is non-configurable, and the seam IS the
 * contract: watchdog and REFRESH must share it).
 */

// ---- Mocks (must come before `import { PlayerEngine }`) ------------------

interface CapturedSocketOptions {
  getPlayhead?: () => unknown;
}

let capturedSocketOptions: CapturedSocketOptions | null = null;
let mockSocketHandlers: Record<string, Array<(payload: unknown) => void>> = {};
let connectSpy: Mock;
let startHeartbeatSpy: Mock;

vi.mock('../SocketManager', () => {
  class MockSocketManager {
    constructor(options: CapturedSocketOptions) {
      capturedSocketOptions = options;
    }
    connect(): void {
      connectSpy();
    }
    disconnect(): void { /* no-op */ }
    startHeartbeat(): void {
      startHeartbeatSpy();
    }
    setHeartbeatIntervalSeconds(): void { /* no-op */ }
    stopHeartbeat(): void { /* no-op */ }
    on(event: string, handler: (payload: unknown) => void): () => void {
      (mockSocketHandlers[event] ??= []).push(handler);
      return () => { /* no-op */ };
    }
    getSocket(): null {
      return null;
    }
    getClockOffsetMs(): number {
      return 0;
    }
  }
  return { SocketManager: MockSocketManager };
});

/** Playhead the mocked renderer reports; tests mutate it between beats. */
let mockPlayhead: PlaylistPlayheadSnapshot | null = null;
/**
 * Mode 23 — the disarm's VISUAL counterpart. Spied so the W1 test can assert
 * the mount is swapped to the designed placeholder with a "Content
 * unavailable" sub-line instead of being left on a frozen frame.
 */
const renderPlaceholderSpy = vi.fn();

vi.mock('../ContentRenderer', () => {
  class MockContentRenderer {
    constructor(_options: unknown) { /* no-op */ }
    renderPlaceholder(screen: Screen, opts?: unknown): void {
      renderPlaceholderSpy(screen, opts);
    }
    setOffline(_isOffline: boolean): void { /* no-op */ }
    showIdentifyOverlay(_screen: Screen): void { /* no-op */ }
    showWatermark(_on: boolean): void { /* no-op */ }
    showHoldingScreen(_lock: unknown): void { /* no-op */ }
    setContent = vi.fn((_payload: ScreenContentPayload): void => { /* spy */ });
    emitCurrentEnded(_reason: string): void { /* no-op */ }
    unmount(): void { /* no-op */ }
    getContentRoot(): HTMLElement { return document.createElement('div'); }
    getCurrentKind(): null { return null; }
    getPlaylistPlayhead(): PlaylistPlayheadSnapshot | null {
      return mockPlayhead;
    }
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

const diagnosticsReportError = vi.fn();

vi.mock('../DiagnosticsReporter', () => {
  class MockDiagnosticsReporter {
    constructor(_options: unknown) { /* no-op */ }
    reportError = diagnosticsReportError;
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
  fetchConfigConditional: vi.fn().mockResolvedValue({ notModified: true }),
  fetchTileConfigConditional: vi.fn().mockResolvedValue({ notModified: true }),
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
import type { PlayerPlayheadSample } from '../SocketManager';
import { getWatchdogTripRecord } from '../../utils/watchdog-storage';
import { logger } from '../../utils/logger';

// ---- Fixtures -------------------------------------------------------------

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

/** Stalled-by-default snapshot: bounded, timer-driven, multi-item. */
function snap(
  over: Partial<PlaylistPlayheadSnapshot> = {},
): PlaylistPlayheadSnapshot {
  return {
    itemId: 'item-1',
    index: 0,
    itemCount: 3,
    startedAtMs: BASE_MS,
    elapsedMs: 0,
    durationMs: 10_000,
    timerDriven: true,
    mounting: false,
    mountingStartedAtMs: null,
    ...over,
  };
}

/**
 * W3 fixture — the first-mount blind spot: a commit was initiated but never
 * landed, so itemId/startedAtMs/elapsedMs are all null and only the mounting
 * anchor betrays that the runner isn't idle. `durationMs` null exercises the
 * documented 5-min-floor fallback (duration may be unknown pre-commit).
 */
function mountingSnap(
  over: Partial<PlaylistPlayheadSnapshot> = {},
): PlaylistPlayheadSnapshot {
  return {
    itemId: null,
    index: 0,
    itemCount: 3,
    startedAtMs: null,
    elapsedMs: null,
    durationMs: null,
    timerDriven: true,
    mounting: true,
    mountingStartedAtMs: BASE_MS,
    ...over,
  };
}

/**
 * A config whose derived payload is a PLAYLIST — a different content
 * signature than makeConfig()'s placeholder, so the W1 budget tests can
 * assert per-signature scoping. The mocked ContentRenderer ignores the
 * payload; only the signature identity matters.
 */
function makePlaylistConfig(): PlayerConfig {
  const config = makeConfig();
  config.activePlaylist = {
    id: 'pl-1',
    name: 'Loop',
    defaults: { durationSeconds: 10, transition: { type: 'none' } },
    items: [
      {
        id: 'item-1',
        compositionId: 'c-1',
        composition: { id: 'c-1', canvasW: 1920, canvasH: 1080, placements: [] },
        durationSeconds: 10,
        transition: { type: 'none', durationMs: 0 },
        advance: null,
      },
      {
        id: 'item-2',
        compositionId: 'c-2',
        composition: { id: 'c-2', canvasW: 1920, canvasH: 1080, placements: [] },
        durationSeconds: 10,
        transition: { type: 'none', durationMs: 0 },
        advance: null,
      },
    ],
  } as unknown as PlayerConfig['activePlaylist'];
  return config;
}

// ---- Harness ---------------------------------------------------------------

const HEARTBEAT_MS = 30_000;
/** duration 10s → threshold = max(3×10s, 5min) = 5min = 10 gaps of 30s. */
const BEATS_TO_TRIP = 11;

describe('PlayerEngine playback watchdog', () => {
  let mount: HTMLElement;
  let engine: PlayerEngine | null;
  let reloadSpy: MockInstance;

  /**
   * One CONNECTED heartbeat tick: advance the (fake) clock by the heartbeat
   * cadence, refresh the snapshot's elapsed reading, and invoke the sampler
   * exactly as the real SocketManager does before each beat.
   */
  function beatAfter(ms = HEARTBEAT_MS): PlayerPlayheadSample | null {
    vi.advanceTimersByTime(ms);
    if (mockPlayhead && mockPlayhead.startedAtMs !== null) {
      mockPlayhead = {
        ...mockPlayhead,
        elapsedMs: Date.now() - mockPlayhead.startedAtMs,
      };
    }
    const getPlayhead = capturedSocketOptions?.getPlayhead;
    expect(getPlayhead).toBeTypeOf('function');
    return getPlayhead!() as PlayerPlayheadSample | null;
  }

  function fire(event: string, payload: unknown): void {
    for (const handler of mockSocketHandlers[event] ?? []) handler(payload);
  }

  /**
   * Boot a fresh engine (stopping any previous one first). Passing a config
   * simulates the post-reload boot of the W1 budget flow: the prototype
   * reload spy persists across engines, jsdom's localStorage persists the
   * trip record, and each boot re-runs start() exactly like a real reload.
   */
  async function bootConnected(
    config: PlayerConfig = makeConfig(),
  ): Promise<PlayerEngine> {
    engine?.stop();
    mockSocketHandlers = {};
    capturedSocketOptions = null;
    engine = new PlayerEngine({ token: 'tkn', config, mount });
    await engine.start();
    fire('connect', undefined);
    // Settle the cold-connect conditional refetch (mocked 304).
    await Promise.resolve();
    await Promise.resolve();
    return engine;
  }

  /** Drive one full stalled-trip cycle on the current engine. */
  function stallToTrip(): void {
    mockPlayhead = snap();
    for (let i = 0; i < BEATS_TO_TRIP; i += 1) beatAfter();
  }

  beforeEach(() => {
    capturedSocketOptions = null;
    mockSocketHandlers = {};
    connectSpy = vi.fn();
    startHeartbeatSpy = vi.fn();
    diagnosticsReportError.mockClear();
    mockPlayhead = null;
    engine = null;
    // W1/W2 persist across reloads via localStorage — isolate every test.
    window.localStorage.clear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(BASE_ISO));
    reloadSpy = vi
      .spyOn(
        PlayerEngine.prototype as unknown as {
          reloadPlayer(reason: string): void;
        },
        'reloadPlayer',
      )
      .mockImplementation(() => { /* no navigation in jsdom */ });
  });

  afterEach(() => {
    engine?.stop();
    mount.remove();
    reloadSpy.mockRestore();
    window.history.replaceState(null, '', '/');
    window.localStorage.clear();
    vi.useRealTimers();
  });

  it('ships the playhead mapped from the runner snapshot, and null when idle', async () => {
    await bootConnected();

    mockPlayhead = snap({ itemId: 'item-9', index: 2 });
    const sample = beatAfter();
    expect(sample).toEqual({
      itemId: 'item-9',
      index: 2,
      elapsedMs: HEARTBEAT_MS,
      lastAdvanceAtMs: BASE_MS,
    });

    // Idle states (sleep / design / wall / placeholder): no playhead at all.
    mockPlayhead = null;
    expect(beatAfter()).toBeNull();
  });

  it('trips exactly once on a genuinely stalled timer-driven item and reloads via the shared path', async () => {
    await bootConnected();
    mockPlayhead = snap(); // same itemId@startedAtMs on every beat = no progress

    for (let i = 0; i < BEATS_TO_TRIP - 1; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();

    beatAfter(); // accumulated observation crosses max(3×10s, 5min)
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadSpy).toHaveBeenCalledWith('playback watchdog');
    expect(diagnosticsReportError).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'renderer',
        message: expect.stringContaining('Playback watchdog tripped'),
      }),
    );

    // Latched: further stalled beats never double-fire the reload.
    for (let i = 0; i < 5; i += 1) beatAfter();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('REFRESH command routes through the SAME reload seam the watchdog uses', async () => {
    await bootConnected();
    fire('command', {
      screenId: 'screen-1',
      command: ScreenCommand.REFRESH,
      issuedAt: BASE_ISO,
      issuedByUserId: 'user-1',
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadSpy).toHaveBeenCalledWith('refresh command');
  });

  it('never trips while the playhead advances (startedAtMs moves)', async () => {
    await bootConnected();
    for (let i = 0; i < 30; i += 1) {
      // Each beat sees a fresh commit — normal 10s-item playback cadence is
      // slower than this, so this is the healthiest possible signal.
      mockPlayhead = snap({ startedAtMs: BASE_MS + i * HEARTBEAT_MS });
      beatAfter();
    }
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('never trips on an unbounded (hold-forever) item', async () => {
    await bootConnected();
    mockPlayhead = snap({ durationMs: null });
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('never trips on an end-based (non-timer-driven) item', async () => {
    await bootConnected();
    mockPlayhead = snap({ timerDriven: false });
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('never trips on a single-item playlist (long-form single video)', async () => {
    await bootConnected();
    mockPlayhead = snap({ itemCount: 1, durationMs: 10_000 });
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('disconnect resets the window: offline time never counts toward a stall', async () => {
    await bootConnected();
    mockPlayhead = snap();

    // 8 connected stalled beats (240s observed — under the 300s threshold).
    for (let i = 0; i < 9; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();

    // The link drops. In reality no heartbeat fires while disconnected; even
    // if a stray sample ran, the connected-gate resets the window.
    fire('disconnect', { reason: 'transport close' });
    for (let i = 0; i < 20; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();

    // Back online: the window restarts from zero — another 240s of stall is
    // still under threshold (480s total wall stall would have tripped had
    // the offline stretch counted).
    fire('connect', undefined);
    await Promise.resolve();
    for (let i = 0; i < 9; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();

    // …but a persistent genuine stall still self-heals eventually.
    for (let i = 0; i < 2; i += 1) beatAfter();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('caps per-gap credit: an OS-suspend clock jump cannot fast-forward the budget', async () => {
    await bootConnected();
    mockPlayhead = snap();

    // Four samples separated by 10-minute wall-clock jumps (30 min of wall
    // time, elapsed reads enormous). Each gap credits at most 45s → 135s
    // observed, far under the 300s threshold. Uncapped accounting would have
    // tripped after the first jump.
    for (let i = 0; i < 4; i += 1) beatAfter(10 * 60 * 1000);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('an idle (null) sample resets a partially-accumulated window', async () => {
    await bootConnected();
    mockPlayhead = snap();
    for (let i = 0; i < 9; i += 1) beatAfter(); // 240s observed
    expect(reloadSpy).not.toHaveBeenCalled();

    const stalled = mockPlayhead;
    mockPlayhead = null; // content swapped away (sleep / design / wall)
    beatAfter();
    mockPlayhead = stalled; // …and back to the same stale key
    for (let i = 0; i < 9; i += 1) beatAfter(); // 240s again — fresh window
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  // ---- W1 — reload budget --------------------------------------------------

  it('W1: three trips within an hour on the SAME content exhaust the budget — the watchdog DISARMS instead of reload-cycling, and a NEW signature re-arms it', async () => {
    // Trips 1–3: each boot self-heals via the (spied) reload; each new
    // bootConnected() simulates the post-reload boot with in-memory state
    // wiped but the localStorage trip record intact.
    for (let trip = 1; trip <= 3; trip += 1) {
      await bootConnected();
      stallToTrip();
      expect(reloadSpy).toHaveBeenCalledTimes(trip);
    }
    expect(getWatchdogTripRecord()?.count).toBe(3);

    // Boot 4, same content still wedged: the arm-time budget gate disarms —
    // no reload no matter how long the stall persists, one loud error, one
    // escalated diagnostics row.
    await bootConnected();
    diagnosticsReportError.mockClear();
    (logger.error as Mock).mockClear();
    renderPlaceholderSpy.mockClear();
    mockPlayhead = snap();
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).toHaveBeenCalledTimes(3);
    const disarmLogs = (logger.error as Mock).mock.calls.filter((call) =>
      String(call[0]).includes('PLAYBACK WATCHDOG DISARMED'),
    );
    expect(disarmLogs).toHaveLength(1);
    expect(diagnosticsReportError).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'renderer',
        message: expect.stringContaining('DISARMED'),
      }),
    );
    // MODE 23 — the disarm is now VISIBLE. Suppressing further self-heal is
    // correct, but leaving the wall frozen on a half-painted frame is
    // indistinguishable from a dead TV, so the mount is swapped to the
    // designed placeholder with a "Content unavailable" sub-line. Exactly
    // once per disarm episode, like the log and the diagnostics row.
    const unavailablePaints = renderPlaceholderSpy.mock.calls.filter(
      (call) =>
        (call[1] as { subline?: string } | undefined)?.subline ===
        'Content unavailable',
    );
    expect(unavailablePaints).toHaveLength(1);

    // Different content (new signature): the stale record is forgotten and a
    // genuine wedge on the NEW program self-heals again.
    await bootConnected(makePlaylistConfig());
    stallToTrip();
    expect(reloadSpy).toHaveBeenCalledTimes(4);
    expect(getWatchdogTripRecord()?.count).toBe(1);
  });

  it('W1: a clean hour forgets the record — the watchdog re-arms for the same content', async () => {
    for (let trip = 1; trip <= 3; trip += 1) {
      await bootConnected();
      stallToTrip();
    }
    expect(reloadSpy).toHaveBeenCalledTimes(3);

    // Budget exhausted: still stalled, but disarmed.
    await bootConnected();
    mockPlayhead = snap();
    for (let i = 0; i < 5; i += 1) beatAfter();
    expect(reloadSpy).toHaveBeenCalledTimes(3);

    // An hour with no trips elapses — the record ages out, the watchdog
    // re-arms, and a persistent stall self-heals again.
    beatAfter(61 * 60 * 1000);
    for (let i = 0; i < BEATS_TO_TRIP; i += 1) beatAfter();
    expect(reloadSpy).toHaveBeenCalledTimes(4);
    expect(getWatchdogTripRecord()?.count).toBe(1);
  });

  // ---- W2 — boot replay of persisted trip evidence --------------------------

  it('W2: trip evidence persisted at trip time is POSTed on the next boot, then cleared (budget bookkeeping survives)', async () => {
    await bootConnected();
    stallToTrip();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(getWatchdogTripRecord()?.pendingReport).toMatchObject({
      reason: 'no-advance',
      itemId: 'item-1',
      tripCount: 1,
    });

    // Post-reload boot: the evidence reaches the dashboard through the
    // normal DiagnosticsReporter seam (never racing a reload again)…
    diagnosticsReportError.mockClear();
    await bootConnected();
    expect(diagnosticsReportError).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'renderer',
        message: expect.stringContaining('reason=no-advance'),
      }),
    );
    // …and ONLY the pending report is cleared — count/lastTripAt ARE the
    // reload budget and must survive the replay.
    const after = getWatchdogTripRecord();
    expect(after?.pendingReport).toBeNull();
    expect(after?.count).toBe(1);

    // A further boot replays nothing.
    diagnosticsReportError.mockClear();
    await bootConnected();
    expect(diagnosticsReportError).not.toHaveBeenCalled();
  });

  // ---- W3 — first-mount blind spot ------------------------------------------

  it('W3: a wedged INITIAL mount (commit never lands) trips after the 5-min floor and records a mount-stall trip', async () => {
    await bootConnected();
    mockPlayhead = mountingSnap();

    for (let i = 0; i < BEATS_TO_TRIP - 1; i += 1) {
      // While mounting there is never a telemetry sample (itemId is null).
      expect(beatAfter()).toBeNull();
    }
    expect(reloadSpy).not.toHaveBeenCalled();

    beatAfter();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadSpy).toHaveBeenCalledWith('playback watchdog');
    expect(diagnosticsReportError).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'renderer',
        message: expect.stringContaining('has not committed'),
      }),
    );
    // The W1 budget applies to mounting trips too — the record carries the
    // mount-stall evidence for the W2 boot replay.
    expect(getWatchdogTripRecord()?.pendingReport).toMatchObject({
      reason: 'mount-stall',
      itemId: null,
      tripCount: 1,
    });
  });

  it('W3 never trips: single-item playlist mounting', async () => {
    await bootConnected();
    mockPlayhead = mountingSnap({ itemCount: 1 });
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('W3 never trips: end-based (non-timer-driven) target item', async () => {
    await bootConnected();
    mockPlayhead = mountingSnap({ timerDriven: false });
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('W3 never trips: a null-commit snapshot WITHOUT a mounting flag stays idle', async () => {
    await bootConnected();
    mockPlayhead = mountingSnap({ mounting: false, mountingStartedAtMs: null });
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('W3 never trips while disconnected, and the window restarts on reconnect', async () => {
    await bootConnected();
    mockPlayhead = mountingSnap();
    for (let i = 0; i < 9; i += 1) beatAfter(); // 240s — under the 300s floor
    fire('disconnect', { reason: 'transport close' });
    for (let i = 0; i < 20; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();

    fire('connect', undefined);
    await Promise.resolve();
    for (let i = 0; i < 9; i += 1) beatAfter(); // fresh window — still under
    expect(reloadSpy).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i += 1) beatAfter();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('W3: a commit landing mid-window resets it (mounting → committed opens a fresh window)', async () => {
    await bootConnected();
    mockPlayhead = mountingSnap();
    for (let i = 0; i < 9; i += 1) beatAfter(); // 240s of mounting observed

    // The commit lands — the stall class switches to the committed-item key,
    // which must NOT inherit the mounting window's accumulated time.
    mockPlayhead = snap({ startedAtMs: Date.now() });
    for (let i = 0; i < 9; i += 1) beatAfter(); // 240s again — fresh window
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('recorder mode: heartbeat never starts, and the stall check refuses to trip regardless', async () => {
    window.history.replaceState(null, '', '/?recorderToken=x');
    engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();

    // The recorder grant is HTTP-only: no socket, no heartbeat → the sampler
    // is never driven in production.
    expect(connectSpy).not.toHaveBeenCalled();
    expect(startHeartbeatSpy).not.toHaveBeenCalled();

    // Belt-and-braces: even a directly-driven stalled sample never trips
    // (recorder mode sets status 'connected', so this exercises the explicit
    // isRecorderMode gate).
    mockPlayhead = snap();
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();

    // …and the W3 mounting-stall class honours the same gate.
    mockPlayhead = mountingSnap();
    for (let i = 0; i < 30; i += 1) beatAfter();
    expect(reloadSpy).not.toHaveBeenCalled();
  });
});
