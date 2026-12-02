import 'reflect-metadata';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import {
  ADMIN_JWT_AUDIENCE,
  isAdminTotpChallenge,
  type AdminSession,
  type AdminTotpChallenge,
} from '@vewport/shared-types';
import { AdminAuthService } from '../admin-auth.service';
import { AdminUser } from '../entities/admin-user.entity';
import { AdminRefreshToken } from '../entities/admin-refresh-token.entity';
import { generateTotpSecret, hashRecoveryCode, totpNow } from '../../auth/totp';
import { SecretCipher } from '../../../common/crypto/secret-cipher.service';

// These specs exercise REAL bcrypt (12 rounds) — the lockout case alone runs
// ~6 bcrypt.compare()s plus seeding. That's well under a second locally but can
// exceed jest's 5s default on a contended CI runner (all workers sharing CPU),
// so the suite flaked there. Give the whole bcrypt-heavy file ample headroom.
jest.setTimeout(20000);

/**
 * AdminAuthService unit tests — the SEPARATE platform-admin identity. Hand-rolled
 * in-memory repository mocks (a NestJS TestingModule + Postgres would dwarf the
 * value of these assertions). The highest-value guarantees pinned here:
 *
 *   1. Disabled until ADMIN_JWT_SECRET is set (503 — ships dark).
 *   2. CRYPTOGRAPHIC ISOLATION: admin access tokens carry aud:'vewport-admin'
 *      and verify ONLY with the admin secret — never the tenant secret.
 *   3. Brute-force lockout, TOTP gating + challenge, single-use recovery codes.
 *   4. Account-management lockout guards (no self-disable / no last-admin disable).
 */

const ADMIN_SECRET = 'a'.repeat(48);
const TENANT_SECRET = 'b'.repeat(48);

/**
 * A REAL, key-configured SecretCipher — the enrollment tests exercise actual
 * TOTP-seed sealing, and activateTotp must decrypt what beginTotpEnrollment
 * sealed. Same construction shim as secret-cipher.spec.ts.
 */
function makeCipher(): SecretCipher {
  return new SecretCipher({
    get: () => 'admin-auth-spec-enc-key-0123456789abcdef',
  } as unknown as ConstructorParameters<typeof SecretCipher>[0]);
}

function makeConfig(secret: string | undefined) {
  const values: Record<string, string | undefined> = {
    ADMIN_JWT_SECRET: secret,
    ADMIN_JWT_EXPIRES_IN: '15m',
    ADMIN_JWT_REFRESH_EXPIRES_IN: '7d',
  };
  return {
    get: (key: string): string | undefined => values[key],
  } as unknown as ConstructorParameters<typeof AdminAuthService>[0];
}

interface MockRepos {
  admins: Map<string, AdminUser>;
  tokens: Map<string, AdminRefreshToken>;
  adminsRepo: ConstructorParameters<typeof AdminAuthService>[1];
  refreshRepo: ConstructorParameters<typeof AdminAuthService>[2];
}

function makeRepos(): MockRepos {
  const admins = new Map<string, AdminUser>();
  const tokens = new Map<string, AdminRefreshToken>();
  let aSeq = 1;
  let tSeq = 1;

  const adminsRepo = {
    create: (o: Partial<AdminUser>): AdminUser => ({ ...o }) as AdminUser,
    save: async (e: AdminUser): Promise<AdminUser> => {
      if (!e.id) e.id = 'admin-' + aSeq++;
      if (!e.createdAt) e.createdAt = new Date();
      e.updatedAt = new Date();
      admins.set(e.id, e);
      return e;
    },
    findOne: async (opts: { where: Partial<AdminUser> }): Promise<AdminUser | null> => {
      const w = opts.where;
      if (w.id) return admins.get(w.id) ?? null;
      if (w.email) return [...admins.values()].find((a) => a.email === w.email) ?? null;
      return null;
    },
    find: async (): Promise<AdminUser[]> => [...admins.values()],
    count: async (opts?: { where?: Partial<AdminUser> }): Promise<number> => {
      const arr = [...admins.values()];
      if (opts?.where && opts.where.isActive !== undefined) {
        return arr.filter((a) => a.isActive === opts.where!.isActive).length;
      }
      return arr.length;
    },
    // The atomic recovery-code consume runs `admins.manager.transaction`, using
    // the two-arg `tx.findOne(Entity, opts)` / `tx.save(Entity, entity)` forms.
    manager: {
      transaction: async (
        cb: (tx: {
          findOne: (
            _e: unknown,
            opts: { where: Partial<AdminUser> },
          ) => Promise<AdminUser | null>;
          save: (_e: unknown, entity: AdminUser) => Promise<AdminUser>;
        }) => Promise<unknown>,
      ): Promise<unknown> =>
        cb({
          findOne: async (_e, opts) =>
            opts.where.id ? (admins.get(opts.where.id) ?? null) : null,
          save: async (_e, entity) => {
            admins.set(entity.id, entity);
            return entity;
          },
        }),
    },
  } as unknown as ConstructorParameters<typeof AdminAuthService>[1];

  const refreshRepo = {
    create: (o: Partial<AdminRefreshToken>): AdminRefreshToken => ({ ...o }) as AdminRefreshToken,
    save: async (e: AdminRefreshToken): Promise<AdminRefreshToken> => {
      if (!e.id) e.id = 'rt-' + tSeq++;
      if (!e.createdAt) e.createdAt = new Date();
      // Real TypeORM nullable columns persist as null, not undefined — mirror
      // that so the service's `revokedAt !== null` check behaves correctly.
      if (e.revokedAt === undefined) e.revokedAt = null;
      if (e.replacedById === undefined) e.replacedById = null;
      tokens.set(e.tokenHash, e);
      return e;
    },
    findOne: async (opts: {
      where: { tokenHash: string };
    }): Promise<AdminRefreshToken | null> => {
      const t = tokens.get(opts.where.tokenHash) ?? null;
      if (t) {
        (t as AdminRefreshToken & { adminUser?: AdminUser }).adminUser = admins.get(
          t.adminUserId,
        ) as AdminUser;
      }
      return t;
    },
    update: async (
      crit: { tokenHash: string },
      patch: Partial<AdminRefreshToken>,
    ): Promise<void> => {
      const t = tokens.get(crit.tokenHash);
      if (t && t.revokedAt === null) Object.assign(t, patch);
    },
    createQueryBuilder: () => {
      let adminUserId: string | null = null;
      let patch: Partial<AdminRefreshToken> = {};
      const qb = {
        update: () => qb,
        set: (p: Partial<AdminRefreshToken>) => {
          patch = p;
          return qb;
        },
        where: (_clause: string, params: { adminUserId: string }) => {
          adminUserId = params.adminUserId;
          return qb;
        },
        andWhere: () => qb,
        execute: async (): Promise<void> => {
          for (const t of tokens.values()) {
            if (t.adminUserId === adminUserId && t.revokedAt === null) {
              Object.assign(t, patch);
            }
          }
        },
      };
      return qb;
    },
    delete: async (): Promise<{ affected: number }> => ({ affected: 0 }),
  } as unknown as ConstructorParameters<typeof AdminAuthService>[2];

  return { admins, tokens, adminsRepo, refreshRepo };
}

async function seedAdmin(
  repos: MockRepos,
  overrides: Partial<AdminUser> & { password?: string } = {},
): Promise<AdminUser> {
  const password = overrides.password ?? 'super-secret-pw-123';
  const passwordHash = await bcrypt.hash(password, 12);
  const admin: AdminUser = {
    id: '',
    email: overrides.email ?? 'fixture-account-3@example.invalid',
    passwordHash,
    displayName: overrides.displayName ?? 'Owner',
    isActive: overrides.isActive ?? true,
    totpSecret: overrides.totpSecret ?? null,
    totpEnabled: overrides.totpEnabled ?? false,
    totpRecoveryCodes: overrides.totpRecoveryCodes ?? null,
    tokenVersion: overrides.tokenVersion ?? 0,
    lastLoginAt: null,
    failedLoginCount: overrides.failedLoginCount ?? 0,
    lockedUntil: overrides.lockedUntil ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as AdminUser;
  return repos.adminsRepo.save(admin);
}

/**
 * Minimal in-memory ioredis stand-in — only the commands the admin 2FA attempt
 * budget + single-use challenge issue: the Lua `INCR`+`EXPIRE` (via `eval`),
 * `SET … EX … NX` (challenge marker), and `DEL` (clear on success).
 */
function makeFakeRedis(): {
  redis: ConstructorParameters<typeof AdminAuthService>[3];
  counters: Map<string, number>;
} {
  const store = new Map<string, string>();
  const counters = new Map<string, number>();
  const fake = {
    eval: async (
      _script: string,
      _numKeys: number,
      key: string,
    ): Promise<number> => {
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return next;
    },
    set: async (key: string, value: string, ...rest: unknown[]): Promise<'OK' | null> => {
      if (rest.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    del: async (key: string): Promise<number> => (store.delete(key) ? 1 : 0),
  };
  return {
    redis: fake as unknown as ConstructorParameters<typeof AdminAuthService>[3],
    counters,
  };
}

function makeService(repos: MockRepos, secret: string | undefined = ADMIN_SECRET) {
  return new AdminAuthService(
    makeConfig(secret),
    repos.adminsRepo,
    repos.refreshRepo,
    makeFakeRedis().redis,
    makeCipher(),
  );
}

describe('AdminAuthService — enablement', () => {
  it('is DISABLED (503) until ADMIN_JWT_SECRET is configured', async () => {
    const repos = makeRepos();
    // Construct directly — passing `undefined` to makeService would trigger its
    // ADMIN_SECRET default param and mask the disabled case.
    const svc = new AdminAuthService(
      makeConfig(undefined),
      repos.adminsRepo,
      repos.refreshRepo,
      makeFakeRedis().redis,
      makeCipher(),
    );
    expect(svc.isEnabled()).toBe(false);
    await expect(svc.login('fixture-account-3@example.invalid', 'whatever')).rejects.toMatchObject({
      status: 503,
    });
  });

  it('is ENABLED once the secret is set', () => {
    expect(makeService(makeRepos()).isEnabled()).toBe(true);
  });
});

describe('AdminAuthService — cryptographic token isolation', () => {
  it('signs access tokens with the ADMIN secret + vewport-admin audience, never the tenant secret', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    await seedAdmin(repos, { password: 'super-secret-pw-123' });

    const res = await svc.login('fixture-account-3@example.invalid', 'super-secret-pw-123');
    expect(isAdminTotpChallenge(res)).toBe(false);
    const session = res as AdminSession;

    // Verifies with the admin secret + the admin audience...
    const decoded = jwt.verify(session.accessToken, ADMIN_SECRET, {
      audience: ADMIN_JWT_AUDIENCE,
    }) as jwt.JwtPayload;
    expect(decoded.sub).toBeTruthy();
    expect(decoded.aud).toBe(ADMIN_JWT_AUDIENCE);

    // ...but NOT with the tenant secret — the two identity spaces never cross.
    expect(() => jwt.verify(session.accessToken, TENANT_SECRET)).toThrow();

    // A fresh admin with no TOTP is forced to enroll.
    expect(session.mustEnrollTotp).toBe(true);
  });
});

describe('AdminAuthService — mandatory TOTP is enforced server-side (scope)', () => {
  it('mints a restricted enroll-scope token pre-TOTP and a full-scope session after activation', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const admin = await seedAdmin(repos, { password: 'super-secret-pw-123' });

    // Pre-TOTP login → the access token is scope:'enroll' (RequireActivatedTotpGuard
    // rejects it on every privileged route).
    const login = (await svc.login(
      'fixture-account-3@example.invalid',
      'super-secret-pw-123',
    )) as AdminSession;
    const pre = jwt.verify(login.accessToken, ADMIN_SECRET, {
      audience: ADMIN_JWT_AUDIENCE,
    }) as jwt.JwtPayload;
    expect(pre.scope).toBe('enroll');
    expect(login.mustEnrollTotp).toBe(true);

    // Enroll + activate → activation returns a fresh FULL session.
    const enrollment = await svc.beginTotpEnrollment(admin.id);
    const session = await svc.activateTotp(admin.id, totpNow(enrollment.secret));
    expect(session.mustEnrollTotp).toBe(false);
    const post = jwt.verify(session.accessToken, ADMIN_SECRET, {
      audience: ADMIN_JWT_AUDIENCE,
    }) as jwt.JwtPayload;
    expect(post.scope).toBe('full');
  });
});

describe('AdminAuthService — login, lockout, TOTP', () => {
  it('returns a uniform 401 for an unknown email', async () => {
    const svc = makeService(makeRepos());
    await expect(svc.login('fixture-account-4@example.invalid', 'x')).rejects.toMatchObject({
      status: 401,
    });
  });

  it('locks the account after 5 consecutive failed passwords', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const admin = await seedAdmin(repos, { password: 'correct-password-123' });

    for (let i = 0; i < 5; i += 1) {
      await expect(svc.login(admin.email, 'wrong')).rejects.toMatchObject({ status: 401 });
    }
    // Now locked — even the CORRECT password is refused while the lock holds.
    await expect(svc.login(admin.email, 'correct-password-123')).rejects.toMatchObject({
      status: 401,
    });
    expect(repos.admins.get(admin.id)!.lockedUntil).toBeInstanceOf(Date);
  });

  it('issues a TOTP challenge (no tokens) when 2FA is armed, and completes it with a valid code', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const secret = generateTotpSecret();
    await seedAdmin(repos, {
      password: 'correct-password-123',
      totpEnabled: true,
      totpSecret: secret,
    });

    const challenge = (await svc.login('fixture-account-3@example.invalid', 'correct-password-123')) as AdminTotpChallenge;
    expect(isAdminTotpChallenge(challenge)).toBe(true);
    expect(challenge.challengeToken).toBeTruthy();

    await expect(
      svc.completeTotpChallenge(challenge.challengeToken, '000000'),
    ).rejects.toMatchObject({ status: 401 });

    const session = await svc.completeTotpChallenge(challenge.challengeToken, totpNow(secret));
    expect(session.accessToken).toBeTruthy();
    expect(session.mustEnrollTotp).toBe(false);
  });

  it('consumes a one-time recovery code exactly once', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const secret = generateTotpSecret();
    await seedAdmin(repos, {
      password: 'correct-password-123',
      totpEnabled: true,
      totpSecret: secret,
      totpRecoveryCodes: [{ hash: hashRecoveryCode('abcde-12345'), usedAt: null }],
    });

    const c1 = (await svc.login('fixture-account-3@example.invalid', 'correct-password-123')) as AdminTotpChallenge;
    const session = await svc.completeTotpRecovery(c1.challengeToken, 'abcde-12345');
    expect(session.accessToken).toBeTruthy();

    // A second use of the same code is rejected.
    const c2 = (await svc.login('fixture-account-3@example.invalid', 'correct-password-123')) as AdminTotpChallenge;
    await expect(
      svc.completeTotpRecovery(c2.challengeToken, 'abcde-12345'),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('bounds 2FA guessing with a per-admin attempt budget (6th wrong code → 429)', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const secret = generateTotpSecret();
    await seedAdmin(repos, {
      password: 'correct-password-123',
      totpEnabled: true,
      totpSecret: secret,
    });

    const challenge = (await svc.login(
      'fixture-account-3@example.invalid',
      'correct-password-123',
    )) as AdminTotpChallenge;

    // A wrong code does not consume the challenge (consume is after verify), so
    // the same challenge can be re-presented — which is exactly the brute-force
    // shape the budget must bound. Five wrong codes are refused on the CODE...
    for (let i = 0; i < 5; i += 1) {
      await expect(
        svc.completeTotpChallenge(challenge.challengeToken, '000000'),
      ).rejects.toMatchObject({ status: 401 });
    }
    // ...the sixth is refused on the BUDGET before the code is even checked.
    await expect(
      svc.completeTotpChallenge(challenge.challengeToken, '000000'),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('makes the challenge single-use: a replay after success is rejected', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const secret = generateTotpSecret();
    await seedAdmin(repos, {
      password: 'correct-password-123',
      totpEnabled: true,
      totpSecret: secret,
    });

    const challenge = (await svc.login(
      'fixture-account-3@example.invalid',
      'correct-password-123',
    )) as AdminTotpChallenge;

    // First completion succeeds and spends the challenge's jti.
    const session = await svc.completeTotpChallenge(
      challenge.challengeToken,
      totpNow(secret),
    );
    expect(session.accessToken).toBeTruthy();

    // Replaying the SAME challenge token — even with a valid code — is refused,
    // so one captured challenge cannot mint a second admin session.
    await expect(
      svc.completeTotpChallenge(challenge.challengeToken, totpNow(secret)),
    ).rejects.toMatchObject({ status: 401 });
  });
});

describe('AdminAuthService — refresh rotation + reuse detection', () => {
  it('rotates the refresh token and revokes everything on reuse of a spent token', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    await seedAdmin(repos, { password: 'correct-password-123' });

    const first = (await svc.login('fixture-account-3@example.invalid', 'correct-password-123')) as AdminSession;
    const second = await svc.refresh(first.refreshToken);
    expect(second.accessToken).toBeTruthy();

    // Re-using the now-rotated first token is detected and rejected...
    await expect(svc.refresh(first.refreshToken)).rejects.toMatchObject({ status: 401 });
    // ...and it cascades: the legitimately-rotated token is also revoked.
    await expect(svc.refresh(second.refreshToken)).rejects.toMatchObject({ status: 401 });
  });
});

describe('AdminAuthService — account management guards', () => {
  it('refuses to disable your own account', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const a = await seedAdmin(repos, { email: 'fixture-account-5@example.invalid' });
    await seedAdmin(repos, { email: 'fixture-account-6@example.invalid' });
    await expect(svc.setAccountActive(a.id, a.id, false)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('refuses to disable the last active admin', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const only = await seedAdmin(repos, { email: 'fixture-account-7@example.invalid' });
    const other = await seedAdmin(repos, { email: 'fixture-account-8@example.invalid' });
    // disabling `other` is allowed (two active)...
    await svc.setAccountActive(only.id, other.id, false);
    // ...but now `only` is the last active — disabling it is refused.
    const third = await seedAdmin(repos, { email: 'fixture-account-9@example.invalid', isActive: false });
    await expect(svc.setAccountActive(third.id, only.id, false)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('bumps tokenVersion (invalidating live tokens) when disabling an admin', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const actor = await seedAdmin(repos, { email: 'fixture-account-10@example.invalid' });
    const target = await seedAdmin(repos, { email: 'fixture-account-11@example.invalid', tokenVersion: 0 });
    await svc.setAccountActive(actor.id, target.id, false);
    expect(repos.admins.get(target.id)!.tokenVersion).toBe(1);
    expect(repos.admins.get(target.id)!.isActive).toBe(false);
  });
});

describe('AdminAuthService — TOTP seed sealed at rest (ADR 164)', () => {
  it('persists enrollment as a v1: envelope — never the plaintext seed — and the sealed row still activates + completes 2FA login', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    const admin = await seedAdmin(repos, { password: 'correct-password-123' });

    const enrollment = await svc.beginTotpEnrollment(admin.id);
    const stored = repos.admins.get(admin.id)!.totpSecret!;
    expect(stored.startsWith('v1:')).toBe(true);
    expect(stored).not.toContain(enrollment.secret);
    // The one-time response still carries the plaintext for the QR.
    expect(enrollment.otpauthUri).toContain(enrollment.secret);

    // Activation verifies the code against the SEALED row.
    await svc.activateTotp(admin.id, totpNow(enrollment.secret));

    // And a full 2FA login round-trips through the sealed row too.
    const challenge = (await svc.login(
      'fixture-account-3@example.invalid',
      'correct-password-123',
    )) as AdminTotpChallenge;
    expect(isAdminTotpChallenge(challenge)).toBe(true);
    const session = await svc.completeTotpChallenge(
      challenge.challengeToken,
      totpNow(enrollment.secret),
    );
    expect(session.accessToken).toBeTruthy();
  });

  it('fails CLOSED on enrollment when the cipher has no key: 503 and no seed is persisted', async () => {
    const repos = makeRepos();
    const svc = new AdminAuthService(
      makeConfig(ADMIN_SECRET),
      repos.adminsRepo,
      repos.refreshRepo,
      makeFakeRedis().redis,
      new SecretCipher({
        get: () => undefined,
      } as unknown as ConstructorParameters<typeof SecretCipher>[0]),
    );
    const admin = await seedAdmin(repos, { password: 'correct-password-123' });

    await expect(svc.beginTotpEnrollment(admin.id)).rejects.toMatchObject({
      status: 503,
    });
    // Nothing was stored — a keyless box never persists a plaintext seed.
    expect(repos.admins.get(admin.id)!.totpSecret).toBeNull();
  });

  it('keeps a LEGACY plaintext row verifying even when the cipher has no key', async () => {
    const repos = makeRepos();
    const svc = new AdminAuthService(
      makeConfig(ADMIN_SECRET),
      repos.adminsRepo,
      repos.refreshRepo,
      makeFakeRedis().redis,
      new SecretCipher({
        get: () => undefined,
      } as unknown as ConstructorParameters<typeof SecretCipher>[0]),
    );
    const secret = generateTotpSecret();
    await seedAdmin(repos, {
      password: 'correct-password-123',
      totpEnabled: true,
      totpSecret: secret, // pre-backfill plaintext row
    });

    const challenge = (await svc.login(
      'fixture-account-3@example.invalid',
      'correct-password-123',
    )) as AdminTotpChallenge;
    const session = await svc.completeTotpChallenge(
      challenge.challengeToken,
      totpNow(secret),
    );
    expect(session.accessToken).toBeTruthy();
  });

  it('treats a TAMPERED v1: row as an incorrect code (401) — never a 500', async () => {
    const repos = makeRepos();
    const svc = makeService(repos);
    await seedAdmin(repos, {
      password: 'correct-password-123',
      totpEnabled: true,
      // Sealed-looking but undecryptable garbage.
      totpSecret: 'v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:CCCC',
    });

    const challenge = (await svc.login(
      'fixture-account-3@example.invalid',
      'correct-password-123',
    )) as AdminTotpChallenge;
    await expect(
      svc.completeTotpChallenge(challenge.challengeToken, '123456'),
    ).rejects.toMatchObject({ status: 401 });
  });
});
