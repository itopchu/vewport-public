import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import type { Repository } from 'typeorm';
import {
  ScreenOrientation,
  ScreenStatus,
} from '@vewport/shared-types';
import type { Request, Response } from 'express';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { PlayerApiController } from '../player-api.controller';
import { PlayerConfigBuilder } from '../player-config.builder';
import { MediaTokenService } from '../../media/services/media-token.service';
import {
  CONFIG_ETAG_TTL_SECONDS,
  PlayerConfigEtagCacheService,
  bumpOrgConfigEpoch,
  orgConfigEpochKey,
  screenConfigEtagKey,
} from '../../screens/services/player-config-etag-cache.service';
import type { PairingService } from '../../pairing/pairing.service';
import type { PlaylistsService } from '../../playlists/playlists.service';
import type { ScreensService } from '../../screens/screens.service';
import type { PlayerPayloadSigner } from '../../media/services/player-payload-signer.service';
import type { EnvConfig } from '../../../config/app.config';
import type { Design } from '../../designs/entities/design.entity';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Screen } from '../../screens/entities/screen.entity';

/**
 * Performance Plan 3.6 — per-screen config-ETag fast path.
 *
 * The contract under test: a conditional `GET /config` in token mode is
 * answered 304 straight from the Redis-cached {etag, epoch} entry with ZERO
 * graph resolution and ZERO signing (spy-proven); every miss shape — absent
 * If-None-Match, etag mismatch, per-screen DEL, org-epoch bump, Redis error —
 * falls open to today's full resolve, which stores the fresh entry back with
 * the 15-minute TTL. Uses the REAL PlayerConfigEtagCacheService over an
 * in-memory fake Redis so the stored wire shape and TTL are genuinely
 * exercised, and the REAL PlayerConfigBuilder so the ETag is genuinely
 * content-derived.
 */

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const SCREEN_ID = '00000000-0000-4000-8000-00000000aaaa';

/** Minimal in-memory Redis covering exactly the commands the cache uses. */
class FakeRedis extends EventEmitter {
  readonly store: Map<string, string>;
  readonly ttls: Map<string, number>;
  private readonly failure: { down: boolean };
  status: string;
  readonly children: FakeRedis[] = [];

  constructor(parent?: FakeRedis, lazy = false) {
    super();
    this.store = parent?.store ?? new Map<string, string>();
    this.ttls = parent?.ttls ?? new Map<string, number>();
    this.failure = parent?.failure ?? { down: false };
    this.status = lazy ? 'wait' : 'ready';
  }

  get fail(): boolean { return this.failure.down; }
  set fail(value: boolean) { this.failure.down = value; }

  duplicate(options: { lazyConnect?: boolean }): FakeRedis {
    const child = new FakeRedis(this, options.lazyConnect);
    this.children.push(child);
    return child;
  }

  async connect(): Promise<void> { this.status = 'ready'; this.emit('ready'); }
  disconnect(): void { this.status = 'end'; this.emit('end'); }

  private assertUp(): void {
    if (this.fail) throw new Error('redis down (spec)');
  }

  async mget(...keys: string[]): Promise<(string | null)[]> {
    this.assertUp();
    return keys.map((k) => this.store.get(k) ?? null);
  }

  async set(
    key: string,
    value: string,
    _mode: 'EX',
    ttlSeconds: number,
  ): Promise<'OK'> {
    this.assertUp();
    this.store.set(key, value);
    this.ttls.set(key, ttlSeconds);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    this.assertUp();
    return this.store.delete(key) ? 1 : 0;
  }

  async incr(key: string): Promise<number> {
    this.assertUp();
    const next = Number.parseInt(this.store.get(key) ?? '0', 10) + 1;
    this.store.set(key, String(next));
    return next;
  }
}

/** A token-mode MediaTokenService (the ONLY mode where a 304 is allowed). */
function tokenModeService(): MediaTokenService {
  const values: Record<string, string | undefined> = {
    MEDIA_DELIVERY: 'token',
    MEDIA_URL_SECRET: 'testsecret',
    STORAGE_CDN_URL: 'https://cdn.vewport.com',
  };
  const config = {
    get: (key: string): string | undefined => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
  return new MediaTokenService(config);
}

/** A mock express Response that records setHeader + status calls. */
function makeRes(): {
  res: Response;
  state: { headers: Record<string, string>; statusCode: number | null };
} {
  const state = {
    headers: {} as Record<string, string>,
    statusCode: null as number | null,
  };
  const res = {
    setHeader(name: string, value: string): void {
      state.headers[name] = value;
    },
    status(code: number): Response {
      state.statusCode = code;
      return res;
    },
  } as unknown as Response;
  return { res, state };
}

/** A mock express Request carrying an optional If-None-Match header. */
function makeReq(ifNoneMatch?: string): Request {
  return {
    headers: ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {},
  } as unknown as Request;
}

function makeScreen(): Screen {
  return {
    id: SCREEN_ID,
    organizationId: ORG_ID,
    name: 'Lobby',
    slug: 'lobby-1',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    enabled: true,
    lastSeenAt: new Date(),
    lastIp: null,
    userAgent: null,
    tokenHash: 'a'.repeat(64),
    tokenIssuedAt: new Date(),
    currentGroupId: null,
    currentPlaylistId: null,
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Screen;
}

function makeOrg(): Organization {
  return {
    id: ORG_ID,
    name: 'Acme',
    branding: null,
  } as unknown as Organization;
}

function makeRig(opts?: { tokenService?: MediaTokenService }): {
  controller: PlayerApiController;
  redis: FakeRedis;
  cache: PlayerConfigEtagCacheService;
  resolveSpy: jest.Mock;
  orgLookupSpy: jest.Mock;
  signerCap: { calls: number };
} {
  const redis = new FakeRedis();
  const cache = new PlayerConfigEtagCacheService(redis as unknown as Redis);

  const signerCap = { calls: 0 };

  const screenRepo: Partial<Repository<Screen>> = {
    findOne: (async () => makeScreen()) as Repository<Screen>['findOne'],
    save: (async (s: Screen) => s) as unknown as Repository<Screen>['save'],
  };
  const orgLookupSpy = jest.fn(async () => makeOrg());
  const orgRepo: Partial<Repository<Organization>> = {
    findOne: orgLookupSpy as unknown as Repository<Organization>['findOne'],
  };
  const designRepo: Partial<Repository<Design>> = {
    findOne: (async () => null) as Repository<Design>['findOne'],
  };

  // The graph-resolution spy: the fast path must NEVER reach this.
  const resolveSpy = jest.fn(async () => ({
    payload: null,
    scheduleId: null,
    nextBoundaryAt: null,
  }));
  const screensService = {
    resolveActiveContentForScreen: resolveSpy,
  } as unknown as ScreensService;

  const playlistsService: Partial<PlaylistsService> = {
    async resolveForPlayer() {
      return null;
    },
  };
  const pairingService: Partial<PairingService> = {};

  const payloadSigner: Partial<PlayerPayloadSigner> = {
    async signPayload<T>(value: T): Promise<T> {
      signerCap.calls++;
      return value;
    },
  };

  const configBuilder = new PlayerConfigBuilder(
    screenRepo as Repository<Screen>,
    designRepo as Repository<Design>,
    playlistsService as PlaylistsService,
    { get: () => false } as never, // config (VIDEOWALL_CLOCK_SYNC etc.)
    { listOrgFonts: jest.fn(async () => []) } as never, // fonts (ADR 179)
    { listForPlayer: jest.fn(async () => []) } as never, // widgetPlugins (ADR 183)
  );

  const controller = new PlayerApiController(
    pairingService as PairingService,
    screenRepo as Repository<Screen>,
    orgRepo as Repository<Organization>,
    screensService,
    configBuilder,
    payloadSigner as PlayerPayloadSigner,
    opts?.tokenService ?? MediaTokenService.disabled(),
    // burst alert / enrollment / quota / tile / presence / redis — never
    // reached on the getConfig path under test.
    { notifyBurst: jest.fn(async () => undefined) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    // Perf 3.6 — the REAL cache service over the fake Redis.
    cache,
  );

  return { controller, redis, cache, resolveSpy, orgLookupSpy, signerCap };
}

/** Warm the cache with one full fetch and return the served ETag. */
async function warm(rig: ReturnType<typeof makeRig>): Promise<string> {
  const { res, state } = makeRes();
  await rig.controller.getConfig(makeScreen(), makeReq(), res);
  const etag = state.headers['ETag'];
  expect(etag).toMatch(/^W\/"cfg-/);
  // The fire-and-forget store resolves within a microtask.
  await Promise.resolve();
  return etag;
}

describe('PlayerApiController.getConfig — Perf 3.6 config-ETag fast path', () => {
  it('answers a matching conditional request 304 from Redis with ZERO resolution, signing, or org lookup', async () => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);
    expect(rig.resolveSpy).toHaveBeenCalledTimes(1);
    expect(rig.signerCap.calls).toBe(1);
    expect(rig.orgLookupSpy).toHaveBeenCalledTimes(1);

    const { res, state } = makeRes();
    const result = await rig.controller.getConfig(makeScreen(), makeReq(etag), res);

    expect(state.statusCode).toBe(304);
    expect(result).toBeUndefined();
    expect(state.headers['ETag']).toBe(etag);
    expect(state.headers['Cache-Control']).toBe('private, no-cache');
    // The crux: the short-circuit touched neither the resolver, nor the
    // signer, nor even the org row.
    expect(rig.resolveSpy).toHaveBeenCalledTimes(1);
    expect(rig.signerCap.calls).toBe(1);
    expect(rig.orgLookupSpy).toHaveBeenCalledTimes(1);
  });

  it('stores the entry with the 15-minute TTL', async () => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);

    expect(CONFIG_ETAG_TTL_SECONDS).toBe(900);
    expect(rig.redis.ttls.get(screenConfigEtagKey(SCREEN_ID))).toBe(900);
    const raw = rig.redis.store.get(screenConfigEtagKey(SCREEN_ID));
    expect(raw).toBeDefined();
    expect(JSON.parse(raw as string)).toEqual({ etag, epoch: 0, version: 1, storedAtMs: expect.any(Number) });
  });

  it('absent If-None-Match → full path (cache warm or not)', async () => {
    const rig = makeRig({ tokenService: tokenModeService() });
    await warm(rig);

    const { res, state } = makeRes();
    const result = await rig.controller.getConfig(makeScreen(), makeReq(), res);

    expect(rig.resolveSpy).toHaveBeenCalledTimes(2);
    expect(state.statusCode).toBeNull();
    expect(result).toBeDefined();
  });

  it('etag mismatch → full path, and the fresh etag is stored back', async () => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);

    const { res } = makeRes();
    await rig.controller.getConfig(
      makeScreen(),
      makeReq('W/"cfg-0000000000000000000000000000000000000000"'),
      res,
    );
    await Promise.resolve();

    expect(rig.resolveSpy).toHaveBeenCalledTimes(2);
    const raw = rig.redis.store.get(screenConfigEtagKey(SCREEN_ID));
    expect(JSON.parse(raw as string)).toEqual({ etag, epoch: 0, version: 1, storedAtMs: expect.any(Number) });
  });

  it('per-screen DEL invalidation → the next conditional request resolves fully', async () => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);

    await rig.cache.invalidateScreen(SCREEN_ID);

    const { res, state } = makeRes();
    await rig.controller.getConfig(makeScreen(), makeReq(etag), res);

    // Resolution genuinely ran again; the (unchanged) content then satisfies
    // today's in-band conditional check, so the FULL path answers 304 —
    // exactly the pre-3.6 behavior the fast path must mirror.
    expect(rig.resolveSpy).toHaveBeenCalledTimes(2);
    expect(state.statusCode).toBe(304);
  });

  it('org-epoch bump invalidation → the next conditional request resolves fully', async () => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);

    await bumpOrgConfigEpoch(
      rig.redis as unknown as Redis,
      ORG_ID,
      new Logger('spec'),
    );
    expect(rig.redis.store.get(orgConfigEpochKey(ORG_ID))).toBe('1');

    const { res } = makeRes();
    await rig.controller.getConfig(makeScreen(), makeReq(etag), res);
    await Promise.resolve();

    expect(rig.resolveSpy).toHaveBeenCalledTimes(2);
    // The re-store carries the NEW epoch, so subsequent conditionals can
    // fast-path again under epoch 1.
    const raw = rig.redis.store.get(screenConfigEtagKey(SCREEN_ID));
    expect(JSON.parse(raw as string)).toEqual({ etag, epoch: 1, version: 1, storedAtMs: expect.any(Number) });
  });

  it('Redis error → fail-open full resolve (no throw, no store)', async () => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);
    rig.redis.fail = true;

    const { res } = makeRes();
    await expect(
      rig.controller.getConfig(makeScreen(), makeReq(etag), res),
    ).resolves.toBeUndefined(); // in-band 304 (content unchanged) — but resolved
    expect(rig.resolveSpy).toHaveBeenCalledTimes(2);
  });

  it('presign mode: the cache is never consulted nor written', async () => {
    const rig = makeRig(); // MediaTokenService.disabled() → presign path
    const { res, state } = makeRes();
    const result = await rig.controller.getConfig(makeScreen(), makeReq(), res);
    await Promise.resolve();

    expect(result).toBeDefined();
    expect(state.statusCode).toBeNull();
    expect(rig.redis.store.size).toBe(0);
    expect(rig.resolveSpy).toHaveBeenCalledTimes(1);
  });
});

describe('Config ETag outage, framing and epoch authority', () => {
  beforeEach(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each(['1junk', '-1', '1.5', '', '01', '9007199254740992'])('resolves fully and skips the store for malformed epoch %p', async (value) => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);
    const previous = rig.redis.store.get(screenConfigEtagKey(SCREEN_ID));
    rig.redis.store.set(orgConfigEpochKey(ORG_ID), value);
    await rig.controller.getConfig(makeScreen(), makeReq(etag), makeRes().res);
    expect(rig.resolveSpy).toHaveBeenCalledTimes(2);
    // The full path resolves and loads the org before its ordinary in-band
    // 304 check; unchanged content does not need a second signing pass.
    expect(rig.orgLookupSpy).toHaveBeenCalledTimes(2);
    expect(rig.signerCap.calls).toBe(1);
    expect(rig.redis.store.get(screenConfigEtagKey(SCREEN_ID))).toBe(previous);
  });

  it.each(['legacy', 'expired', 'future', 'fractional-entry-epoch'])('rejects a %s entry and warms it through a full resolve', async (kind) => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);
    const raw = rig.redis.store.get(screenConfigEtagKey(SCREEN_ID));
    if (!raw) throw new Error('Expected warm cache');
    const entry = JSON.parse(raw) as Record<string, unknown>;
    if (kind === 'legacy') { delete entry['version']; delete entry['storedAtMs']; }
    if (kind === 'expired') entry['storedAtMs'] = Date.now() - 900_000;
    if (kind === 'future') entry['storedAtMs'] = Date.now() + 60_000;
    if (kind === 'fractional-entry-epoch') entry['epoch'] = 0.5;
    rig.redis.store.set(screenConfigEtagKey(SCREEN_ID), JSON.stringify(entry));
    await rig.controller.getConfig(makeScreen(), makeReq(etag), makeRes().res);
    expect(rig.resolveSpy).toHaveBeenCalledTimes(2);
    const fresh = await rig.cache.read(ORG_ID, SCREEN_ID);
    expect(fresh).toEqual({ entry: { etag, epoch: 0 }, epoch: 0 });
  });

  it('accepts age899999ms but misses exactly at the original 15-minute boundary', async () => {
    const now = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);
    jest.spyOn(Date, 'now').mockReturnValue(now + 899_999);
    await expect(rig.cache.read(ORG_ID, SCREEN_ID)).resolves.toEqual({ entry: { etag, epoch: 0 }, epoch: 0 });
    jest.spyOn(Date, 'now').mockReturnValue(now + 900_000);
    await expect(rig.cache.read(ORG_ID, SCREEN_ID)).resolves.toEqual({ entry: null, epoch: 0 });
  });

  it('falls through to full resolution when the owned connection is not ready', async () => {
    const rig = makeRig({ tokenService: tokenModeService() });
    const etag = await warm(rig);
    const owned = rig.redis.children[0];
    if (!owned) throw new Error('Expected owned cache connection');
    owned.status = 'reconnecting';
    await rig.controller.getConfig(makeScreen(), makeReq(etag), makeRes().res);
    expect(rig.resolveSpy).toHaveBeenCalledTimes(2);
    await expect(rig.cache.read(ORG_ID, SCREEN_ID)).resolves.toEqual({ entry: null, epoch: null });
  });

  it('bounds a wedged read and discards a result after shutdown', async () => {
    jest.useFakeTimers();
    const rig = makeRig({ tokenService: tokenModeService() });
    const owned = rig.redis.children[0];
    if (!owned) throw new Error('Expected owned connection');
    let complete: ((value: (string | null)[]) => void) | undefined;
    jest.spyOn(owned, 'mget').mockImplementation(() => new Promise((resolve) => { complete = resolve; }));
    const pending = rig.cache.read(ORG_ID, SCREEN_ID);
    await jest.advanceTimersByTimeAsync(251);
    await expect(pending).resolves.toEqual({ entry: null, epoch: null });
    const later = rig.cache.read(ORG_ID, SCREEN_ID);
    rig.cache.onApplicationShutdown();
    if (!complete) throw new Error('Read not captured');
    complete([null, '0']);
    await expect(later).resolves.toEqual({ entry: null, epoch: null });
    expect(rig.redis.status).toBe('ready');
    expect(owned.status).toBe('end');
  });

  it('standalone epoch bumps release each child and its parent shutdown listener', async () => {
    const redis = new FakeRedis();
    const logger = new Logger('fixture');
    for (let i = 0; i < 4; i++) await bumpOrgConfigEpoch(redis as unknown as Redis, ORG_ID, logger);
    expect(redis.store.get(orgConfigEpochKey(ORG_ID))).toBe('4');
    expect(redis.children.every((child) => child.status === 'end')).toBe(true);
    expect(redis.listenerCount('end')).toBe(0);
    expect(redis.status).toBe('ready');
  });

  it('bounds standalone invalidation readiness and closes its own connection', async () => {
    jest.useFakeTimers();
    const redis = new FakeRedis();
    const child = new FakeRedis(redis, true);
    jest.spyOn(redis, 'duplicate').mockReturnValue(child);
    jest.spyOn(child, 'connect').mockImplementation(() => new Promise(() => undefined));
    const pending = bumpOrgConfigEpoch(redis as unknown as Redis, ORG_ID, new Logger('fixture'));
    await jest.advanceTimersByTimeAsync(251);
    await expect(pending).resolves.toBeUndefined();
    expect(child.status).toBe('end');
    expect(redis.status).toBe('ready');
    expect(redis.listenerCount('end')).toBe(0);
  });
});
