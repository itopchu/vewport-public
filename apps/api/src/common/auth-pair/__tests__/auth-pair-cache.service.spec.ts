import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import type { Redis } from 'ioredis';
import { OrgPlan, OrgRole, SystemRole } from '@vewport/shared-types';
import {
  AUTH_PAIR_CACHE_TTL_SECONDS,
  AUTH_PAIR_REDIS_READ_TIMEOUT_MS,
  AuthPairCacheService,
  authPairKey,
  authPairUserKey,
  type AuthPairSnapshot,
  type AuthUserSnapshot,
} from '../auth-pair-cache.service';

/**
 * SECURITY.md I-32 — auth-pair cache mechanics. Pins:
 *  - the HARD 30s TTL (a security parameter, not a tuning knob),
 *  - the key shapes the invalidation sites depend on,
 *  - fail-open-to-DB on every Redis failure mode (error, junk, timeout,
 *    unbound client),
 *  - that writes/invalidations never throw into the calling mutation.
 * The accept/reject DECISIONS the snapshots feed are covered where they run
 * (jwt.strategy.spec, tenant.guard.spec, users/organizations auth-pair specs).
 */
describe('AuthPairCacheService (I-32)', () => {
  const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ORG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const userSnapshot: AuthUserSnapshot = {
    id: USER_ID,
    email: 'u@example.com',
    systemRole: SystemRole.USER,
    mustSetPassword: false,
    emailVerified: true,
    deletedAt: null,
    disabledAt: null,
    tokenVersion: 3,
  };

  const pairSnapshot: AuthPairSnapshot = {
    membership: {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      userId: USER_ID,
      organizationId: ORG_ID,
      role: OrgRole.ADMIN,
    },
    organization: {
      id: ORG_ID,
      plan: OrgPlan.PROFESSIONAL,
      suspendedAt: null,
      freeExpiresAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  };

  interface RedisMock {
    status: string;
    duplicate: jest.Mock;
    on: jest.Mock;
    once: jest.Mock;
    off: jest.Mock;
    disconnect: jest.Mock;
    get: jest.Mock;
    setex: jest.Mock;
    del: jest.Mock;
    scan: jest.Mock;
  }

  function makeRedis(overrides: Partial<RedisMock> = {}): RedisMock {
    const redis: RedisMock = {
      status: 'ready',
      duplicate: jest.fn(),
      on: jest.fn(),
      once: jest.fn(),
      off: jest.fn(),
      disconnect: jest.fn(),
      get: jest.fn(async () => null),
      setex: jest.fn(async () => 'OK'),
      del: jest.fn(async () => 1),
      scan: jest.fn(async () => ['0', []]),
      ...overrides,
    };
    if (!overrides.duplicate) redis.duplicate.mockReturnValue(redis);
    return redis;
  }

  function makeService(redis?: RedisMock): AuthPairCacheService {
    return new AuthPairCacheService(redis as unknown as Redis | undefined);
  }

  function cachedValue(snapshot: unknown, cachedAtMs = Date.now()): string {
    return JSON.stringify({ version: 1, cachedAtMs, value: JSON.stringify(snapshot) });
  }

  beforeEach(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('pins the HARD 30-second TTL — raising it needs a new owner decision + I-32 update', () => {
    expect(AUTH_PAIR_CACHE_TTL_SECONDS).toBe(30);
  });

  it('key shapes match what the invalidation sites DEL', () => {
    expect(authPairUserKey(USER_ID)).toBe('vewport:authpair:' + USER_ID);
    expect(authPairKey(USER_ID, ORG_ID)).toBe(
      'vewport:authpair:' + USER_ID + ':' + ORG_ID,
    );
  });

  describe('user half', () => {
    it('round-trips a snapshot through set → get', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
      const redis = makeRedis({
        get: jest.fn(async () => cachedValue(userSnapshot)),
      });
      const service = makeService(redis);
      service.setUser(USER_ID, userSnapshot);
      expect(redis.setex).toHaveBeenCalledWith(
        authPairUserKey(USER_ID),
        AUTH_PAIR_CACHE_TTL_SECONDS,
        cachedValue(userSnapshot),
      );
      await expect(service.getUser(USER_ID)).resolves.toEqual(userSnapshot);
    });

    it('treats junk / truncated values as a miss (fail open)', async () => {
      const redis = makeRedis({ get: jest.fn(async () => '{"id":') });
      await expect(makeService(redis).getUser(USER_ID)).resolves.toBeNull();
    });

    it('treats a value missing a revocation field as a miss (never guess a tombstone)', async () => {
      const partial: Record<string, unknown> = { ...userSnapshot };
      delete partial.tokenVersion;
      const redis = makeRedis({ get: jest.fn(async () => cachedValue(partial)) });
      await expect(makeService(redis).getUser(USER_ID)).resolves.toBeNull();
    });

    it('fails open to the DB on a Redis read error', async () => {
      const redis = makeRedis({
        get: jest.fn(async () => {
          throw new Error('ECONNRESET');
        }),
      });
      await expect(makeService(redis).getUser(USER_ID)).resolves.toBeNull();
    });

    it('fails open when the read hangs (wedged Redis offline queue)', async () => {
      const redis = makeRedis({
        get: jest.fn(() => new Promise<string>(() => undefined)),
      });
      const started = Date.now();
      await expect(makeService(redis).getUser(USER_ID)).resolves.toBeNull();
      expect(Date.now() - started).toBeLessThan(
        AUTH_PAIR_REDIS_READ_TIMEOUT_MS + 1000,
      );
    });

    it('is a no-op miss with no Redis client bound', async () => {
      const service = makeService(undefined);
      await expect(service.getUser(USER_ID)).resolves.toBeNull();
      expect(() => service.setUser(USER_ID, userSnapshot)).not.toThrow();
      expect(() => service.invalidateUser(USER_ID)).not.toThrow();
      expect(() => service.onApplicationShutdown()).not.toThrow();
    });
  });

  describe('pair half', () => {
    it('round-trips a snapshot through set → get', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
      const redis = makeRedis({
        get: jest.fn(async () => cachedValue(pairSnapshot)),
      });
      const service = makeService(redis);
      service.setPair(USER_ID, ORG_ID, pairSnapshot);
      expect(redis.setex).toHaveBeenCalledWith(
        authPairKey(USER_ID, ORG_ID),
        AUTH_PAIR_CACHE_TTL_SECONDS,
        cachedValue(pairSnapshot),
      );
      await expect(service.getPair(USER_ID, ORG_ID)).resolves.toEqual(pairSnapshot);
    });

    it('rejects a snapshot with an unknown role value (fail open, never invent authority)', async () => {
      const forged = {
        ...pairSnapshot,
        membership: { ...pairSnapshot.membership, role: 'superuser' },
      };
      const redis = makeRedis({ get: jest.fn(async () => cachedValue(forged)) });
      await expect(makeService(redis).getPair(USER_ID, ORG_ID)).resolves.toBeNull();
    });

    it('fails open to the DB on a Redis read error', async () => {
      const redis = makeRedis({
        get: jest.fn(async () => {
          throw new Error('connection lost');
        }),
      });
      await expect(makeService(redis).getPair(USER_ID, ORG_ID)).resolves.toBeNull();
    });
  });

  describe('connection ownership and snapshot age', () => {
    it('uses a bounded owned connection and never changes or closes shared Redis', () => {
      const owned = makeRedis();
      const shared = makeRedis({ duplicate: jest.fn(() => owned) });
      const service = makeService(shared);
      expect(shared.duplicate).toHaveBeenCalledWith(expect.objectContaining({
        commandTimeout: 250, socketTimeout: 250, connectTimeout: 250,
        disconnectTimeout: 0, enableOfflineQueue: false, maxRetriesPerRequest: 0,
        autoResendUnfulfilledCommands: false, connectionName: 'vewport-auth-pair',
      }));
      service.setUser(USER_ID, userSnapshot);
      expect(owned.setex).toHaveBeenCalledTimes(1);
      expect(shared.setex).not.toHaveBeenCalled();
      service.onApplicationShutdown();
      service.onApplicationShutdown();
      expect(owned.disconnect).toHaveBeenCalledTimes(1);
      expect(shared.disconnect).not.toHaveBeenCalled();
    });

    it.each(['connecting', 'reconnecting', 'end'])('does no cache I/O while %s', async (status) => {
      const redis = makeRedis({ status });
      const service = makeService(redis);
      await expect(service.getUser(USER_ID)).resolves.toBeNull();
      await expect(service.getPair(USER_ID, ORG_ID)).resolves.toBeNull();
      service.setUser(USER_ID, userSnapshot);
      service.setPair(USER_ID, ORG_ID, pairSnapshot);
      service.invalidateUser(USER_ID);
      service.invalidatePair(USER_ID, ORG_ID);
      await service.invalidateOrg(ORG_ID);
      for (const method of [redis.get, redis.setex, redis.del, redis.scan]) expect(method).not.toHaveBeenCalled();
    });

    it.each([30_000, 31_000, -1])('rejects a snapshot aged %sms for both halves', async (ageMs) => {
      const now = 1_800_000_000_000;
      jest.spyOn(Date, 'now').mockReturnValue(now);
      const redis = makeRedis({ get: jest.fn()
        .mockResolvedValueOnce(cachedValue(userSnapshot, now - ageMs))
        .mockResolvedValueOnce(cachedValue(pairSnapshot, now - ageMs)) });
      const service = makeService(redis);
      await expect(service.getUser(USER_ID)).resolves.toBeNull();
      await expect(service.getPair(USER_ID, ORG_ID)).resolves.toBeNull();
    });

    it('accepts an otherwise valid snapshot just before the 30s boundary', async () => {
      const now = 1_800_000_000_000;
      jest.spyOn(Date, 'now').mockReturnValue(now);
      const redis = makeRedis({ get: jest.fn(async () => cachedValue(userSnapshot, now - 29_999)) });
      await expect(makeService(redis).getUser(USER_ID)).resolves.toEqual(userSnapshot);
    });

    it.each([
      JSON.stringify(userSnapshot),
      JSON.stringify({ version: 1, value: JSON.stringify(userSnapshot) }),
      JSON.stringify({ version: 1, cachedAtMs: '1800000000000', value: '{}' }),
      JSON.stringify({ version: 1, cachedAtMs: 1.5, value: '{}' }),
      JSON.stringify({ version: 2, cachedAtMs: 1_800_000_000_000, value: '{}' }),
    ])('treats legacy or malformed framing as a DB miss (%#)', async (raw) => {
      const redis = makeRedis({ get: jest.fn(async () => raw) });
      await expect(makeService(redis).getUser(USER_ID)).resolves.toBeNull();
    });

    it('does not accept a snapshot whose response arrived after its age limit', async () => {
      const now = 1_800_000_000_000;
      jest.spyOn(Date, 'now').mockReturnValue(now);
      const raw = cachedValue(userSnapshot);
      const redis = makeRedis({ get: jest.fn(async () => {
        jest.spyOn(Date, 'now').mockReturnValue(now + 30_000);
        return raw;
      }) });
      await expect(makeService(redis).getUser(USER_ID)).resolves.toBeNull();
    });

    it('ignores an in-flight read result after shutdown and schedules no later commands', async () => {
      let resolveRead: ((raw: string) => void) | undefined;
      const redis = makeRedis({ get: jest.fn(() => new Promise<string>((resolve) => { resolveRead = resolve; })) });
      const service = makeService(redis);
      const pending = service.getUser(USER_ID);
      service.onApplicationShutdown();
      if (!resolveRead) throw new Error('Read was not started');
      resolveRead(cachedValue(userSnapshot));
      await expect(pending).resolves.toBeNull();
      service.setUser(USER_ID, userSnapshot);
      service.invalidateUser(USER_ID);
      await service.invalidateOrg(ORG_ID);
      expect(redis.setex).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
      expect(redis.scan).not.toHaveBeenCalled();
    });

    it('does not throw on a failed SETEX or expose the peer error in logs', async () => {
      const redis = makeRedis({ setex: jest.fn(async () => { throw new Error('private-connection-fixture'); }) });
      const service = makeService(redis);
      service.setUser(USER_ID, userSnapshot);
      service.setUser(USER_ID, userSnapshot);
      await new Promise((resolve) => setImmediate(resolve));
      expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('private-connection-fixture');
    });
  });

  describe('invalidation', () => {
    it('invalidateUser DELs exactly the user key', () => {
      const redis = makeRedis();
      makeService(redis).invalidateUser(USER_ID);
      expect(redis.del).toHaveBeenCalledWith(authPairUserKey(USER_ID));
    });

    it('invalidatePair DELs exactly the pair key', () => {
      const redis = makeRedis();
      makeService(redis).invalidatePair(USER_ID, ORG_ID);
      expect(redis.del).toHaveBeenCalledWith(authPairKey(USER_ID, ORG_ID));
    });

    it('a failed DEL never throws into the mutation (TTL is the backstop)', async () => {
      const redis = makeRedis({
        del: jest.fn(async () => {
          throw new Error('redis down');
        }),
      });
      expect(() => makeService(redis).invalidatePair(USER_ID, ORG_ID)).not.toThrow();
      // Let the rejected fire-and-forget promise settle inside its .catch.
      await new Promise((resolve) => setImmediate(resolve));
    });

    it('invalidateOrg SCANs the org pattern and DELs every found pair', async () => {
      const key1 = authPairKey(USER_ID, ORG_ID);
      const key2 = authPairKey('dddddddd-dddd-4ddd-8ddd-dddddddddddd', ORG_ID);
      const redis = makeRedis({
        scan: jest
          .fn()
          .mockResolvedValueOnce(['17', [key1]])
          .mockResolvedValueOnce(['0', [key2]]),
      });
      await makeService(redis).invalidateOrg(ORG_ID);
      expect(redis.scan).toHaveBeenCalledWith(
        '0',
        'MATCH',
        'vewport:authpair:*:' + ORG_ID,
        'COUNT',
        500,
      );
      expect(redis.del).toHaveBeenNthCalledWith(1, key1);
      expect(redis.del).toHaveBeenNthCalledWith(2, key2);
    });

    it('invalidateOrg swallows Redis errors (best-effort; TTL backstop)', async () => {
      const redis = makeRedis({
        scan: jest.fn(async () => {
          throw new Error('redis down');
        }),
      });
      await expect(makeService(redis).invalidateOrg(ORG_ID)).resolves.toBeUndefined();
    });

    it('stops an unfinished org walk at the budget without issuing a late DEL', async () => {
      jest.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValue(351);
      const redis = makeRedis({ scan: jest.fn(async () => ['17', [authPairKey(USER_ID, ORG_ID)]]) });
      await expect(makeService(redis).invalidateOrg(ORG_ID)).resolves.toBeUndefined();
      expect(redis.scan).toHaveBeenCalledTimes(1);
      expect(redis.del).not.toHaveBeenCalled();
    });
  });
});
