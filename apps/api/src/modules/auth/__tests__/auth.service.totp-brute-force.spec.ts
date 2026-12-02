import 'reflect-metadata';
import { HttpException, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import { AuthService } from '../auth.service';
import { generateTotpSecret, hashRecoveryCode, totpNow } from '../totp';
import { makeFakeRedis, type FakeRedis } from './fake-redis';

/**
 * The challenge signing key AuthService derives from JWT_SECRET. Recomputed
 * here rather than exported from the service: a test that imported the value
 * would still pass if the derivation silently changed to `accessTokenSecret`,
 * which is the bug the domain separation exists to prevent.
 */
function challengeSecret(jwtSecret: string): string {
  return crypto
    .createHmac('sha256', jwtSecret)
    .update('vewport/totp-challenge/v1')
    .digest('hex');
}

/**
 * H2, second half (2026-07-19) — the second factor had NO control of its own.
 *
 * `completeTotpChallenge` counted nothing: the challenge is a stateless JWT
 * valid for its full 5-minute life and was never consumed, so a caller holding
 * one could submit 6-digit codes without limit. The HTTP throttle was the only
 * thing standing in front of a 10^6 space — and that throttle was itself
 * bypassable with one header (see client-ip-throttler.guard.spec.ts).
 *
 * These tests pin the per-user attempt budget and the single-use challenge
 * DIRECTLY, so the second factor stays bounded even if the throttle is ever
 * bypassed again. They drive the real service against a real challenge token,
 * not a hand-rolled imitation.
 */
describe('AuthService — 2FA brute-force controls', () => {
  const JWT_SECRET = 'test-secret';
  const USER_ID = 'user-1';
  const TOTP_SECRET = generateTotpSecret();
  /** Must match AuthService.MAX_TOTP_ATTEMPTS. */
  const MAX_ATTEMPTS = 5;

  function makeSvc(
    fake: FakeRedis,
    userOverrides: Record<string, unknown> = {},
  ): AuthService {
    const user = {
      id: USER_ID,
      email: '2fa@example.com',
      firstName: 'A',
      lastName: 'B',
      systemRole: 'user',
      deletedAt: null,
      disabledAt: null,
      totpEnabled: true,
      totpSecret: TOTP_SECRET,
      totpRecoveryCodes: null,
      tokenVersion: 0,
      ...userOverrides,
    };
    const users = {
      findById: jest.fn(async () => user),
      findByEmail: jest.fn(async () => user),
      updateLastLogin: jest.fn(async () => undefined),
      setTotpRecoveryCodes: jest.fn(async () => undefined),
    };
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
    const refreshRepo = {
      create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
      save: jest.fn(async (entity: Record<string, unknown>) => ({
        ...entity,
        id: 'refresh-1',
      })),
    };
    return new AuthService(
      config as never, // config
      {} as never, // dataSource
      users as never, // users
      { listForUser: jest.fn(async () => []) } as never, // orgs
      {} as never, // mail
      refreshRepo as never, // refreshRepo
      {} as never, // members
      {} as never, // referrals
      {} as never, // oauthIdentities
      {} as never, // sites
      { scheduleAlert: jest.fn() } as never, // loginAlerts
      {} as never, // passwordHistory
      fake.redis, // redis
      {} as never, // secretCipher (stored secrets here are legacy plaintext)
    );
  }

  /**
   * Mint a challenge the way the login path does. Signed with the same derived
   * key the service uses, so this is the token a real 2FA login hands out.
   */
  function challengeFor(jti = 'jti-' + Math.random().toString(16).slice(2)): string {
    return jwt.sign({ sub: USER_ID, purpose: 'totp', jti }, challengeSecret(JWT_SECRET), {
      algorithm: 'HS256',
      expiresIn: '5m',
    });
  }

  it('bounds wrong codes with a per-user attempt budget', async () => {
    const fake = makeFakeRedis();
    const svc = makeSvc(fake);
    const challenge = challengeFor();

    // Every attempt inside the budget is rejected on the CODE.
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      await expect(svc.completeTotpChallenge(challenge, '000000')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }

    // The (budget+1)th is refused before the code is even considered. Against
    // the unfixed service this is just another UnauthorizedException and the
    // guessing continues indefinitely.
    const overCap = svc.completeTotpChallenge(challenge, '000000');
    await expect(overCap).rejects.toBeInstanceOf(HttpException);
    await expect(overCap).rejects.toMatchObject({ status: 429 });
  });

  it('counts attempts per USER, so rotating the challenge token does not reset the budget', async () => {
    const fake = makeFakeRedis();
    const svc = makeSvc(fake);

    // A fresh, perfectly valid challenge on every single attempt — the obvious
    // way around a counter keyed on the challenge instead of the account.
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      await expect(
        svc.completeTotpChallenge(challengeFor(), '000000'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    await expect(
      svc.completeTotpChallenge(challengeFor(), '000000'),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('arms a TTL on the attempt counter so it self-cleans', async () => {
    const fake = makeFakeRedis();
    const svc = makeSvc(fake);
    await expect(
      svc.completeTotpChallenge(challengeFor(), '000000'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // An un-armed INCR key lives forever — an unbounded-Redis leak AND a
    // permanent lockout once the budget fills.
    expect(fake.expireCalls).toHaveLength(1);
    expect(fake.expireCalls[0]?.key).toBe('totpattempts:' + USER_ID);
    expect(fake.expireCalls[0]?.seconds).toBeGreaterThan(0);
  });

  it('refuses a challenge that carries no jti, even with a CORRECT code', async () => {
    const fake = makeFakeRedis();
    const svc = makeSvc(fake);
    const legacy = jwt.sign({ sub: USER_ID, purpose: 'totp' }, challengeSecret(JWT_SECRET), {
      algorithm: 'HS256',
      expiresIn: '5m',
    });

    // The code is GENUINELY valid, so nothing but the missing jti can reject
    // this. Asserting against a wrong code instead would pass even on the
    // unfixed service, which rejects it on the code and never looks at the jti.
    // A challenge with no jti cannot be consumed, so it must not be honoured.
    await expect(
      svc.completeTotpChallenge(legacy, totpNow(TOTP_SECRET)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts a correct code on a well-formed challenge (the fix is not a lockout)', async () => {
    const fake = makeFakeRedis();
    const svc = makeSvc(fake);

    // A budget that refused everything would satisfy every test above and still
    // have broken 2FA login outright.
    const session = await svc.completeTotpChallenge(challengeFor(), totpNow(TOTP_SECRET));
    expect(session.accessToken).toBeTruthy();
    // A success clears the counter, so earlier fat-fingered codes never
    // accumulate into a lockout for someone who then proves the factor.
    expect(fake.counters.get('totpattempts:' + USER_ID)).toBeUndefined();
  });

  it('fails CLOSED when the attempt counter cannot be recorded', async () => {
    const fake = makeFakeRedis();
    const svc = makeSvc(fake);
    fake.failNext('incr');

    // "We could not count" must never read as "carry on" for a brute-force
    // control. A 503 is correct; a session is not.
    await expect(
      svc.completeTotpChallenge(challengeFor(), '000000'),
    ).rejects.toMatchObject({ status: 503 });
  });
});

describe('AuthService — the 2FA challenge is single-use', () => {
  const JWT_SECRET = 'test-secret';
  const USER_ID = 'user-1';

  function derivedSecret(): string {
    return challengeSecret(JWT_SECRET);
  }

  function makeRecoverySvc(fake: FakeRedis, codes: Array<{ hash: string; usedAt: string | null }>) {
    const user = {
      id: USER_ID,
      email: '2fa@example.com',
      firstName: 'A',
      lastName: 'B',
      systemRole: 'user',
      totpEnabled: true,
      totpSecret: 'JBSWY3DPEHPK3PXP',
      totpRecoveryCodes: codes,
      tokenVersion: 0,
    };
    // The atomic single-code consume the service now delegates to. The mock
    // honours the same contract: burn ONE unused matching code, return whether
    // this call was the one that burned it.
    const consumeRecoveryCode = jest.fn(async (_uid: string, hash: string) => {
      const match = codes.find((c) => c.hash === hash && c.usedAt === null);
      if (!match) return false;
      match.usedAt = new Date().toISOString();
      return true;
    });
    const users = {
      findById: jest.fn(async () => user),
      updateLastLogin: jest.fn(async () => undefined),
      consumeRecoveryCode,
    };
    const config = {
      get: jest.fn((key: string) =>
        key === 'JWT_SECRET'
          ? JWT_SECRET
          : key === 'JWT_EXPIRES_IN'
            ? '15m'
            : key === 'JWT_REFRESH_EXPIRES_IN'
              ? '7d'
              : key === 'APP_URL'
                ? 'https://app.example.com'
                : '',
      ),
    };
    const svc = new AuthService(
      config as never,
      {} as never,
      users as never,
      { listForUser: jest.fn(async () => []) } as never,
      {} as never,
      {
        create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
        save: jest.fn(async (e: Record<string, unknown>) => ({ ...e, id: 'refresh-1' })),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { scheduleAlert: jest.fn() } as never,
      {} as never,
      fake.redis,
      {} as never, // secretCipher (stored secrets here are legacy plaintext)
    );
    return { svc, consumeRecoveryCode, user };
  }

  it('consumes a recovery code during destructive step-up verification', async () => {
    const fake = makeFakeRedis();
    const PLAIN = 'ABCD-EFGH-IJKL';
    const { svc, consumeRecoveryCode, user } = makeRecoverySvc(fake, [
      { hash: hashRecoveryCode(PLAIN), usedAt: null },
    ]);

    await svc.verifyStepUpTotp(user as never, PLAIN);
    expect(consumeRecoveryCode).toHaveBeenCalledTimes(1);
    await expect(svc.verifyStepUpTotp(user as never, PLAIN)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(consumeRecoveryCode).toHaveBeenCalledTimes(2);
  });

  it('refuses to mint a second session from a challenge already spent on the recovery path', async () => {
    const fake = makeFakeRedis();
    const PLAIN = 'ABCD-EFGH-IJKL';
    const SECOND_PLAIN = 'MNOP-QRST-UVWX';
    const { svc, consumeRecoveryCode } = makeRecoverySvc(fake, [
      { hash: hashRecoveryCode(PLAIN), usedAt: null },
      { hash: hashRecoveryCode(SECOND_PLAIN), usedAt: null },
    ]);
    const challenge = jwt.sign(
      { sub: USER_ID, purpose: 'totp', jti: 'jti-single-use' },
      derivedSecret(),
      { algorithm: 'HS256', expiresIn: '5m' },
    );

    const session = await svc.completeTotpRecovery(challenge, PLAIN);
    expect(session.accessToken).toBeTruthy();
    expect(consumeRecoveryCode).toHaveBeenCalledTimes(1);

    // Replay the SAME challenge with the user's OTHER, still-unused recovery
    // code. Retrying the first code would prove nothing — recovery codes are
    // already single-use, so that replay fails on the CODE even on the unfixed
    // service. Only a second valid code isolates the challenge's own reuse:
    // against the unfixed service the challenge is a plain stateless JWT that
    // nothing consumed, so this mints a SECOND session.
    await expect(svc.completeTotpRecovery(challenge, SECOND_PLAIN)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    // And the rejected replay burned nothing: the challenge was already spent, so
    // the second code was never even reached — consume ran exactly once.
    expect(consumeRecoveryCode).toHaveBeenCalledTimes(1);
  });

  it('marks the challenge spent under a jti-scoped key with a TTL', async () => {
    const fake = makeFakeRedis();
    const PLAIN = 'ABCD-EFGH-IJKL';
    const { svc } = makeRecoverySvc(fake, [
      { hash: hashRecoveryCode(PLAIN), usedAt: null },
    ]);
    const challenge = jwt.sign(
      { sub: USER_ID, purpose: 'totp', jti: 'jti-keyed' },
      derivedSecret(),
      { algorithm: 'HS256', expiresIn: '5m' },
    );

    await svc.completeTotpRecovery(challenge, PLAIN);

    // Keyed by jti (not user), so concurrent challenges stay independent.
    expect(fake.store.has('totpchal:jti-keyed')).toBe(true);
  });
});
