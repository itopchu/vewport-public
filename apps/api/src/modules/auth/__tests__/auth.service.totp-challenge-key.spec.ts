import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import { AuthService } from '../auth.service';
import type { LoginDto } from '../dto/login.dto';
import { makeFakeRedis } from './fake-redis';

/**
 * P0 regression (2026-07-19) — complete 2FA bypass via token-type confusion.
 *
 * `issueTotpChallenge` signed the pre-2FA challenge with `JWT_SECRET` — the same
 * key as a real session access token — and set no `aud`. `JwtStrategy.validate`
 * never inspected `purpose`, and the challenge carries no `tokenVersion`, which
 * that strategy coerces to 0 (matching every user who has never reset a
 * password). The token that proves ONLY "password known, second factor NOT yet
 * proven" therefore satisfied `JwtAuthGuard` on every authenticated route —
 * including `DELETE /auth/2fa`, which disables the second factor outright.
 *
 * The fix separates the keys: the challenge is signed with a key derived from
 * `JWT_SECRET` under a domain-separation label, so it is not verifiable by the
 * strategy at all. These tests assert that non-interchangeability directly
 * against the token the login path really hands out.
 *
 * The complementary second layer (JwtStrategy rejecting any `purpose` claim) is
 * covered in strategies/__tests__/jwt.strategy.spec.ts.
 */
describe('AuthService — pre-2FA challenge key separation', () => {
  const JWT_SECRET = 'test-secret';

  function makeSvc(user: Record<string, unknown>): AuthService {
    const users = {
      findByEmail: jest.fn(async () => user),
      findById: jest.fn(async () => user),
      updateLastLogin: jest.fn(async () => undefined),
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
    return new AuthService(
      config as never, // config
      {} as never, // dataSource
      users as never, // users
      {} as never, // orgs
      {} as never, // mail
      {} as never, // refreshRepo
      {} as never, // members
      {} as never, // referrals
      {} as never, // oauthIdentities
      {} as never, // sites
      { scheduleAlert: jest.fn() } as never, // loginAlerts
      {} as never, // passwordHistory
      makeFakeRedis().redis, // redis (2FA attempt budget / challenge single-use)
      {} as never, // secretCipher (stored secrets here are legacy plaintext)
    );
  }

  const dto: LoginDto = {
    email: '2fa@example.com',
    password: 'correct-horse',
  } as LoginDto;

  /**
   * Drive the real login path for a 2FA-enabled account so the assertions run
   * against the token users are actually issued, not a hand-rolled imitation.
   */
  async function issueChallengeToken(): Promise<string> {
    const passwordHash = await bcrypt.hash(dto.password, 4);
    const svc = makeSvc({
      id: 'user-1',
      email: dto.email,
      passwordHash,
      deletedAt: null,
      disabledAt: null,
      totpEnabled: true,
      totpSecret: 'JBSWY3DPEHPK3PXP',
      tokenVersion: 0,
    });
    const result = await svc.login(dto);
    if (!('totpRequired' in result) || !result.totpRequired) {
      throw new Error('expected login to return a 2FA challenge');
    }
    return result.challengeToken;
  }

  it('does not sign the challenge with JWT_SECRET, so JwtStrategy cannot verify it', async () => {
    const challengeToken = await issueChallengeToken();
    // This is the bypass, expressed exactly: JwtStrategy verifies with
    // JWT_SECRET, so if this succeeds the challenge authenticates the API.
    expect(() => jwt.verify(challengeToken, JWT_SECRET)).toThrow();
  });

  it('still marks the challenge with purpose=totp for the defence-in-depth check', async () => {
    const challengeToken = await issueChallengeToken();
    const decoded = jwt.decode(challengeToken) as { purpose?: string } | null;
    expect(decoded?.purpose).toBe('totp');
  });

  it('accepts its own challenge back on the 2FA-verify path (key separation is not a lockout)', async () => {
    const challengeToken = await issueChallengeToken();
    // The challenge must remain usable by the flow it belongs to — a fix that
    // broke 2FA login would pass the two assertions above and still be wrong.
    await expect(
      makeSvc({
        id: 'user-1',
        email: dto.email,
        totpEnabled: true,
        totpSecret: 'JBSWY3DPEHPK3PXP',
      }).completeTotpChallenge(challengeToken, '000000'),
      // The EXACT wrong-code message, not a loose /code|two-factor/ that would
      // also pass on "Two-factor challenge is invalid or expired" (token
      // rejected — a lockout regression) or "Too many two-factor attempts". The
      // whole point is that the challenge was ACCEPTED and only the 6-digit code
      // failed, so the assertion must exclude the token-rejection path.
    ).rejects.toThrow('Incorrect authentication code');
  });
});
