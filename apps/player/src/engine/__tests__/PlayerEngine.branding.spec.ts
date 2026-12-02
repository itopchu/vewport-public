import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ScreenOrientation,
  ScreenStatus,
  type PlayerConfig,
  type PlayerPlaybackLock,
  type Screen,
  type ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * FREE-tier branding wiring at the PlayerEngine level.
 *
 * Contract under test:
 *   - On every config apply (cold boot + resync) the engine forwards
 *     `config.showWatermark` to `renderer.showWatermark` and
 *     `config.playbackLock` to `renderer.showHoldingScreen`.
 *   - PLAYBACK-LOCK SHORT-CIRCUIT: when `config.playbackLock` is set the
 *     engine mounts the holding screen and does NOT synthesize/start content
 *     (`setContent` is never called for that config).
 *   - A live `content:updated` socket event is suppressed while the engine's
 *     config is locked (the held content is replayed from config once the
 *     lock clears).
 *   - Clearing the lock on a later config resync replays content (resumes
 *     playback).
 *   - Absent fields on an older payload default safely (no mark, no lock,
 *     normal playback).
 *
 * Mock seam mirrors PlayerEngine.reconnect.spec.ts: SocketManager captures
 * its handlers into a shared store the test triggers; ContentRenderer's
 * branding + content methods are shared spies.
 */

// ---- Shared spies ---------------------------------------------------------

const showWatermarkSpy = vi.fn((_show: boolean): void => { /* spy */ });
const showHoldingScreenSpy = vi.fn(
  (_lock: PlayerPlaybackLock | null): void => { /* spy */ },
);
const setContentSpy = vi.fn((_payload: ScreenContentPayload): void => { /* spy */ });

interface MockSocketHandlerMap {
  connect: Array<() => void>;
  configUpdated: Array<(event: { screenId: string }) => void>;
  contentUpdated: Array<(event: { screenId: string; payload: ScreenContentPayload }) => void>;
}

const mockSocketHandlers: MockSocketHandlerMap = {
  connect: [],
  configUpdated: [],
  contentUpdated: [],
};

vi.mock('../SocketManager', () => {
  class MockSocketManager {
    constructor(_options: { url: string; token: string }) { /* no-op */ }
    connect(): void { /* no-op */ }
    disconnect(): void { /* no-op */ }
    startHeartbeat(): void { /* no-op */ }
    setHeartbeatIntervalSeconds(): void { /* no-op */ }
    getClockOffsetMs(): number { return 0; }
    on(event: string, handler: (payload: unknown) => void): () => void {
      if (event === 'connect') {
        mockSocketHandlers.connect.push(handler as () => void);
      } else if (event === 'config:updated') {
        mockSocketHandlers.configUpdated.push(handler as (event: { screenId: string }) => void);
      } else if (event === 'content:updated') {
        mockSocketHandlers.contentUpdated.push(
          handler as (event: {
            screenId: string;
            payload: ScreenContentPayload;
          }) => void,
        );
      }
      return () => { /* no-op unsub for these tests */ };
    }
    getSocket(): null { return null; }
  }
  return { SocketManager: MockSocketManager };
});

vi.mock('../SnapshotCapturer', () => {
  class MockSnapshotCapturer {
    constructor(_options: unknown) { /* no-op */ }
    start(): void { /* no-op */ }
    stop(): void { /* no-op */ }
    onContentSwapped(): void { /* no-op */ }
    captureNow(_reason: string): void { /* no-op */ }
  }
  return { SnapshotCapturer: MockSnapshotCapturer };
});

vi.mock('../ContentRenderer', () => {
  class MockContentRenderer {
    constructor(_options: unknown) { /* no-op */ }
    renderPlaceholder(_screen: Screen): void { /* no-op */ }
    setOffline(_isOffline: boolean): void { /* no-op */ }
    showIdentifyOverlay(_screen: Screen): void { /* no-op */ }
    showWatermark = showWatermarkSpy;
    showHoldingScreen = showHoldingScreenSpy;
    isPlaybackLocked(): boolean { return false; }
    setContent = setContentSpy;
    emitCurrentEnded(_reason: string): void { /* no-op */ }
    applyVideoWallTick(_tick: unknown): void { /* no-op */ }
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
    onContentChanged(_p: unknown, _n: unknown, _r: string): void { /* no-op */ }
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

vi.mock('../../utils/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../../utils/api')>();
  return { ...actual, fetchConfig: vi.fn(), fetchConfigConditional: vi.fn(), postDiagnostic: vi.fn().mockResolvedValue({ accepted: true }) };
});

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
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// ---- Now import the thing under test --------------------------------------

import { PlayerEngine } from '../PlayerEngine';
import * as api from '../../utils/api';
import { setStoredConfig } from '../../utils/storage';
import type { ConditionalConfigResult } from '../../utils/api';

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
    lastSeenAt: '2026-06-03T01:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-06-01T12:00:00.000Z',
    updatedAt: '2026-06-03T01:00:00.000Z',
  };
}

function lock(): PlayerPlaybackLock {
  return {
    reason: 'free_expired',
    title: 'Your free period has ended',
    message: 'Upgrade to resume playback.',
  };
}

function livestreamConfig(): PlayerConfig {
  return {
    screen: makeScreen(),
    organization: { id: 'org-1', name: 'Acme', branding: null },
    heartbeatIntervalSeconds: 30,
    wsNamespace: '/screens',
    activeDesign: null,
    activePlaylist: null,
    activeLivestreamUrl: 'https://cdn.example/live.m3u8',
    activeVideoWall: null,
    activeSchedule: null,
    showWatermark: false,
    disconnectPinRequired: false,
    playbackLock: null,
  };
}

function makeConfig(
  overrides: Partial<Pick<PlayerConfig, 'showWatermark' | 'playbackLock'>> = {},
): PlayerConfig {
  return { ...livestreamConfig(), ...overrides };
}

/**
 * Older API payloads minted before the two fields existed. Cast through
 * `unknown` because the current type requires them — the engine must default
 * safely at runtime regardless.
 */
function legacyConfig(): PlayerConfig {
  const c = livestreamConfig() as Partial<PlayerConfig>;
  delete c.showWatermark;
  delete c.playbackLock;
  return c as PlayerConfig;
}

function content(): ScreenContentPayload {
  return {
    kind: 'livestream',
    url: 'https://cdn.example/pushed.m3u8',
    assignedAt: '2026-06-03T00:00:00.000Z',
    reason: 'assigned',
  };
}

function emitContentUpdated(payload: ScreenContentPayload = content()): void {
  for (const handler of mockSocketHandlers.contentUpdated) {
    handler({ screenId: 'screen-1', payload });
  }
}

// ---- Tests ----------------------------------------------------------------

describe('PlayerEngine — FREE-tier branding wiring', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mockSocketHandlers.connect.length = 0;
    mockSocketHandlers.configUpdated.length = 0;
    mockSocketHandlers.contentUpdated.length = 0;
    showWatermarkSpy.mockClear();
    showHoldingScreenSpy.mockClear();
    setContentSpy.mockClear();
    fetchConfigMock.mockReset();
    vi.mocked(setStoredConfig).mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('forwards showWatermark + playbackLock on cold boot', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig({ showWatermark: true }),
      mount,
    });
    await engine.start();

    expect(showWatermarkSpy).toHaveBeenCalledWith(true);
    expect(showHoldingScreenSpy).toHaveBeenCalledWith(null);
    engine.stop();
  });

  it('SHORT-CIRCUIT: a locked cold-boot config mounts the holding screen and never starts content', async () => {
    const l = lock();
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig({ playbackLock: l }),
      mount,
    });
    await engine.start();

    expect(showHoldingScreenSpy).toHaveBeenCalledWith(l);
    expect(setContentSpy).not.toHaveBeenCalled();
    expect(setStoredConfig).not.toHaveBeenCalled();
    engine.stop();
  });

  it('checkpoints live content before a duplicate can return without rendering', async () => {
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();
    const payload = { ...content(), withSound: true };
    const updates: PlayerConfig[] = [];
    engine.on('configUpdated', next => updates.push(next));
    emitContentUpdated(payload);
    emitContentUpdated(payload);
    expect(setStoredConfig).toHaveBeenCalledTimes(2);
    expect(setStoredConfig).toHaveBeenLastCalledWith(expect.objectContaining({ lastContent: payload }));
    expect(updates).toHaveLength(2);
    engine.stop();
  });

  it('preserves the newer program while applying late authority and coalescing a fresh read', async () => {
    let finish: (value: { notModified: false; config: PlayerConfig; etag: null }) => void = () => { throw new Error('Request not started'); };
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let finishFresh: (value: { notModified: false; config: PlayerConfig; etag: null }) => void = () => { throw new Error('Fresh request not started'); };
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { finishFresh = resolve; }));
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();
    for (const handler of mockSocketHandlers.connect) handler();
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    emitContentUpdated();
    emitContentUpdated(); // Duplicate pushes must not suppress fresh authority.
    const authoritative = makeConfig({ playbackLock: lock(), showWatermark: true });
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: authoritative, etag: null });
    finish({ notModified: false, config: authoritative, etag: null });
    await vi.waitFor(() => expect(fetchConfigMock).toHaveBeenCalledTimes(2));
    expect(fetchConfigMock).toHaveBeenLastCalledWith(null, expect.any(AbortSignal));
    expect(setStoredConfig).toHaveBeenLastCalledWith(expect.objectContaining({ lastContent: content(), playbackLock: lock(), showWatermark: true }));
    expect(showHoldingScreenSpy).toHaveBeenLastCalledWith(lock());
    finishFresh({ notModified: false, config: authoritative, etag: null });
    await vi.waitFor(() => expect(setStoredConfig).toHaveBeenLastCalledWith(authoritative));
    expect(fetchConfigMock).toHaveBeenCalledTimes(3);
    engine.stop();
  });

  it('hydrates a pushed schedule boundary and returns to the server fallback without reload', async () => {
    vi.useFakeTimers();
    const initial = makeConfig();
    const scheduled: PlayerConfig = {
      ...initial, activeLivestreamUrl: 'https://cdn.example/pushed.m3u8',
      activeSchedule: { id: 'schedule-1', name: 'Brief takeover', resolvedAt: new Date().toISOString(), nextBoundaryAt: new Date(Date.now() + 2000).toISOString() },
    };
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: scheduled, etag: 'scheduled' });
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: initial, etag: 'fallback' });
    const engine = new PlayerEngine({ token: 'tkn', config: initial, mount });
    try {
      await engine.start(); emitContentUpdated();
      await vi.waitFor(() => expect(setStoredConfig).toHaveBeenLastCalledWith(scheduled));
      await vi.advanceTimersByTimeAsync(2100);
      expect(fetchConfigMock).toHaveBeenCalledTimes(2);
      expect(setStoredConfig).toHaveBeenLastCalledWith(initial);
      expect(setContentSpy).toHaveBeenLastCalledWith(expect.objectContaining({ url: initial.activeLivestreamUrl }));
    } finally { engine.stop(); vi.useRealTimers(); }
  });

  it.each<ScreenContentPayload>([
    { kind: 'livestream', url: 'https://cdn.example/live.m3u8', withSound: true, assignedAt: '2026-06-03T00:00:00Z', reason: 'assigned' },
    { kind: 'sleep', assignedAt: '2026-06-03T00:00:00Z', reason: 'assigned' },
    { kind: 'design', design: null, designId: null, designName: null, assignedAt: '2026-06-03T00:00:00Z', reason: 'unassigned' },
    { kind: 'playlist', playlist: null, playlistId: null, playlistName: null, assignedAt: '2026-06-03T00:00:00Z', reason: 'unassigned' },
    { kind: 'videowall', videoWall: null, assignedAt: '2026-06-03T00:00:00Z', reason: 'assigned' },
  ])('boots the exact $kind checkpoint while preserving config authority', async payload => {
    const original = makeConfig({ showWatermark: true });
    const engine = new PlayerEngine({ token: 'tkn', config: original, mount });
    await engine.start();
    emitContentUpdated(payload);
    const saved = vi.mocked(setStoredConfig).mock.lastCall?.[0];
    expect(saved).toEqual({ ...original, activeDesign: null, activePlaylist: null, activeLivestreamUrl: null, activeVideoWall: null, lastContent: payload });
    engine.stop();
    if (!saved) throw new Error('Missing persisted checkpoint');
    setContentSpy.mockClear();
    const rebooted = new PlayerEngine({ token: 'tkn', config: saved, mount });
    await rebooted.start();
    expect(setContentSpy).toHaveBeenLastCalledWith(payload);
    expect(showWatermarkSpy).toHaveBeenLastCalledWith(true);
    rebooted.stop();
  });

  it('replaces a cached push with the next fresh authoritative server config', async () => {
    const cached: PlayerConfig = { ...makeConfig(), lastContent: { kind: 'sleep', assignedAt: '2026-06-03T00:00:00Z', reason: 'assigned' } };
    const fresh = makeConfig({ showWatermark: true });
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: fresh, etag: 'fresh-config' });
    const engine = new PlayerEngine({ token: 'tkn', config: cached, mount });
    await engine.start();
    for (const handler of mockSocketHandlers.connect) handler();
    await vi.waitFor(() => expect(setStoredConfig).toHaveBeenLastCalledWith(fresh));
    expect(vi.mocked(setStoredConfig).mock.lastCall?.[0].lastContent).toBeUndefined();
    expect(setContentSpy).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'livestream', url: fresh.activeLivestreamUrl }));
    expect(showWatermarkSpy).toHaveBeenLastCalledWith(true);
    engine.stop();
  });

  it.each(['deadline', 'stop'] as const)('aborts a stalled replacement config read on %s', async reason => {
    vi.useFakeTimers();
    let finish: (value: { notModified: false; config: PlayerConfig; etag: null }) => void = () => { throw new Error('Request not started'); };
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fetchConfigMock.mockImplementationOnce((_etag: string | null, signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    try {
      await engine.start();
      for (const handler of mockSocketHandlers.connect) handler();
      emitContentUpdated();
      finish({ notModified: false, config: makeConfig(), etag: null });
      await vi.waitFor(() => expect(fetchConfigMock).toHaveBeenCalledTimes(2));
      const signal = fetchConfigMock.mock.calls[1]?.[1] as AbortSignal;
      expect(signal.aborted).toBe(false);
      if (reason === 'stop') engine.stop();
      else await vi.advanceTimersByTimeAsync(10_000);
      expect(signal.aborted).toBe(true);
      expect(fetchConfigMock).toHaveBeenCalledTimes(2);
    } finally {
      engine.stop();
      vi.useRealTimers();
    }
  });

  it('keeps newer HTTP authority when an older unlocked reply arrives and replacement fails', async () => {
    let finishOld: (value: { notModified: false; config: PlayerConfig; etag: null }) => void = () => { throw new Error('Request not started'); };
    const locked = makeConfig({ playbackLock: lock() });
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: locked, etag: 'locked' });
    fetchConfigMock.mockRejectedValueOnce(new Error('Synthetic replacement outage'));
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();
    for (const handler of mockSocketHandlers.connect) handler();
    for (const handler of mockSocketHandlers.configUpdated) handler({ screenId: 'screen-1' });
    await vi.waitFor(() => expect(setStoredConfig).toHaveBeenLastCalledWith(locked));
    setContentSpy.mockClear();
    finishOld({ notModified: false, config: makeConfig(), etag: null });
    await Promise.resolve();
    expect(fetchConfigMock).toHaveBeenCalledTimes(2);
    for (const handler of mockSocketHandlers.configUpdated) handler({ screenId: 'screen-1' });
    await vi.waitFor(() => expect(fetchConfigMock).toHaveBeenCalledTimes(3));
    expect(setStoredConfig).toHaveBeenCalledTimes(1);
    expect(setStoredConfig).toHaveBeenLastCalledWith(locked);
    expect(showHoldingScreenSpy).toHaveBeenLastCalledWith(lock());
    expect(setContentSpy).not.toHaveBeenCalled();
    engine.stop();
  });

  it('accepts the younger full config when the older HTTP request finishes first', async () => {
    let first: (value: ConditionalConfigResult) => void = () => { throw new Error('First request missing'); };
    let second: (value: ConditionalConfigResult) => void = () => { throw new Error('Second request missing'); };
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { first = resolve; }));
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { second = resolve; }));
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    await engine.start();
    for (const handler of mockSocketHandlers.connect) handler();
    for (const handler of mockSocketHandlers.configUpdated) handler({ screenId: 'screen-1' });
    first({ notModified: false, config: makeConfig(), etag: 'old' });
    await vi.waitFor(() => expect(setStoredConfig).toHaveBeenCalledTimes(1));
    const fresh: PlayerConfig = { ...makeConfig({ showWatermark: true }), activeLivestreamUrl: 'https://cdn.example/new-program.m3u8' };
    second({ notModified: false, config: fresh, etag: 'new' });
    await vi.waitFor(() => expect(setStoredConfig).toHaveBeenLastCalledWith(fresh));
    expect(setContentSpy).toHaveBeenLastCalledWith(expect.objectContaining({ url: fresh.activeLivestreamUrl }));
    expect(fetchConfigMock).toHaveBeenCalledTimes(2);
    engine.stop();
  });

  it('refetches a 304 that validates an ETag replaced by another HTTP response', async () => {
    let changedReply: (value: ConditionalConfigResult) => void = () => { throw new Error('Changed request missing'); };
    let unchangedReply: (value: ConditionalConfigResult) => void = () => { throw new Error('Conditional request missing'); };
    const initial = makeConfig(), changed = makeConfig({ showWatermark: true }), fresh = makeConfig({ playbackLock: lock() });
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: initial, etag: 'initial' });
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { changedReply = resolve; }));
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { unchangedReply = resolve; }));
    fetchConfigMock.mockResolvedValueOnce({ notModified: false, config: fresh, etag: 'fresh' });
    const engine = new PlayerEngine({ token: 'tkn', config: initial, mount });
    await engine.start(); for (const handler of mockSocketHandlers.connect) handler();
    await vi.waitFor(() => expect(setStoredConfig).toHaveBeenCalledTimes(1));
    for (const handler of mockSocketHandlers.configUpdated) { handler({ screenId: 'screen-1' }); handler({ screenId: 'screen-1' }); }
    expect(fetchConfigMock.mock.calls[1]?.[0]).toBe('initial');
    expect(fetchConfigMock.mock.calls[2]?.[0]).toBe('initial');
    changedReply({ notModified: false, config: changed, etag: 'changed' });
    await vi.waitFor(() => expect(setStoredConfig).toHaveBeenLastCalledWith(changed));
    unchangedReply({ notModified: true });
    await vi.waitFor(() => expect(setStoredConfig).toHaveBeenLastCalledWith(fresh));
    expect(fetchConfigMock).toHaveBeenCalledTimes(4);
    expect(fetchConfigMock).toHaveBeenLastCalledWith(null, expect.any(AbortSignal));
    engine.stop();
  });

  it('keeps pending refresh demand inside the original corrective-read deadline', async () => {
    vi.useFakeTimers();
    let first: (value: ConditionalConfigResult) => void = () => { throw new Error('First request missing'); };
    let corrective: (value: ConditionalConfigResult) => void = () => { throw new Error('Corrective request missing'); };
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { first = resolve; }));
    fetchConfigMock.mockImplementationOnce(() => new Promise(resolve => { corrective = resolve; }));
    fetchConfigMock.mockImplementationOnce((_etag: string | null, signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const engine = new PlayerEngine({ token: 'tkn', config: makeConfig(), mount });
    try {
      await engine.start(); for (const handler of mockSocketHandlers.connect) handler();
      emitContentUpdated(); first({ notModified: false, config: makeConfig(), etag: 'old' });
      await vi.waitFor(() => expect(fetchConfigMock).toHaveBeenCalledTimes(2));
      const signal = fetchConfigMock.mock.calls[1]?.[1] as AbortSignal;
      await vi.advanceTimersByTimeAsync(9000);
      const newest: ScreenContentPayload = { kind: 'livestream', url: 'https://cdn.example/newest.m3u8', assignedAt: '2026-06-03T00:00:01Z', reason: 'assigned' };
      emitContentUpdated(newest);
      corrective({ notModified: false, config: makeConfig({ showWatermark: true }), etag: 'intermediate' });
      await vi.waitFor(() => expect(fetchConfigMock).toHaveBeenCalledTimes(3));
      expect(fetchConfigMock.mock.calls[2]?.[1]).toBe(signal);
      await vi.advanceTimersByTimeAsync(1000);
      expect(signal.aborted).toBe(true);
      expect(setStoredConfig).toHaveBeenLastCalledWith(expect.objectContaining({ lastContent: newest, showWatermark: true }));
      expect(fetchConfigMock).toHaveBeenCalledTimes(3);
    } finally { engine.stop(); vi.useRealTimers(); }
  });

  it('an unlocked config starts content normally (setContent fires)', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(),
      mount,
    });
    await engine.start();

    expect(showHoldingScreenSpy).toHaveBeenCalledWith(null);
    expect(setContentSpy).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('suppresses a live content:updated while the config is locked', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig({ playbackLock: lock() }),
      mount,
    });
    await engine.start();
    setContentSpy.mockClear();

    emitContentUpdated();

    // The pushed content must NOT play behind the holding card.
    expect(setContentSpy).not.toHaveBeenCalled();
    expect(setStoredConfig).not.toHaveBeenCalled();
    engine.stop();
  });

  it('passes a live content:updated through when not locked', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig(),
      mount,
    });
    await engine.start();
    setContentSpy.mockClear();

    emitContentUpdated();

    expect(setContentSpy).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('RESUME: clearing the lock on a config resync replays content', async () => {
    // Boot locked.
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig({ playbackLock: lock() }),
      mount,
    });
    await engine.start();
    expect(setContentSpy).not.toHaveBeenCalled();

    // A later config poll clears the lock; the engine re-pulls and replays.
    fetchConfigMock.mockResolvedValue({ notModified: false, config: makeConfig({ playbackLock: null }), etag: null });
    // Drive the cold-connect resync path: fire the captured `connect` handler.
    for (const handler of mockSocketHandlers.connect) handler();

    // reloadConfigFromServer is async (await fetchConfig → applyConfigContent);
    // poll until the lock clears rather than guessing the exact microtask count.
    await vi.waitFor(() => {
      expect(showHoldingScreenSpy).toHaveBeenLastCalledWith(null);
    });
    expect(setContentSpy).toHaveBeenCalled();
    engine.stop();
  });

  it('defaults safely on an older payload missing both fields', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: legacyConfig(),
      mount,
    });
    await engine.start();

    // No mark, no lock, content plays.
    expect(showWatermarkSpy).toHaveBeenCalledWith(false);
    expect(showHoldingScreenSpy).toHaveBeenCalledWith(null);
    expect(setContentSpy).toHaveBeenCalledTimes(1);
    engine.stop();
  });
});
