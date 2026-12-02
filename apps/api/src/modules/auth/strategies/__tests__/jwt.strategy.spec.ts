import 'reflect-metadata';
import { UnauthorizedException } from '@nestjs/common';
import { SystemRole } from '@vewport/shared-types';
import type { JWTPayload } from '@vewport/shared-types';
import { JwtStrategy } from '../jwt.strategy';
import type { UsersService } from '../../../users/users.service';

/**
 * Covers the JwtStrategy validate() gates: deleted-account lockout and the
 * session-generation (token_version) revocation that makes a password reset /
 * 2FA-disable invalidate outstanding access tokens immediately.
 *
 * The strategy reads through `UsersService.findByIdForAuth` (auth-pair cache,
 * SECURITY.md I-32) — the mock stands in for BOTH its sources (cache hit and
 * DB fallthrough), because the decision logic below must be source-agnostic.
 */
describe('JwtStrategy.validate', () => {
  function makeStrategy(user: Record<string, unknown> | null): JwtStrategy {
    const users = {
      findByIdForAuth: jest.fn(async () => {
        if (!user) throw new Error('not found');
        return user;
      }),
    } as unknown as UsersService;
    const config = {
      get: jest.fn(() => 'a'.repeat(40)),
    } as unknown as ConstructorParameters<typeof JwtStrategy>[0];
    return new JwtStrategy(config, users);
  }

  function payload(overrides: Partial<JWTPayload> = {}): JWTPayload {
    return {
      sub: 'user-1',
      email: 'u@example.com',
      systemRole: SystemRole.USER,
      tokenVersion: 0,
      iat: 0,
      exp: 0,
      ...overrides,
    };
  }

  const liveUser = {
    id: 'user-1',
    email: 'u@example.com',
    systemRole: SystemRole.USER,
    deletedAt: null,
    tokenVersion: 0,
  };

  it('accepts a token whose generation matches the user', async () => {
    const strat = makeStrategy(liveUser);
    await expect(strat.validate(payload({ tokenVersion: 0 }))).resolves.toEqual({
      id: 'user-1',
      email: 'u@example.com',
      systemRole: SystemRole.USER,
    });
  });

  it('rejects a token minted under an older generation (post password-reset / 2FA-disable)', async () => {
    const strat = makeStrategy({ ...liveUser, tokenVersion: 1 });
    await expect(strat.validate(payload({ tokenVersion: 0 }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('treats a legacy token with no generation claim as generation 0 (no mass logout)', async () => {
    const strat = makeStrategy({ ...liveUser, tokenVersion: 0 });
    const legacy = payload();
    delete (legacy as { tokenVersion?: number }).tokenVersion;
    await expect(strat.validate(legacy)).resolves.toMatchObject({ id: 'user-1' });
  });

  it('locks out a deleted (anonymised) account even with a current generation', async () => {
    const strat = makeStrategy({ ...liveUser, deletedAt: new Date() });
    await expect(strat.validate(payload())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('locks out a globally-banned (disabled) account even with a current generation', async () => {
    const strat = makeStrategy({ ...liveUser, disabledAt: new Date() });
    await expect(strat.validate(payload())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  /**
   * P0 regression (2026-07-19) — 2FA bypass via token-type confusion.
   *
   * The pre-2FA challenge was signed with `JWT_SECRET`, carried no `aud`, and
   * carried no `tokenVersion` (which this strategy coerces to 0 — matching every
   * user who has never reset a password). Nothing inspected `purpose`, so the
   * token proving only "password known, second factor NOT proven" authenticated
   * every JwtAuthGuard route, including `DELETE /auth/2fa`.
   *
   * Key separation (AuthService.totpChallengeSecret) is the primary fix and makes
   * such a token fail signature verification before reaching validate(). These
   * cases pin the SECOND layer, which must fail closed on its own.
   */
  describe('purpose-scoped tokens cannot authenticate a request', () => {
    it('rejects a pre-2FA TOTP challenge payload even when every other gate passes', async () => {
      const strat = makeStrategy(liveUser);
      await expect(
        strat.validate(payload({ purpose: 'totp' })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects a challenge payload carrying no generation claim (the exact live shape)', async () => {
      const strat = makeStrategy(liveUser);
      const challenge = payload({ purpose: 'totp' });
      delete (challenge as { tokenVersion?: number }).tokenVersion;
      await expect(strat.validate(challenge)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('fails closed on an UNKNOWN purpose, not just the known one', async () => {
      const strat = makeStrategy(liveUser);
      await expect(
        strat.validate(payload({ purpose: 'some-future-step-token' })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('still accepts a genuine session token, which carries no purpose claim', async () => {
      const strat = makeStrategy(liveUser);
      await expect(strat.validate(payload())).resolves.toMatchObject({
        id: 'user-1',
      });
    });
  });
});
