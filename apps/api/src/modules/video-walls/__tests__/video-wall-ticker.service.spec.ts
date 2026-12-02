import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Repository } from 'typeorm';
import type { ResolvedPlaylist, ResolvedPlaylistItem, VideoWallTick } from '@vewport/shared-types';
import { PlaylistChangedSignalService } from '../../../common/signals/playlist-changed-signal.service';
import { VideoWallWakeSignalService } from '../../../common/signals/video-wall-wake-signal.service';
import type { EnvConfig } from '../../../config/app.config';
import type { PlaylistsService } from '../../playlists/playlists.service';
import type { ScreensGateway } from '../../screens/gateways/screens.gateway';
import type { VideoWall } from '../entities/video-wall.entity';
import { computeRegionPosition, VideoWallTickerService } from '../video-wall-ticker.service';

/** Chainable stub for the ticker's `createQueryBuilder('w')…getMany()` path. */
interface WallQueryBuilderStub {
  innerJoin: (...args: unknown[]) => WallQueryBuilderStub;
  distinct: (...args: unknown[]) => WallQueryBuilderStub;
  getMany: () => Promise<VideoWall[]>;
}

/**
 * Build a `VideoWallTickerService` with stub deps. `flag` toggles
 * VIDEOWALL_CLOCK_SYNC; `intervalMs` sets the tick cadence; `walls` seeds
 * what the active-wall query returns (mutable via `setWalls`). The stubs
 * count every `redis.set` (the leader lock) and every repo query, and the
 * gateway stub captures every emit — so specs can assert exactly how much
 * external work each tick performed.
 */
interface TickerHarness {
  ticker: VideoWallTickerService;
  emits: Array<{ id: string; tick: unknown }>;
  wake: VideoWallWakeSignalService;
  playlistChanged: PlaylistChangedSignalService;
  counters: { redisSet: number; wallQueries: number };
  redisSetArgs: unknown[][];
  /** Every playlistId passed to resolveForPlayer, in call order. */
  resolveCalls: string[];
  resolveScopes: string[];
  setWalls: (next: VideoWall[]) => void;
  setResolver: (
    next: (playlistId: string, orgId: string) => Promise<ResolvedPlaylist | null>,
  ) => void;
}

function buildTicker(opts: {
  flag: boolean;
  intervalMs?: number;
  walls?: VideoWall[];
}): TickerHarness {
  const emits: TickerHarness['emits'] = [];
  const counters = { redisSet: 0, wallQueries: 0 };
  const redisSetArgs: unknown[][] = [];
  let walls: VideoWall[] = opts.walls ?? [];

  const gateway = {
    emitVideoWallTick(id: string, tick: unknown): void {
      emits.push({ id, tick });
    },
  } as unknown as ScreensGateway;

  const config = {
    get(key: string): unknown {
      if (key === 'VIDEOWALL_CLOCK_SYNC') return opts.flag;
      if (key === 'VIDEOWALL_TICK_INTERVAL_MS') return opts.intervalMs ?? 1000;
      return undefined;
    },
  } as unknown as ConfigService<EnvConfig, true>;

  const redis = {
    async set(...args: unknown[]): Promise<'OK'> {
      counters.redisSet += 1;
      redisSetArgs.push(args);
      return 'OK';
    },
  } as unknown as Redis;

  const queryBuilder: WallQueryBuilderStub = {
    innerJoin: () => queryBuilder,
    distinct: () => queryBuilder,
    getMany: async () => walls,
  };
  const videoWallRepo = {
    createQueryBuilder: (): WallQueryBuilderStub => {
      counters.wallQueries += 1;
      return queryBuilder;
    },
  } as unknown as Repository<VideoWall>;

  let resolveImpl: (
    playlistId: string,
    orgId: string,
  ) => Promise<ResolvedPlaylist | null> = async () => playlist([item(10), item(10)]);
  const resolveCalls: string[] = [];
  const resolveScopes: string[] = [];
  const playlists = {
    async resolveForPlayer(orgId: string, playlistId: string): Promise<ResolvedPlaylist | null> {
      resolveCalls.push(playlistId);
      resolveScopes.push(orgId);
      return resolveImpl(playlistId, orgId);
    },
  } as unknown as PlaylistsService;

  const wake = new VideoWallWakeSignalService();
  const playlistChanged = new PlaylistChangedSignalService();

  const ticker = new VideoWallTickerService(
    videoWallRepo,
    playlists,
    gateway,
    config,
    redis,
    wake,
    playlistChanged,
  );

  return {
    ticker,
    emits,
    wake,
    playlistChanged,
    counters,
    redisSetArgs,
    resolveCalls,
    resolveScopes,
    setWalls: (next: VideoWall[]) => {
      walls = next;
    },
    setResolver: (next) => {
      resolveImpl = next;
    },
  };
}

/** Minimal active wall: one zone bound to a playlist, anchored 5s ago. */
function wallFixture(id: string): VideoWall {
  return {
    id,
    organizationId: 'org-1',
    createdAt: new Date(Date.now() - 5_000),
    zones: [{ id: 'zone-1', playlistId: 'pl' }],
  } as unknown as VideoWall;
}

/** Active wall with explicit zone → playlist bindings, anchored 5s ago. */
function wallWithZones(
  id: string,
  zones: Array<{ id: string; playlistId: string | null }>,
): VideoWall {
  return {
    id,
    createdAt: new Date(Date.now() - 5_000),
    zones,
  } as unknown as VideoWall;
}

function item(durationSeconds: number | null): ResolvedPlaylistItem {
  return {
    id: 'item-' + String(durationSeconds),
    compositionId: 'comp',
    composition: {} as ResolvedPlaylistItem['composition'],
    durationSeconds,
    transition: { type: 'fade' as ResolvedPlaylistItem['transition']['type'], durationMs: 0 },
    advance: null,
  };
}

function playlist(items: ResolvedPlaylistItem[]): ResolvedPlaylist {
  return {
    id: 'pl',
    name: 'pl',
    defaults: {} as ResolvedPlaylist['defaults'],
    items,
  };
}

describe('VideoWallTickerService — arming', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('never arms the interval when VIDEOWALL_CLOCK_SYNC is off', () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const { ticker } = buildTicker({ flag: false });
    ticker.onModuleInit();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    ticker.onApplicationShutdown();
  });

  it('arms the interval at the configured cadence when the flag is on', () => {
    const setIntervalSpy = jest
      .spyOn(global, 'setInterval')
      .mockReturnValue(0 as unknown as NodeJS.Timeout);
    const { ticker } = buildTicker({ flag: true, intervalMs: 2500 });
    ticker.onModuleInit();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy.mock.calls[0]?.[1]).toBe(2500);
    ticker.onApplicationShutdown();
  });
});

describe('VideoWallTickerService — dormant mode', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('after the first empty probe, ticks skip BOTH redis.set and the wall query', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log');
    const h = buildTicker({ flag: true });
    h.ticker.onModuleInit();

    // First tick runs the real probe (lock + query), sees zero walls…
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.counters.redisSet).toBe(1);
    expect(h.counters.wallQueries).toBe(1);

    // …and every subsequent tick inside the reconciliation window is free.
    await jest.advanceTimersByTimeAsync(30_000);
    expect(h.counters.redisSet).toBe(1);
    expect(h.counters.wallQueries).toBe(1);
    expect(h.emits).toHaveLength(0);

    // Exactly ONE dormancy transition log — never per tick.
    const dormantLogs = logSpy.mock.calls.filter((call) => String(call[0]).includes('dormant'));
    expect(dormantLogs).toHaveLength(1);

    h.ticker.onApplicationShutdown();
  });

  it('runs a real reconciliation probe every ~60s while dormant', async () => {
    const h = buildTicker({ flag: true });
    h.ticker.onModuleInit();

    await jest.advanceTimersByTimeAsync(1000); // probe #1 → dormant
    expect(h.counters.wallQueries).toBe(1);

    await jest.advanceTimersByTimeAsync(59_000); // 59s since probe: still skipping
    expect(h.counters.wallQueries).toBe(1);
    expect(h.counters.redisSet).toBe(1);

    await jest.advanceTimersByTimeAsync(1000); // 60s since probe: reconcile
    expect(h.counters.wallQueries).toBe(2);
    expect(h.counters.redisSet).toBe(2);

    h.ticker.onApplicationShutdown();
  });

  it('a tile-online wake signal makes the very next tick probe and resume ticking', async () => {
    const h = buildTicker({ flag: true });
    h.ticker.onModuleInit();

    await jest.advanceTimersByTimeAsync(1000); // → dormant
    expect(h.counters.wallQueries).toBe(1);

    h.setWalls([wallFixture('wall-1')]);
    h.wake.notifyTileOnline();

    // Next tick (well inside the 60s window) probes immediately and emits.
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.counters.wallQueries).toBe(2);
    expect(h.counters.redisSet).toBe(2);
    expect(h.emits).toHaveLength(1);
    expect(h.emits[0]?.id).toBe('wall-1');

    // And stays at 1s cadence afterwards.
    await jest.advanceTimersByTimeAsync(2000);
    expect(h.counters.wallQueries).toBe(4);
    expect(h.emits).toHaveLength(3);

    h.ticker.onApplicationShutdown();
  });

  it('with an active wall every tick does lock + query + emit, unchanged', async () => {
    const h = buildTicker({ flag: true, walls: [wallFixture('wall-1')] });
    h.ticker.onModuleInit();

    await jest.advanceTimersByTimeAsync(3000);
    expect(h.counters.redisSet).toBe(3);
    expect(h.counters.wallQueries).toBe(3);
    expect(h.emits).toHaveLength(3);
    expect(h.emits[0]?.id).toBe('wall-1');

    // Lock call byte-for-byte: key, replicaId, PX, 900 (=0.9×1000ms), NX.
    const lockArgs = h.redisSetArgs[0];
    expect(lockArgs?.[0]).toBe('videowall:tick:lock');
    expect(typeof lockArgs?.[1]).toBe('string');
    expect(lockArgs?.[2]).toBe('PX');
    expect(lockArgs?.[3]).toBe(900);
    expect(lockArgs?.[4]).toBe('NX');

    h.ticker.onApplicationShutdown();
  });

  it('enters dormancy when the last wall loses its online tiles', async () => {
    const h = buildTicker({ flag: true, walls: [wallFixture('wall-1')] });
    h.ticker.onModuleInit();

    await jest.advanceTimersByTimeAsync(2000); // two active ticks
    expect(h.emits).toHaveLength(2);
    expect(h.counters.wallQueries).toBe(2);

    h.setWalls([]);
    await jest.advanceTimersByTimeAsync(1000); // observes zero → dormant
    expect(h.counters.wallQueries).toBe(3);

    await jest.advanceTimersByTimeAsync(10_000); // dormant: no further work
    expect(h.counters.wallQueries).toBe(3);
    expect(h.counters.redisSet).toBe(3);
    expect(h.emits).toHaveLength(2);

    h.ticker.onApplicationShutdown();
  });
});

describe('VideoWallTickerService — zone-playlist cache', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('never serves another workspace a cached playlist with the same referenced ID', async () => {
    const ownWall = wallFixture('own-wall');
    const foreignWall = { ...wallFixture('foreign-wall'), organizationId: 'org-2' };
    const h = buildTicker({ flag: true, walls: [ownWall, foreignWall] });
    h.setResolver(async (_id, orgId) => (orgId === 'org-1' ? playlist([item(10)]) : null));
    h.ticker.onModuleInit();
    await jest.advanceTimersByTimeAsync(2000);
    // Own playlist hits its cache; foreign dangling reference is retried and
    // remains empty instead of borrowing the own-wall entry inside the TTL.
    expect(h.resolveScopes).toEqual(['org-1', 'org-2', 'org-2']);
    expect((h.emits.find((e) => e.id === 'own-wall')?.tick as VideoWallTick).regions).toHaveLength(
      1,
    );
    for (const event of h.emits.filter((e) => e.id === 'foreign-wall')) {
      expect((event.tick as VideoWallTick).regions).toEqual([]);
    }
    h.ticker.onApplicationShutdown();
  });

  it('two consecutive ticks over the same active wall resolve the playlist ONCE', async () => {
    const h = buildTicker({ flag: true, walls: [wallFixture('wall-1')] });
    h.ticker.onModuleInit();

    await jest.advanceTimersByTimeAsync(2000);
    expect(h.emits).toHaveLength(2); // both ticks still emitted…
    expect(h.resolveCalls).toEqual(['pl']); // …from a single resolve

    h.ticker.onApplicationShutdown();
  });

  it('re-resolves once the 5s TTL lapses', async () => {
    const h = buildTicker({ flag: true, walls: [wallFixture('wall-1')] });
    h.ticker.onModuleInit();

    // Fetched at t=1s; ticks at 2..5s are all younger than the 5s TTL.
    await jest.advanceTimersByTimeAsync(5000);
    expect(h.resolveCalls).toHaveLength(1);

    // t=6s: the entry is exactly 5s old → expired → one re-resolve.
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.resolveCalls).toHaveLength(2);
    expect(h.emits).toHaveLength(6);

    h.ticker.onApplicationShutdown();
  });

  it('a playlist-changed signal invalidates the entry well inside the TTL', async () => {
    const h = buildTicker({ flag: true, walls: [wallFixture('wall-1')] });
    h.ticker.onModuleInit();

    await jest.advanceTimersByTimeAsync(2000);
    expect(h.resolveCalls).toHaveLength(1);

    // Edit lands on this replica → next tick re-resolves immediately.
    h.playlistChanged.notifyPlaylistChanged('pl');
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.resolveCalls).toHaveLength(2);

    // A signal for an UNRELATED playlist must not touch the entry.
    h.playlistChanged.notifyPlaylistChanged('some-other-playlist');
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.resolveCalls).toHaveLength(2);

    h.ticker.onApplicationShutdown();
  });

  it('a failing resolve affects only that zone this tick and is never cached', async () => {
    const wall = wallWithZones('wall-1', [
      { id: 'zone-ok', playlistId: 'pl-ok' },
      { id: 'zone-bad', playlistId: 'pl-bad' },
    ]);
    const h = buildTicker({ flag: true, walls: [wall] });
    h.setResolver(async (playlistId) => {
      if (playlistId === 'pl-bad') throw new Error('resolver exploded');
      return playlist([item(10), item(10)]);
    });
    h.ticker.onModuleInit();

    // Tick 1: the wall still emits, with ONLY the healthy zone's region.
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.emits).toHaveLength(1);
    const tick1 = h.emits[0]?.tick as VideoWallTick;
    expect(tick1.regions.map((r) => r.zoneId)).toEqual(['zone-ok']);

    // Tick 2: the failure was NOT cached (pl-bad retried), while the
    // healthy zone serves from cache (pl-ok still resolved exactly once).
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.resolveCalls.filter((id) => id === 'pl-bad')).toHaveLength(2);
    expect(h.resolveCalls.filter((id) => id === 'pl-ok')).toHaveLength(1);
    expect(h.emits).toHaveLength(2);

    h.ticker.onApplicationShutdown();
  });

  it('the cache does not survive a dormancy transition', async () => {
    const h = buildTicker({ flag: true, walls: [wallFixture('wall-1')] });
    h.ticker.onModuleInit();

    await jest.advanceTimersByTimeAsync(1000); // resolve + cache
    expect(h.resolveCalls).toHaveLength(1);

    h.setWalls([]);
    await jest.advanceTimersByTimeAsync(1000); // observes zero walls → dormant

    h.setWalls([wallFixture('wall-1')]);
    h.wake.notifyTileOnline();
    // Resume tick is only 2s after the fetch — well inside the TTL — so a
    // surviving entry would be served stale. A fresh resolve proves the
    // dormancy transition cleared it.
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.resolveCalls).toHaveLength(2);
    expect(h.emits).toHaveLength(2);

    h.ticker.onApplicationShutdown();
  });

  it('sweeps entries for playlists no active wall references (bounded cache)', async () => {
    const h = buildTicker({
      flag: true,
      walls: [wallWithZones('wall-1', [{ id: 'zone-1', playlistId: 'pl-a' }])],
    });
    h.setResolver(async () => playlist([item(10), item(10)]));
    h.ticker.onModuleInit();

    await jest.advanceTimersByTimeAsync(1000);
    expect(h.resolveCalls).toEqual(['pl-a']);

    // Rebind the zone: the pl-a entry is now unreferenced → swept.
    h.setWalls([wallWithZones('wall-1', [{ id: 'zone-1', playlistId: 'pl-b' }])]);
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.resolveCalls).toEqual(['pl-a', 'pl-b']);

    // Rebinding BACK inside the TTL must re-resolve — proving pl-a was
    // dropped by the sweep rather than served from a stale entry.
    h.setWalls([wallWithZones('wall-1', [{ id: 'zone-1', playlistId: 'pl-a' }])]);
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.resolveCalls).toEqual(['pl-a', 'pl-b', 'pl-a']);

    h.ticker.onApplicationShutdown();
  });

  it('cached ticks emit payloads byte-identical to the uncached math', async () => {
    const wall = wallFixture('wall-1');
    const h = buildTicker({ flag: true, walls: [wall] });
    h.setResolver(async () => playlist([item(7), item(13), item(5)]));
    const t0 = Date.now();
    h.ticker.onModuleInit();

    // Third tick is served from cache (single resolve at t0+1000).
    await jest.advanceTimersByTimeAsync(3000);
    expect(h.resolveCalls).toHaveLength(1);
    expect(h.emits).toHaveLength(3);

    // Reference payload: what the uncached path would emit at the same
    // instant, computed from a FRESH resolution of the same playlist.
    const epoch = wall.createdAt.getTime();
    const serverNow = t0 + 3000;
    const expected: VideoWallTick = {
      videoWallId: 'wall-1',
      serverTimeMs: serverNow,
      regions: [
        {
          zoneId: 'zone-1',
          playlistId: 'pl',
          ...computeRegionPosition(playlist([item(7), item(13), item(5)]), epoch, serverNow),
        },
      ],
    };
    expect(JSON.stringify(h.emits[2]?.tick)).toBe(JSON.stringify(expected));

    h.ticker.onApplicationShutdown();
  });
});

describe('computeRegionPosition — deterministic index', () => {
  const EPOCH = 1_000_000_000_000;

  it('picks item 0 at the epoch and walks the loop by elapsed time', () => {
    // Three 10s items: loop = 30s.
    const pl = playlist([item(10), item(10), item(10)]);

    // 0ms in → item 0, started at epoch.
    expect(computeRegionPosition(pl, EPOCH, EPOCH)).toEqual({
      currentItemIndex: 0,
      itemStartedAtMs: EPOCH,
    });

    // 12s in → item 1 (started at epoch+10s).
    expect(computeRegionPosition(pl, EPOCH, EPOCH + 12_000)).toEqual({
      currentItemIndex: 1,
      itemStartedAtMs: EPOCH + 10_000,
    });

    // 25s in → item 2 (started at epoch+20s).
    expect(computeRegionPosition(pl, EPOCH, EPOCH + 25_000)).toEqual({
      currentItemIndex: 2,
      itemStartedAtMs: EPOCH + 20_000,
    });
  });

  it('wraps modulo the loop length', () => {
    const pl = playlist([item(10), item(10), item(10)]);
    // 67s = 2 full loops (60s) + 7s → item 0 of loop 3.
    expect(computeRegionPosition(pl, EPOCH, EPOCH + 67_000)).toEqual({
      currentItemIndex: 0,
      itemStartedAtMs: EPOCH + 67_000 - 7_000,
    });
    // 67s + 15s = 82s → 22s into loop → item 2.
    expect(computeRegionPosition(pl, EPOCH, EPOCH + 82_000)).toEqual({
      currentItemIndex: 2,
      itemStartedAtMs: EPOCH + 82_000 - (22_000 - 20_000),
    });
  });

  it('holds on the first item when it is unbounded (livestream/hold)', () => {
    const pl = playlist([item(null), item(10)]);
    expect(computeRegionPosition(pl, EPOCH, EPOCH + 999_999)).toEqual({
      currentItemIndex: 0,
      itemStartedAtMs: EPOCH,
    });
  });

  it('stops the loop at a mid-playlist unbounded item — only the bounded prefix loops', () => {
    // item0=10s, item1=10s, item2=unbounded. Loop = 20s; item2 never plays.
    const pl = playlist([item(10), item(10), item(null)]);
    // 25s in → 5s into loop → item 0.
    expect(computeRegionPosition(pl, EPOCH, EPOCH + 25_000)).toEqual({
      currentItemIndex: 0,
      itemStartedAtMs: EPOCH + 25_000 - 5_000,
    });
    // 18s in → item 1.
    expect(computeRegionPosition(pl, EPOCH, EPOCH + 18_000)).toEqual({
      currentItemIndex: 1,
      itemStartedAtMs: EPOCH + 18_000 - (18_000 - 10_000),
    });
  });

  it('clamps a future or equal anchor to item 0 at the epoch', () => {
    const pl = playlist([item(10), item(10)]);
    expect(computeRegionPosition(pl, EPOCH, EPOCH - 5_000)).toEqual({
      currentItemIndex: 0,
      itemStartedAtMs: EPOCH,
    });
  });
});
