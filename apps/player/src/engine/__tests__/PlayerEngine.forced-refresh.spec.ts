import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ScreenOrientation,
  ScreenStatus,
  type PlayerConfig,
  type ResolvedPlaylist,
  type Screen,
  type ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * Sprint-4 item 4.3 — kill the forced-refresh flash.
 *
 * The 6h urlRefreshTimer and the WS reconnect handler call
 * reloadConfigFromServer with `forceReRender`, whose ONLY purpose is presign
 * renewal: rotated `?X-Amz-…` URLs are normalised out of contentSignature, so
 * without the force the dedup would skip exactly the apply that delivers the
 * fresh URLs. But a blanket force used to re-apply even byte-identical
 * payloads — tearing down and re-mounting unchanged content (the flash).
 *
 * Contract under test (classification by contentRawKey — URLs verbatim,
 * assignedAt stripped):
 *   - forced refresh, byte-identical payload (token mode) → ZERO re-render:
 *     renderer.setContent (the apply seam) is never invoked;
 *   - forced refresh, X-Amz-only rotation → exactly ONE normal re-apply
 *     carrying the rotated URLs (per-kind reconciliation patches in place);
 *     repeating the same rotated payload is again a skip;
 *   - genuinely changed content still re-renders;
 *   - the reconnect path behaves identically (presigns may have expired
 *     mid-disconnect — rotation must reach the DOM, identity must not flash).
 *
 * Mock seam mirrors PlayerEngine.url-refresh.spec.ts.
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
    getClockOffsetMs(): number { return 0; }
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

const setContentSpy = vi.hoisted(() =>
  vi.fn((_payload: ScreenContentPayload): void => { /* spy */ }),
);
const renderPlaceholderSpy = vi.hoisted(() =>
  vi.fn((_screen: Screen): void => { /* spy */ }),
);

vi.mock('../ContentRenderer', () => {
  class MockContentRenderer {
    constructor(_options: unknown) { /* no-op */ }
    renderPlaceholder = renderPlaceholderSpy;
    setOffline(_isOffline: boolean): void { /* no-op */ }
    showIdentifyOverlay(_screen: Screen): void { /* no-op */ }
    showWatermark(_on: boolean): void { /* no-op */ }
    showHoldingScreen(_lock: unknown): void { /* no-op */ }
    setContent = setContentSpy;
    emitCurrentEnded(_reason: string): void { /* no-op */ }
    unmount(): void { /* no-op */ }
    getContentRoot(): HTMLElement { return document.createElement('div'); }
    getCurrentKind(): null { return null; }
    getPlaylistPlayhead(): null { return null; }
    realignPlaylistClock(): void { /* no-op */ }
    reseedVideoWall(): void { /* no-op */ }
    applyVideoWallTick(_tick: unknown): void { /* no-op */ }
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
    lastSeenAt: '2026-07-15T01:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-07-15T01:00:00.000Z',
    updatedAt: '2026-07-15T01:00:00.000Z',
  };
}

/**
 * A minimal resolved playlist whose single item carries one presigned media
 * URL. `sig` is the rotating X-Amz portion; `itemId` changes the content
 * IDENTITY (a genuine edit).
 */
function makePlaylist(sig: string, itemId = 'item-1'): ResolvedPlaylist {
  return {
    id: 'pl-1',
    name: 'Loop',
    defaults: { durationSeconds: 10, transition: { type: 'none' } },
    items: [
      {
        id: itemId,
        compositionId: 'c-1',
        composition: {
          id: 'c-1',
          canvasW: 1920,
          canvasH: 1080,
          placements: [
            {
              id: 'p-1',
              content: {
                kind: 'media',
                url:
                  'https://s3.example.com/media/video.mp4' +
                  '?X-Amz-Credential=abc&X-Amz-Signature=' +
                  sig,
                mediaType: 'video',
              },
            },
          ],
        },
        durationSeconds: 10,
        transition: { type: 'none', durationMs: 0 },
        advance: null,
      },
    ],
  } as unknown as ResolvedPlaylist;
}

function makeConfig(sig: string, itemId = 'item-1'): PlayerConfig {
  return {
    screen: makeScreen(),
    organization: { id: 'org-1', name: 'Acme', branding: null },
    heartbeatIntervalSeconds: 30,
    wsNamespace: '/screens',
    activeDesign: null,
    activePlaylist: makePlaylist(sig, itemId),
    activeLivestreamUrl: null,
    activeVideoWall: null,
    activeSchedule: null,
    showWatermark: false,
    disconnectPinRequired: false,
    playbackLock: null,
  };
}

/**
 * A config whose winning content slot is a bucket-hosted LIVESTREAM whose
 * URL carries a rotating presign — the payload-signer walks
 * `activeLivestreamUrl` like any other bucket URL, so in presign mode it
 * rotates on every resolve exactly like the playlist media above.
 */
function makeLivestreamConfig(sig: string): PlayerConfig {
  const config = makeConfig(sig);
  config.activePlaylist = null;
  config.activeLivestreamUrl =
    'https://s3.example.com/live/lobby.m3u8' +
    '?X-Amz-Credential=abc&X-Amz-Signature=' +
    sig;
  return config;
}

function queueFetch(config: PlayerConfig): void {
  fetchConfigMock.mockResolvedValueOnce({
    notModified: false,
    config,
    etag: null,
  });
}

function payloadUrl(payload: ScreenContentPayload): string | null {
  if (payload.kind !== 'playlist' || !payload.playlist) return null;
  const item = payload.playlist.items[0] as unknown as {
    composition: { placements: Array<{ content: { url: string } }> };
  };
  return item.composition.placements[0]?.content.url ?? null;
}

function triggerReconnect(attempt = 1): void {
  for (const handler of mockSocketHandlers.reconnect) {
    handler({ attempt });
  }
}

// ---- Tests ----------------------------------------------------------------

describe('PlayerEngine forced refresh — signature/raw-key classification (4.3)', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mockSocketHandlers.reconnect.length = 0;
    fetchConfigMock.mockReset();
    setContentSpy.mockClear();
    renderPlaceholderSpy.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    vi.useFakeTimers();
  });

  afterEach(() => {
    mount.remove();
    vi.useRealTimers();
  });

  it('a forced 6h refresh with a byte-identical payload never re-renders', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig('aaa'),
      mount,
    });
    await engine.start();
    // Boot apply mounted the playlist once (start() also paints the boot
    // placeholder exactly once before content lands).
    expect(setContentSpy).toHaveBeenCalledTimes(1);
    const bootPlaceholderCalls = renderPlaceholderSpy.mock.calls.length;

    // Token mode: the refetched payload is byte-identical (URLs stable).
    queueFetch(makeConfig('aaa'));
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    // Zero re-render: the apply seam was never touched again.
    expect(setContentSpy).toHaveBeenCalledTimes(1);
    expect(renderPlaceholderSpy.mock.calls.length).toBe(bootPlaceholderCalls);

    engine.stop();
  });

  it('a forced 6h refresh with X-Amz-only rotation re-applies EXACTLY once, carrying the fresh URL', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig('aaa'),
      mount,
    });
    await engine.start();
    expect(setContentSpy).toHaveBeenCalledTimes(1);

    // Presign mode: same program, rotated signature — identity-equal
    // (contentSignature strips X-Amz) but byte-different. The fresh URL MUST
    // reach the renderer (old presign expires in 8h).
    queueFetch(makeConfig('bbb'));
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(setContentSpy).toHaveBeenCalledTimes(2);
    const applied = setContentSpy.mock.calls[1]![0];
    expect(payloadUrl(applied)).toContain('X-Amz-Signature=bbb');

    // The rotated payload is now the tracked raw key: re-forcing the SAME
    // bytes is again a full skip (no churn between rotations).
    queueFetch(makeConfig('bbb'));
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(2);
    expect(setContentSpy).toHaveBeenCalledTimes(2);

    engine.stop();
  });

  it('genuinely changed content still re-renders on the forced path', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig('aaa', 'item-1'),
      mount,
    });
    await engine.start();
    expect(setContentSpy).toHaveBeenCalledTimes(1);

    // A real edit (new item id) — the signature itself changes.
    queueFetch(makeConfig('aaa', 'item-2'));
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(setContentSpy).toHaveBeenCalledTimes(2);
    const applied = setContentSpy.mock.calls[1]![0];
    expect(applied.kind).toBe('playlist');
    if (applied.kind === 'playlist') {
      expect(applied.playlist?.items[0]?.id).toBe('item-2');
    }

    engine.stop();
  });

  it('reconnect: byte-identical config skips, rotated presigns patch through', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeConfig('aaa'),
      mount,
    });
    await engine.start();
    expect(setContentSpy).toHaveBeenCalledTimes(1);

    // Reconnect with nothing changed (token mode): no flash.
    queueFetch(makeConfig('aaa'));
    triggerReconnect();
    await vi.waitFor(() => {
      expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    });
    expect(setContentSpy).toHaveBeenCalledTimes(1);

    // Reconnect after a long offline window: presigns rotated server-side —
    // the fresh URLs must be applied (identity unchanged, bytes differ).
    queueFetch(makeConfig('ccc'));
    triggerReconnect(2);
    await vi.waitFor(() => {
      expect(setContentSpy).toHaveBeenCalledTimes(2);
    });
    expect(payloadUrl(setContentSpy.mock.calls[1]![0])).toContain(
      'X-Amz-Signature=ccc',
    );

    engine.stop();
  });
});

/**
 * Livestream sibling of the classification tests above (4.3 follow-up).
 * `activeLivestreamUrl` is walked by the payload signer like any bucket URL,
 * so a presign-mode forced refresh delivers a rotated livestream URL. The
 * ENGINE contract is identical to the playlist case: byte-identical skips,
 * rotation re-applies EXACTLY once (ContentRenderer then patches in place
 * via the livestream handle's update() — pinned in its own spec).
 */
describe('PlayerEngine forced refresh — livestream payloads (4.3 follow-up)', () => {
  let mount: HTMLElement;

  function livestreamPayloadUrl(payload: ScreenContentPayload): string | null {
    return payload.kind === 'livestream' ? (payload.url ?? null) : null;
  }

  beforeEach(() => {
    mockSocketHandlers.reconnect.length = 0;
    fetchConfigMock.mockReset();
    setContentSpy.mockClear();
    renderPlaceholderSpy.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    vi.useFakeTimers();
  });

  afterEach(() => {
    mount.remove();
    vi.useRealTimers();
  });

  it('a forced 6h refresh with a byte-identical livestream payload never re-renders', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeLivestreamConfig('aaa'),
      mount,
    });
    await engine.start();
    expect(setContentSpy).toHaveBeenCalledTimes(1);
    expect(setContentSpy.mock.calls[0]![0].kind).toBe('livestream');

    // Token mode: the refetched payload is byte-identical (URLs stable).
    queueFetch(makeLivestreamConfig('aaa'));
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    expect(setContentSpy).toHaveBeenCalledTimes(1);

    engine.stop();
  });

  it('a rotated livestream presign re-applies EXACTLY once carrying the fresh URL; the same bytes again skip', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeLivestreamConfig('aaa'),
      mount,
    });
    await engine.start();
    expect(setContentSpy).toHaveBeenCalledTimes(1);

    // Presign mode: same stream, rotated signature — identity-equal but
    // byte-different. The fresh URL MUST reach the renderer exactly once.
    queueFetch(makeLivestreamConfig('bbb'));
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(setContentSpy).toHaveBeenCalledTimes(2);
    expect(livestreamPayloadUrl(setContentSpy.mock.calls[1]![0])).toContain(
      'X-Amz-Signature=bbb',
    );

    // The rotated payload is now the tracked raw key: re-forcing the SAME
    // bytes is again a full skip (no churn between rotations).
    queueFetch(makeLivestreamConfig('bbb'));
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(fetchConfigMock).toHaveBeenCalledTimes(2);
    expect(setContentSpy).toHaveBeenCalledTimes(2);

    engine.stop();
  });

  it('reconnect: byte-identical livestream config skips, rotated presign patches through once', async () => {
    const engine = new PlayerEngine({
      token: 'tkn',
      config: makeLivestreamConfig('aaa'),
      mount,
    });
    await engine.start();
    expect(setContentSpy).toHaveBeenCalledTimes(1);

    queueFetch(makeLivestreamConfig('aaa'));
    triggerReconnect();
    await vi.waitFor(() => {
      expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    });
    expect(setContentSpy).toHaveBeenCalledTimes(1);

    queueFetch(makeLivestreamConfig('ccc'));
    triggerReconnect(2);
    await vi.waitFor(() => {
      expect(setContentSpy).toHaveBeenCalledTimes(2);
    });
    expect(livestreamPayloadUrl(setContentSpy.mock.calls[1]![0])).toContain(
      'X-Amz-Signature=ccc',
    );

    engine.stop();
  });
});
