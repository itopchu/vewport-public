import {
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { FindOperator } from 'typeorm';
import * as jwt from 'jsonwebtoken';
import type { JWTPayload } from '@vewport/shared-types';
import { AuthService } from '../auth.service';
import type { RefreshToken } from '../entities/refresh-token.entity';
import { makeFakeRedis, type FakeRedis } from './fake-redis';
import { SESSION_REVOCATION_CHANNEL } from '../../../redis/redis.constants';

/**
 * Session visibility + per-session revocation (`GET /auth/sessions`,
 * `DELETE /auth/sessions/:id`, `POST /auth/sessions/revoke-others`).
 *
 * The repository is a real in-memory fake rather than a bag of `jest.fn()`
 * stubs, and that is deliberate: the security control being tested IS the
 * `where: { id, userId }` filter. A stub that returns whatever the test wants
 * would pass even if the filter were deleted, making the IDOR test worthless.
 * This fake actually evaluates the where-clause, so removing the `userId`
 * predicate turns the IDOR test red.
 */

const JWT_SECRET = 'test-secret';

type Row = Pick<
  RefreshToken,
  | 'id'
  | 'userId'
  | 'tokenHash'
  | 'expiresAt'
  | 'revokedAt'
  | 'revokedReason'
  | 'replacedById'
  | 'chainStartedAt'
  | 'userAgent'
  | 'ipAddress'
  | 'createdAt'
>;

function row(partial: Partial<Row> & Pick<Row, 'id' | 'userId'>): Row {
  return {
    tokenHash: 'hash-' + partial.id,
    expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
    revokedAt: null,
    revokedReason: null,
    replacedById: null,
    chainStartedAt: null,
    userAgent: null,
    ipAddress: null,
    createdAt: new Date('2026-07-01T00:00:00.000Z'),
    ...partial,
  };
}

/** Minimal in-memory stand-in for `Repository<RefreshToken>`. */
class FakeRefreshRepo {
  constructor(public rows: Row[]) {}

  /**
   * Counts every `find` the service issues, with the options it used, so a
   * test can assert the query was BOUNDED rather than merely that the returned
   * array looked right. Filtering in JS after an unbounded read produces the
   * same array — only the query shape tells the two apart.
   */
  public findCalls: Array<{
    where: Record<string, unknown>;
    take?: number;
  }> = [];

  /**
   * Evaluates real TypeORM `FindOperator`s (`IsNull()`, `MoreThan()`) instead
   * of ignoring them. If it ignored them, deleting the `revokedAt: IsNull()`
   * predicate from the service would not fail a single test.
   */
  private matches(candidate: Row, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, value]) => {
      const actual = candidate[key as keyof Row];
      if (value instanceof FindOperator) {
        switch (value.type) {
          case 'isNull':
            return actual === null;
          case 'moreThan':
            return (
              actual instanceof Date &&
              actual.getTime() > (value.value as Date).getTime()
            );
          default:
            throw new Error(`FakeRefreshRepo: unsupported operator ${value.type}`);
        }
      }
      if (value instanceof Date && actual instanceof Date) {
        return value.getTime() === actual.getTime();
      }
      return actual === value;
    });
  }

  async find(options: {
    where: Record<string, unknown>;
    order?: { createdAt: 'ASC' | 'DESC' };
    take?: number;
  }): Promise<Row[]> {
    this.findCalls.push({ where: options.where, take: options.take });
    const found = this.rows.filter((r) => this.matches(r, options.where));
    if (options.order?.createdAt === 'ASC') {
      found.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    }
    if (options.order?.createdAt === 'DESC') {
      found.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }
    return options.take === undefined ? found : found.slice(0, options.take);
  }

  async findOne(options: { where: Record<string, unknown> }): Promise<Row | null> {
    return this.rows.find((r) => this.matches(r, options.where)) ?? null;
  }

  create(input: Partial<Row>): Row {
    return row({
      id: 'generated-' + (this.rows.length + 1),
      userId: '',
      ...input,
    } as Partial<Row> & Pick<Row, 'id' | 'userId'>);
  }

  async save(entity: Row): Promise<Row> {
    const index = this.rows.findIndex((r) => r.id === entity.id);
    if (index >= 0) this.rows[index] = entity;
    else this.rows.push(entity);
    return entity;
  }

  /**
   * Chainable fake of the query builder used by `revokeOtherSessions`. It
   * collects the predicates and then actually applies them to the in-memory
   * rows, so `revokedCount` and the surviving rows are real outcomes rather
   * than a hard-coded number.
   */
  createQueryBuilder(): {
    update: () => unknown;
    set: (values: { revokedAt: Date }) => unknown;
    where: (clause: string, params: Record<string, string>) => unknown;
    andWhere: (clause: string, params?: Record<string, string | Date>) => unknown;
    execute: () => Promise<{ affected: number }>;
  } {
    let revokedAt = new Date();
    let userId: string | undefined;
    let excludeId: string | undefined;
    let requireUnrevoked = false;
    let unexpiredAfter: Date | undefined;

    const builder = {
      update: () => builder,
      set: (values: { revokedAt: Date }) => {
        revokedAt = values.revokedAt;
        return builder;
      },
      where: (clause: string, params: Record<string, string>) => {
        if (clause.includes('user_id')) userId = params.userId;
        return builder;
      },
      andWhere: (clause: string, params?: Record<string, string | Date>) => {
        if (clause.includes('revoked_at IS NULL')) requireUnrevoked = true;
        if (clause.includes('expires_at >') && params) {
          unexpiredAfter = params.now as Date;
        }
        if (clause.includes('id !=') && params) {
          excludeId = params.currentSessionId as string;
        }
        return builder;
      },
      execute: async (): Promise<{ affected: number }> => {
        let affected = 0;
        // `this` is the repo: arrow functions inherit it lexically from
        // createQueryBuilder(), so no local alias is needed.
        for (const candidate of this.rows) {
          if (userId !== undefined && candidate.userId !== userId) continue;
          if (requireUnrevoked && candidate.revokedAt !== null) continue;
          if (
            unexpiredAfter !== undefined &&
            candidate.expiresAt.getTime() <= unexpiredAfter.getTime()
          ) {
            continue;
          }
          if (excludeId !== undefined && candidate.id === excludeId) continue;
          candidate.revokedAt = revokedAt;
          affected += 1;
        }
        return { affected };
      },
    };
    return builder;
  }
}

function makeService(rows: Row[]): {
  svc: AuthService;
  repo: FakeRefreshRepo;
  redis: FakeRedis;
} {
  const repo = new FakeRefreshRepo(rows);
  const fakeRedis = makeFakeRedis();
  const config = {
    get: jest.fn((key: string) => {
      switch (key) {
        case 'JWT_SECRET':
          return JWT_SECRET;
        case 'JWT_EXPIRES_IN':
          return '15m';
        case 'JWT_REFRESH_EXPIRES_IN':
          return '7d';
        case 'APP_URL':
          return 'https://app.example.com';
        default:
          return '';
      }
    }),
  };
  const svc = new AuthService(
    config as never, // config
    {} as never, // dataSource
    {} as never, // users
    {} as never, // orgs
    {} as never, // mail
    repo as never, // refreshRepo
    {} as never, // members
    {} as never, // referrals
    {} as never, // oauthIdentities
    {} as never, // sites
    // buildSession fires a new-device login alert; stub it so these tests
    // exercise session mechanics only. Alerting is covered by its own spec.
    { scheduleAlert: jest.fn() } as never, // loginAlerts
    {} as never, // passwordHistory
    fakeRedis.redis, // redis (2FA budget, challenge single-use, revocation fan-out)
    {} as never, // secretCipher (no sealed TOTP rows in these tests)
  );
  return { svc, repo, redis: fakeRedis };
}

describe('AuthService — session listing', () => {
  it('returns only active sessions and never exposes the token hash', async () => {
    const { svc } = makeService([
      row({ id: 'sess-live', userId: 'user-a' }),
      row({ id: 'sess-revoked', userId: 'user-a', revokedAt: new Date() }),
      row({
        id: 'sess-expired',
        userId: 'user-a',
        expiresAt: new Date(Date.now() - 1000),
      }),
    ]);

    const result = await svc.listSessions('user-a', 'sess-live');

    expect(result.sessions.map((s) => s.id)).toEqual(['sess-live']);
    const serialised = JSON.stringify(result);
    expect(serialised).not.toContain('hash-');
    expect(serialised).not.toContain('tokenHash');
  });

  it("never lists another user's sessions", async () => {
    const { svc } = makeService([
      row({ id: 'sess-a', userId: 'user-a' }),
      row({ id: 'sess-b', userId: 'user-b' }),
    ]);

    const result = await svc.listSessions('user-a', 'sess-a');

    expect(result.sessions.map((s) => s.id)).toEqual(['sess-a']);
  });

  it('reports the session sign-in time, not the last rotation', async () => {
    const signedInAt = new Date('2026-07-10T09:00:00.000Z');
    const rotatedAt = new Date('2026-07-14T17:30:00.000Z');
    const { svc } = makeService([
      // The rotated-away ancestor is still on disk but must never be read.
      row({
        id: 'sess-old',
        userId: 'user-a',
        createdAt: signedInAt,
        revokedAt: rotatedAt,
        replacedById: 'sess-new',
      }),
      row({
        id: 'sess-new',
        userId: 'user-a',
        createdAt: rotatedAt,
        chainStartedAt: signedInAt,
        ipAddress: '203.0.113.9',
        userAgent: 'Firefox/140.0',
      }),
    ]);

    const result = await svc.listSessions('user-a', 'sess-new');

    expect(result.sessions).toHaveLength(1);
    const [session] = result.sessions;
    // Sign-in is the chain origin, last-use is the surviving link — recovered
    // from the row itself, with no ancestor read.
    expect(session.createdAt).toBe(signedInAt.toISOString());
    expect(session.lastUsedAt).toBe(rotatedAt.toISOString());
    expect(session.userAgent).toBe('Firefox/140.0');
    expect(session.current).toBe(true);
    expect(result.currentSessionKnown).toBe(true);
  });

  it('falls back to the row own createdAt when it predates chainStartedAt', async () => {
    const created = new Date('2026-07-11T06:00:00.000Z');
    const { svc } = makeService([
      row({ id: 'sess-legacy', userId: 'user-a', createdAt: created, chainStartedAt: null }),
    ]);

    const result = await svc.listSessions('user-a', 'sess-legacy');

    expect(result.sessions[0].createdAt).toBe(created.toISOString());
  });

  it('N11: asks the DB only for live, unexpired rows and caps the result', async () => {
    const { svc, repo } = makeService([
      row({ id: 'sess-live', userId: 'user-a' }),
      row({ id: 'sess-revoked', userId: 'user-a', revokedAt: new Date() }),
    ]);

    await svc.listSessions('user-a', 'sess-live');

    // One query, and the filtering happens in SQL — not after loading every
    // refresh row the user has ever held. Filtering in JS would return the
    // same array while leaving the unbounded read in place, so the assertion
    // is on the QUERY, not on the result.
    expect(repo.findCalls).toHaveLength(1);
    const [call] = repo.findCalls;
    expect(call.where).toHaveProperty('userId', 'user-a');
    expect(call.where.revokedAt).toBeInstanceOf(FindOperator);
    expect((call.where.revokedAt as FindOperator<unknown>).type).toBe('isNull');
    expect(call.where.expiresAt).toBeInstanceOf(FindOperator);
    expect((call.where.expiresAt as FindOperator<unknown>).type).toBe('moreThan');
    // A hard ceiling, so a pathological row count cannot be pulled into memory.
    expect(call.take).toBeGreaterThan(0);
  });

  it('degrades to "current unknown" for a token minted before the sid claim', async () => {
    const { svc } = makeService([
      row({ id: 'sess-a', userId: 'user-a' }),
      row({ id: 'sess-b', userId: 'user-a' }),
    ]);

    const result = await svc.listSessions('user-a', undefined);

    expect(result.currentSessionKnown).toBe(false);
    expect(result.sessions).toHaveLength(2);
    // Nothing is guessed as "this device".
    expect(result.sessions.every((s) => s.current === false)).toBe(true);
  });

  it('reports current-unknown when the sid claim names a session that is gone', async () => {
    const { svc } = makeService([row({ id: 'sess-a', userId: 'user-a' })]);

    const result = await svc.listSessions('user-a', 'sess-rotated-away');

    expect(result.currentSessionKnown).toBe(false);
    expect(result.sessions.every((s) => s.current === false)).toBe(true);
  });
});

describe('AuthService.revokeSession — ownership enforcement', () => {
  it('revokes the caller own session and stops rotation', async () => {
    const { svc, repo } = makeService([row({ id: 'sess-a', userId: 'user-a' })]);

    await svc.revokeSession('user-a', 'sess-a');

    expect(repo.rows[0].revokedAt).toBeInstanceOf(Date);
  });

  it('publishes a sessionId-scoped eviction so that device loses its live socket', async () => {
    const { svc, redis } = makeService([row({ id: 'sess-a', userId: 'user-a' })]);

    await svc.revokeSession('user-a', 'sess-a');

    const evictions = redis.publishes.filter(
      (p) => p.channel === SESSION_REVOCATION_CHANNEL,
    );
    expect(evictions).toHaveLength(1);
    const msg = JSON.parse(evictions[0].message) as {
      userId: string;
      sessionId?: string;
    };
    expect(msg.userId).toBe('user-a');
    expect(msg.sessionId).toBe('sess-a');
  });

  it('does NOT publish an eviction for an already-revoked (no-op) session', async () => {
    const { svc, redis } = makeService([
      row({ id: 'sess-a', userId: 'user-a', revokedAt: new Date() }),
    ]);

    await svc.revokeSession('user-a', 'sess-a');

    expect(
      redis.publishes.filter((p) => p.channel === SESSION_REVOCATION_CHANNEL),
    ).toHaveLength(0);
  });

  it('IDOR: user A cannot revoke user B session — 404, and B stays live', async () => {
    const { svc, repo } = makeService([
      row({ id: 'sess-a', userId: 'user-a' }),
      row({ id: 'sess-b', userId: 'user-b' }),
    ]);

    await expect(svc.revokeSession('user-a', 'sess-b')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // The victim's session is untouched.
    const victim = repo.rows.find((r) => r.id === 'sess-b');
    expect(victim?.revokedAt).toBeNull();
  });

  it('returns the same 404 for a nonexistent id as for someone else session', async () => {
    const { svc } = makeService([
      row({ id: 'sess-a', userId: 'user-a' }),
      row({ id: 'sess-b', userId: 'user-b' }),
    ]);

    const foreign = await svc
      .revokeSession('user-a', 'sess-b')
      .catch((e: unknown) => e);
    const missing = await svc
      .revokeSession('user-a', '11111111-1111-4111-8111-111111111111')
      .catch((e: unknown) => e);

    expect(foreign).toBeInstanceOf(NotFoundException);
    expect(missing).toBeInstanceOf(NotFoundException);
    // Identical message: the endpoint must not confirm that a session id exists.
    expect((foreign as NotFoundException).message).toBe(
      (missing as NotFoundException).message,
    );
  });

  it('is idempotent on an already-revoked session', async () => {
    const revokedAt = new Date('2026-07-01T12:00:00.000Z');
    const { svc, repo } = makeService([
      row({ id: 'sess-a', userId: 'user-a', revokedAt }),
    ]);

    await expect(svc.revokeSession('user-a', 'sess-a')).resolves.toBeUndefined();
    expect(repo.rows[0].revokedAt).toBe(revokedAt);
  });
});

describe('AuthService.revokeOtherSessions', () => {
  it('revokes every other session and spares the current one', async () => {
    const { svc, repo } = makeService([
      row({ id: 'sess-current', userId: 'user-a' }),
      row({ id: 'sess-phone', userId: 'user-a' }),
      row({ id: 'sess-laptop', userId: 'user-a' }),
      row({ id: 'sess-other-user', userId: 'user-b' }),
    ]);

    const result = await svc.revokeOtherSessions('user-a', 'sess-current');

    expect(result.revokedCount).toBe(2);
    expect(repo.rows.find((r) => r.id === 'sess-current')?.revokedAt).toBeNull();
    expect(repo.rows.find((r) => r.id === 'sess-phone')?.revokedAt).toBeInstanceOf(Date);
    expect(repo.rows.find((r) => r.id === 'sess-laptop')?.revokedAt).toBeInstanceOf(Date);
    // Blast radius stops at the tenant of one: another user is untouched.
    expect(repo.rows.find((r) => r.id === 'sess-other-user')?.revokedAt).toBeNull();
  });

  it('fails closed (409) when the access token carries no session claim', async () => {
    const { svc, repo } = makeService([
      row({ id: 'sess-a', userId: 'user-a' }),
      row({ id: 'sess-b', userId: 'user-a' }),
    ]);

    await expect(svc.revokeOtherSessions('user-a', undefined)).rejects.toBeInstanceOf(
      ConflictException,
    );
    // Refusing must not have revoked anything — least of all the caller's own.
    expect(repo.rows.every((r) => r.revokedAt === null)).toBe(true);
  });

  it('refuses a sid claim naming another user session, and revokes nothing', async () => {
    const { svc, repo } = makeService([
      row({ id: 'sess-a', userId: 'user-a' }),
      row({ id: 'sess-b', userId: 'user-b' }),
    ]);

    await expect(
      svc.revokeOtherSessions('user-a', 'sess-b'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(repo.rows.every((r) => r.revokedAt === null)).toBe(true);
  });

  it('P1: refuses a sid naming the caller OWN already-rotated row, sparing the live successor', async () => {
    // The caller still holds a pre-rotation access token: its `sid` names the
    // ROTATED (revoked) ancestor, while the live successor is a different row.
    // Without the liveness guard on the spare-lookup, the sweep would spare the
    // dead ancestor and revoke the live successor — signing the caller out of
    // the device in their hand (the I-16 self-logout defect).
    const { svc, repo } = makeService([
      row({
        id: 'sess-rotated',
        userId: 'user-a',
        revokedAt: new Date(),
        replacedById: 'sess-live',
      }),
      row({ id: 'sess-live', userId: 'user-a' }),
      row({ id: 'sess-phone', userId: 'user-a' }),
    ]);

    await expect(
      svc.revokeOtherSessions('user-a', 'sess-rotated'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Nothing was swept — least of all the caller's real live session.
    expect(repo.rows.find((r) => r.id === 'sess-live')?.revokedAt).toBeNull();
    expect(repo.rows.find((r) => r.id === 'sess-phone')?.revokedAt).toBeNull();
  });

  it('P3: does not count or revoke an expired-but-unrevoked row', async () => {
    const { svc, repo } = makeService([
      row({ id: 'sess-current', userId: 'user-a' }),
      row({ id: 'sess-phone', userId: 'user-a' }),
      row({
        id: 'sess-aged-out',
        userId: 'user-a',
        expiresAt: new Date(Date.now() - 1000),
      }),
    ]);

    const result = await svc.revokeOtherSessions('user-a', 'sess-current');

    // Only the one live OTHER session is counted — matching what the session
    // list would have shown. The expired row is neither counted nor touched.
    expect(result.revokedCount).toBe(1);
    expect(repo.rows.find((r) => r.id === 'sess-aged-out')?.revokedAt).toBeNull();
  });

  it('publishes an exceptSessionId eviction so the spared device keeps its socket', async () => {
    const { svc, redis } = makeService([
      row({ id: 'sess-current', userId: 'user-a' }),
      row({ id: 'sess-phone', userId: 'user-a' }),
    ]);

    await svc.revokeOtherSessions('user-a', 'sess-current');

    const evictions = redis.publishes.filter(
      (p) => p.channel === SESSION_REVOCATION_CHANNEL,
    );
    expect(evictions).toHaveLength(1);
    const msg = JSON.parse(evictions[0].message) as {
      userId: string;
      exceptSessionId?: string;
      sessionId?: string;
    };
    expect(msg.userId).toBe('user-a');
    expect(msg.exceptSessionId).toBe('sess-current');
    expect(msg.sessionId).toBeUndefined();
  });

  it('does not publish an eviction when it spared everything (no other session)', async () => {
    const { svc, redis } = makeService([
      row({ id: 'sess-current', userId: 'user-a' }),
    ]);

    const result = await svc.revokeOtherSessions('user-a', 'sess-current');

    expect(result.revokedCount).toBe(0);
    expect(
      redis.publishes.filter((p) => p.channel === SESSION_REVOCATION_CHANNEL),
    ).toHaveLength(0);
  });
});

describe('AuthService.buildSession — sid claim', () => {
  it('stamps the refresh row id into the access token and leaks no token material', async () => {
    const { svc, repo } = makeService([]);
    const user = {
      id: 'user-a',
      email: 'a@example.com',
      systemRole: 'USER',
      tokenVersion: 3,
      firstName: 'A',
      lastName: 'User',
      avatarUrl: null,
      emailVerified: true,
      totpEnabled: false,
      mustSetPassword: false,
    };
    (svc as unknown as { users: { findById: jest.Mock } }).users = {
      findById: jest.fn(async () => user),
    };
    (svc as unknown as { orgs: { listForUser: jest.Mock } }).orgs = {
      listForUser: jest.fn(async () => []),
    };

    const session = await svc.issueSessionForUserId('user-a', {
      ipAddress: '203.0.113.7',
      userAgent: 'Chrome/141.0',
    });

    const decoded = jwt.verify(session.accessToken, JWT_SECRET) as JWTPayload;
    expect(repo.rows).toHaveLength(1);
    // The claim is the ROW id — an opaque handle, not a credential.
    expect(decoded.sid).toBe(repo.rows[0].id);
    expect(decoded.tokenVersion).toBe(3);
    // The refresh token itself is never inside the access token, and only its
    // SHA-256 hash is persisted.
    expect(session.accessToken).not.toContain(session.refreshToken);
    expect(repo.rows[0].tokenHash).not.toBe(session.refreshToken);
  });
});
