import * as crypto from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { AuthService } from '../auth.service';
import {
  RefreshToken,
  RefreshTokenRevocationReason,
} from '../entities/refresh-token.entity';
import { makeFakeRedis } from './fake-redis';

/**
 * The line between DELIBERATE REVOCATION and TOKEN REUSE.
 *
 * Both states set `revoked_at`, and treating them alike is what made "sign out
 * my other device" sign the user out of every device: the ejected device's
 * next silent refresh was read as theft and triggered `revokeAllForUser`.
 *
 * These tests pin BOTH directions, because a fix that only stops the cascade
 * would be a security regression:
 *   - a deliberately revoked token, replayed, must NOT revoke anything else;
 *   - a rotation-CONSUMED token, replayed, must still revoke everything.
 *
 * The repository is a working in-memory fake rather than stubs so the
 * revoke-all sweep really runs against real rows — a stub would let the
 * cascade test pass even with the cascade still wired up.
 */

const JWT_SECRET = 'test-secret';

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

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
> & { user?: unknown };

const USER = {
  id: 'user-a',
  email: 'a@example.com',
  systemRole: 'USER',
  tokenVersion: 0,
  firstName: 'A',
  lastName: 'User',
  avatarUrl: null,
  emailVerified: true,
  totpEnabled: false,
  mustSetPassword: false,
  passwordHash: 'irrelevant',
};

function row(partial: Partial<Row> & Pick<Row, 'id' | 'userId' | 'tokenHash'>): Row {
  return {
    expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
    revokedAt: null,
    revokedReason: null,
    replacedById: null,
    chainStartedAt: null,
    userAgent: null,
    ipAddress: null,
    createdAt: new Date('2026-07-01T00:00:00.000Z'),
    user: USER,
    ...partial,
  };
}

class FakeRefreshRepo {
  constructor(public rows: Row[]) {}

  private matches(candidate: Row, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, value]) => {
      const actual = candidate[key as keyof Row];
      // Evaluate real TypeORM operators — `revokeOtherSessions` guards the
      // spare-lookup with `revokedAt: IsNull()` + `expiresAt: MoreThan(now)`,
      // and ignoring them would make a live row fail to match.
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

  async findOne(options: { where: Record<string, unknown> }): Promise<Row | null> {
    return this.rows.find((r) => this.matches(r, options.where)) ?? null;
  }

  create(input: Partial<Row>): Row {
    return row({
      id: 'generated-' + (this.rows.length + 1),
      userId: '',
      tokenHash: '',
      ...input,
    } as Partial<Row> & Pick<Row, 'id' | 'userId' | 'tokenHash'>);
  }

  async save(entity: Row): Promise<Row> {
    const index = this.rows.findIndex((r) => r.id === entity.id);
    if (index >= 0) this.rows[index] = entity;
    else this.rows.push(entity);
    return entity;
  }

  /** `logout` revokes by token hash through `update`, not `save`. */
  async update(
    where: { tokenHash: string; revokedAt: unknown },
    patch: { revokedAt: Date; revokedReason: RefreshTokenRevocationReason },
  ): Promise<{ affected: number }> {
    let affected = 0;
    for (const candidate of this.rows) {
      if (candidate.tokenHash !== where.tokenHash) continue;
      // The service scopes the update to rows that are still live.
      if (candidate.revokedAt !== null) continue;
      candidate.revokedAt = patch.revokedAt;
      candidate.revokedReason = patch.revokedReason;
      affected += 1;
    }
    return { affected };
  }

  /** Applies the revoke sweep for real, so `affected` and row state are outcomes. */
  createQueryBuilder(): Record<string, unknown> {
    let values: { revokedAt: Date; revokedReason: RefreshTokenRevocationReason };
    let userId: string | undefined;
    let excludeId: string | undefined;
    let requireUnrevoked = false;

    let rowId: string | undefined;

    const builder = {
      update: () => builder,
      set: (v: { revokedAt: Date; revokedReason: RefreshTokenRevocationReason }) => {
        values = v;
        return builder;
      },
      where: (clause: string, params: Record<string, string>) => {
        // The single-row atomic claim in `refresh` scopes by `id = :id`; the
        // account/other-session sweeps scope by `user_id = :userId`. Match the
        // narrow claim FIRST so 'user_id =' does not swallow it.
        if (clause.includes('id = :id')) rowId = params.id;
        else if (clause.includes('user_id')) userId = params.userId;
        return builder;
      },
      andWhere: (clause: string, params?: Record<string, string>) => {
        if (clause.includes('revoked_at IS NULL')) requireUnrevoked = true;
        if (clause.includes('id !=') && params) excludeId = params.currentSessionId;
        return builder;
      },
      execute: async (): Promise<{ affected: number }> => {
        let affected = 0;
        // `this` is the repo: arrow functions inherit it lexically from
        // createQueryBuilder(), so no local alias is needed.
        for (const candidate of this.rows) {
          if (rowId !== undefined && candidate.id !== rowId) continue;
          if (userId !== undefined && candidate.userId !== userId) continue;
          if (requireUnrevoked && candidate.revokedAt !== null) continue;
          if (excludeId !== undefined && candidate.id === excludeId) continue;
          candidate.revokedAt = values.revokedAt;
          candidate.revokedReason = values.revokedReason;
          affected += 1;
        }
        return { affected };
      },
    };
    return builder as unknown as Record<string, unknown>;
  }
}

function makeService(rows: Row[]): { svc: AuthService; repo: FakeRefreshRepo } {
  const repo = new FakeRefreshRepo(rows);
  const config = {
    get: jest.fn((key: string) => {
      switch (key) {
        case 'JWT_SECRET':
          return JWT_SECRET;
        case 'JWT_EXPIRES_IN':
          return '15m';
        case 'JWT_REFRESH_EXPIRES_IN':
          return '7d';
        default:
          return '';
      }
    }),
  };
  const svc = new AuthService(
    config as never,
    {} as never, // dataSource
    {} as never, // users
    { listForUser: jest.fn(async () => []) } as never, // orgs
    {} as never, // mail
    repo as never,
    {} as never, // members
    {} as never, // referrals
    {} as never, // oauthIdentities
    {} as never, // sites
    { scheduleAlert: jest.fn() } as never, // loginAlerts
    {} as never, // passwordHistory
    makeFakeRedis().redis, // redis (2FA attempt budget / challenge single-use)
    {} as never, // secretCipher (no sealed TOTP rows in these tests)
  );
  return { svc, repo };
}

describe('AuthService.refresh — deliberate revocation is NOT reuse', () => {
  it('N2: an ejected device retrying does not sign out the session that was kept', async () => {
    const keptToken = 'raw-kept';
    const ejectedToken = 'raw-ejected';
    const { svc, repo } = makeService([
      row({ id: 'sess-current', userId: 'user-a', tokenHash: sha256(keptToken) }),
      row({ id: 'sess-phone', userId: 'user-a', tokenHash: sha256(ejectedToken) }),
    ]);

    // The user signs the phone out from the device list.
    await svc.revokeSession('user-a', 'sess-phone');

    // The phone's client has not noticed yet and retries with the token it
    // still holds — the ordinary aftermath of a revocation.
    await expect(svc.refresh(ejectedToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    // THE POINT: the session the user is sitting in is untouched.
    const current = repo.rows.find((r) => r.id === 'sess-current');
    expect(current?.revokedAt).toBeNull();
    expect(current?.revokedReason).toBeNull();
    // ...and it still works.
    await expect(svc.refresh(keptToken)).resolves.toMatchObject({
      accessToken: expect.any(String),
    });
  });

  it('N2: revoke-others leaves the spared session usable after an ejected device retries', async () => {
    const keptToken = 'raw-kept';
    const laptopToken = 'raw-laptop';
    const { svc, repo } = makeService([
      row({ id: 'sess-current', userId: 'user-a', tokenHash: sha256(keptToken) }),
      row({ id: 'sess-laptop', userId: 'user-a', tokenHash: sha256(laptopToken) }),
    ]);

    const result = await svc.revokeOtherSessions('user-a', 'sess-current');
    expect(result.revokedCount).toBe(1);

    await expect(svc.refresh(laptopToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(repo.rows.find((r) => r.id === 'sess-current')?.revokedAt).toBeNull();
    await expect(svc.refresh(keptToken)).resolves.toMatchObject({
      accessToken: expect.any(String),
    });
  });

  it('N2: signing out one device does not cascade to the other', async () => {
    const aToken = 'raw-a';
    const bToken = 'raw-b';
    const { svc, repo } = makeService([
      row({ id: 'sess-a', userId: 'user-a', tokenHash: sha256(aToken) }),
      row({ id: 'sess-b', userId: 'user-a', tokenHash: sha256(bToken) }),
    ]);

    await svc.logout(bToken);
    await expect(svc.refresh(bToken)).rejects.toBeInstanceOf(UnauthorizedException);

    expect(repo.rows.find((r) => r.id === 'sess-a')?.revokedAt).toBeNull();
  });
});

describe('AuthService.refresh — genuine reuse detection is preserved', () => {
  it('N2: replaying a token already CONSUMED by rotation revokes every session', async () => {
    const stolenToken = 'raw-stolen';
    const otherToken = 'raw-other';
    const { svc, repo } = makeService([
      row({ id: 'sess-victim', userId: 'user-a', tokenHash: sha256(stolenToken) }),
      row({ id: 'sess-other', userId: 'user-a', tokenHash: sha256(otherToken) }),
    ]);

    // Legitimate use: the token is consumed and a successor is issued.
    await svc.refresh(stolenToken);
    const consumed = repo.rows.find((r) => r.id === 'sess-victim');
    expect(consumed?.revokedReason).toBe(RefreshTokenRevocationReason.ROTATED);

    // The thief replays the copy they took. Two parties held one credential.
    await expect(svc.refresh(stolenToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    // THE POINT: reuse detection still nukes the account's live sessions.
    expect(repo.rows.every((r) => r.revokedAt !== null)).toBe(true);
    expect(repo.rows.find((r) => r.id === 'sess-other')?.revokedReason).toBe(
      RefreshTokenRevocationReason.REVOKED_ALL,
    );
  });

  it('N2: a revoked row with NO reason is treated as rotated (fails toward the stronger control)', async () => {
    // Only reachable from a row written by an instance predating the column.
    const legacyToken = 'raw-legacy';
    const liveToken = 'raw-live';
    const { svc, repo } = makeService([
      row({
        id: 'sess-legacy',
        userId: 'user-a',
        tokenHash: sha256(legacyToken),
        revokedAt: new Date(),
        revokedReason: null,
      }),
      row({ id: 'sess-live', userId: 'user-a', tokenHash: sha256(liveToken) }),
    ]);

    await expect(svc.refresh(legacyToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(repo.rows.find((r) => r.id === 'sess-live')?.revokedAt).not.toBeNull();
  });

  it('N2: an account-wide sweep does not launder a consumed row into a deliberate revocation', async () => {
    const stolenToken = 'raw-stolen';
    const { svc, repo } = makeService([
      row({ id: 'sess-victim', userId: 'user-a', tokenHash: sha256(stolenToken) }),
    ]);

    await svc.refresh(stolenToken);
    // A password change sweeps the account AFTER the rotation happened.
    await svc.revokeAllForUser('user-a', 'password-change');

    const consumed = repo.rows.find((r) => r.id === 'sess-victim');
    // The sweep only touches LIVE rows, so the theft evidence survives.
    expect(consumed?.revokedReason).toBe(RefreshTokenRevocationReason.ROTATED);
  });
});

describe('AuthService.buildSession — session origin survives rotation', () => {
  it('N11: chainStartedAt is copied forward so sign-in time needs no ancestor walk', async () => {
    const first = 'raw-first';
    const signedInAt = new Date('2026-07-10T09:00:00.000Z');
    const { svc, repo } = makeService([
      row({
        id: 'sess-origin',
        userId: 'user-a',
        tokenHash: sha256(first),
        createdAt: signedInAt,
        ipAddress: '203.0.113.9',
        userAgent: 'Firefox/140.0',
      }),
    ]);

    await svc.refresh(first);
    const rotated = repo.rows.find((r) => r.id !== 'sess-origin');

    // The successor remembers when the session began, not when it rotated.
    expect(rotated?.chainStartedAt?.toISOString()).toBe(signedInAt.toISOString());
    // A rotation arriving without headers inherits the device we were showing.
    expect(rotated?.userAgent).toBe('Firefox/140.0');
    expect(rotated?.ipAddress).toBe('203.0.113.9');
  });
});
