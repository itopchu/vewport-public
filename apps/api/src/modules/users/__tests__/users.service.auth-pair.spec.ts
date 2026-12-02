import 'reflect-metadata';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { SystemRole } from '@vewport/shared-types';
import type { JWTPayload } from '@vewport/shared-types';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import type {
  AuthPairCacheService,
  AuthUserSnapshot,
} from '../../../common/auth-pair/auth-pair-cache.service';
import { JwtStrategy } from '../../auth/strategies/jwt.strategy';
import { User } from '../entities/user.entity';
import { UsersService } from '../users.service';

/**
 * SECURITY.md I-32 — the UsersService half of the auth-pair cache:
 * `findByIdForAuth` must skip Postgres entirely on a warm snapshot, populate
 * the cache from the DB row on a miss, fall open to the DB when the cache is
 * dark, and the revocation writers (`bumpTokenVersion`, `setDisabled`) must
 * DEL the entry so common revocations don't wait out the 30s TTL. The final
 * block wires the REAL JwtStrategy on top to pin that a cache hit can never
 * bypass the token-version gate.
 */

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function buildUser(overrides: Partial<User> = {}): User {
  const u = new User();
  u.id = USER_ID;
  u.email = 'u@example.com';
  u.systemRole = SystemRole.USER;
  u.mustSetPassword = false;
  u.deletedAt = null;
  u.disabledAt = null;
  u.tokenVersion = 3;
  return Object.assign(u, overrides);
}

function snapshotOf(overrides: Partial<AuthUserSnapshot> = {}): AuthUserSnapshot {
  return {
    id: USER_ID,
    email: 'u@example.com',
    systemRole: SystemRole.USER,
    mustSetPassword: false,
    emailVerified: true,
    deletedAt: null,
    disabledAt: null,
    tokenVersion: 3,
    ...overrides,
  };
}

interface CacheMock {
  getUser: jest.Mock;
  setUser: jest.Mock;
  invalidateUser: jest.Mock;
}

function makeCache(overrides: Partial<CacheMock> = {}): CacheMock {
  return {
    getUser: jest.fn(async () => null),
    setUser: jest.fn(),
    invalidateUser: jest.fn(),
    ...overrides,
  };
}

interface RepoMock {
  findOne: jest.Mock;
  increment: jest.Mock;
  update: jest.Mock;
}

function makeRepo(user: User | null): RepoMock {
  return {
    findOne: jest.fn(async () => user),
    increment: jest.fn(async () => ({ affected: 1 })),
    update: jest.fn(async () => ({ affected: 1 })),
  };
}

function makeService(repo: RepoMock, cache?: CacheMock): UsersService {
  return new UsersService(
    repo as unknown as Repository<User>,
    cache as unknown as AuthPairCacheService | undefined,
  );
}

describe('UsersService.findByIdForAuth (I-32)', () => {
  it('serves a warm snapshot without touching Postgres', async () => {
    const repo = makeRepo(buildUser());
    const cache = makeCache({ getUser: jest.fn(async () => snapshotOf()) });
    const service = makeService(repo, cache);

    await expect(service.findByIdForAuth(USER_ID)).resolves.toEqual(snapshotOf());
    expect(repo.findOne).not.toHaveBeenCalled();
    expect(cache.setUser).not.toHaveBeenCalled();
  });

  it('falls through to the DB on a miss and populates the cache', async () => {
    const repo = makeRepo(buildUser({ deletedAt: new Date('2026-07-01T00:00:00.000Z') }));
    const cache = makeCache();
    const service = makeService(repo, cache);

    const snapshot = await service.findByIdForAuth(USER_ID);
    expect(repo.findOne).toHaveBeenCalledTimes(1);
    expect(snapshot.deletedAt).toBe('2026-07-01T00:00:00.000Z');
    expect(cache.setUser).toHaveBeenCalledWith(USER_ID, snapshot);
  });

  it('falls through to the DB when the cache errors internally (fail open)', async () => {
    // AuthPairCacheService swallows Redis faults into null — the service
    // must treat that exactly like a miss.
    const repo = makeRepo(buildUser());
    const cache = makeCache({ getUser: jest.fn(async () => null) });
    const service = makeService(repo, cache);

    await expect(service.findByIdForAuth(USER_ID)).resolves.toMatchObject({
      id: USER_ID,
      tokenVersion: 3,
    });
    expect(repo.findOne).toHaveBeenCalledTimes(1);
  });

  it('works with no cache bound at all (DB-only fallback)', async () => {
    const repo = makeRepo(buildUser());
    const service = makeService(repo, undefined);
    await expect(service.findByIdForAuth(USER_ID)).resolves.toMatchObject({ id: USER_ID });
  });

  it('a missing user throws NotFoundException and is NEVER cached', async () => {
    const repo = makeRepo(null);
    const cache = makeCache();
    const service = makeService(repo, cache);
    await expect(service.findByIdForAuth(USER_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(cache.setUser).not.toHaveBeenCalled();
  });
});

describe('UsersService revocation writers DEL the snapshot (I-32)', () => {
  it('bumpTokenVersion increments AND invalidates the cached user', async () => {
    const repo = makeRepo(buildUser());
    const cache = makeCache();
    const service = makeService(repo, cache);

    await service.bumpTokenVersion(USER_ID);
    expect(repo.increment).toHaveBeenCalledWith({ id: USER_ID }, 'tokenVersion', 1);
    expect(cache.invalidateUser).toHaveBeenCalledWith(USER_ID);
  });

  it('setDisabled invalidates in BOTH directions (ban and reinstate)', async () => {
    const repo = makeRepo(buildUser());
    const cache = makeCache();
    const service = makeService(repo, cache);

    await service.setDisabled(USER_ID, true, 'tos violation');
    await service.setDisabled(USER_ID, false, null);
    expect(cache.invalidateUser).toHaveBeenCalledTimes(2);
    expect(cache.invalidateUser).toHaveBeenCalledWith(USER_ID);
  });

  it('setInitialPassword invalidates — the cleared mustSetPassword gate must not lag behind a warm snapshot', async () => {
    // The set-password request itself warms the cache via JwtStrategy, so
    // without this DEL the stale mustSetPassword=true snapshot keeps
    // TenantGuard 403ing PASSWORD_REQUIRED for the full TTL window.
    const repo = makeRepo(buildUser());
    const cache = makeCache();
    const service = makeService(repo, cache);

    await service.setInitialPassword(USER_ID, '$2b$12$' + 'h'.repeat(53));
    expect(cache.invalidateUser).toHaveBeenCalledWith(USER_ID);
  });

  it('adoptUnclaimedAccountForOAuth invalidates (mustSetPassword raised)', async () => {
    const repo = makeRepo(buildUser());
    const cache = makeCache();
    const service = makeService(repo, cache);

    await service.adoptUnclaimedAccountForOAuth(USER_ID);
    expect(cache.invalidateUser).toHaveBeenCalledWith(USER_ID);
  });

  it('setSystemRole invalidates (privilege-bearing snapshot field)', async () => {
    const repo = makeRepo(buildUser());
    const cache = makeCache();
    const service = makeService(repo, cache);

    await service.setSystemRole(USER_ID, SystemRole.SUPER_ADMIN);
    expect(cache.invalidateUser).toHaveBeenCalledWith(USER_ID);
  });
});

describe('JwtStrategy over the cached path — the version gate survives a cache hit (I-32)', () => {
  function makeStrategy(cachedSnapshot: AuthUserSnapshot): JwtStrategy {
    const repo = makeRepo(null); // Postgres MUST NOT be consulted on a hit
    const cache = makeCache({ getUser: jest.fn(async () => cachedSnapshot) });
    const users = makeService(repo, cache);
    const config = {
      get: jest.fn(() => 'a'.repeat(40)),
    } as unknown as ConfigService<EnvConfig, true>;
    return new JwtStrategy(config, users);
  }

  function payload(tokenVersion: number): JWTPayload {
    return {
      sub: USER_ID,
      email: 'u@example.com',
      systemRole: SystemRole.USER,
      tokenVersion,
      iat: 0,
      exp: 0,
    };
  }

  it('rejects a token older than the CACHED generation — a hit never bypasses the version gate', async () => {
    const strat = makeStrategy(snapshotOf({ tokenVersion: 4 }));
    await expect(strat.validate(payload(3))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts a token matching the cached generation (the ≤30s lag window is the ONLY relaxation)', async () => {
    const strat = makeStrategy(snapshotOf({ tokenVersion: 4 }));
    await expect(strat.validate(payload(4))).resolves.toMatchObject({ id: USER_ID });
  });

  it('locks out a cached tombstone (deletedAt in the snapshot still denies)', async () => {
    const strat = makeStrategy(
      snapshotOf({ deletedAt: '2026-07-01T00:00:00.000Z', tokenVersion: 4 }),
    );
    await expect(strat.validate(payload(4))).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
