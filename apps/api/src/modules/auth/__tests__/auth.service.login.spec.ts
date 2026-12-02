import { UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { AuthService } from '../auth.service';
import type { LoginDto } from '../dto/login.dto';
import { makeFakeRedis } from './fake-redis';

/**
 * Covers the login-time lockout gates: a globally-banned (disabled) account is
 * refused tokens BEFORE any session is minted, sitting next to the existing
 * deleted-account guard. Only the early password/lockout branch is exercised,
 * so the harness stubs `users.findByEmail` + the config the constructor reads
 * (the success path mints tokens through the DB and is covered elsewhere).
 */
describe('AuthService.login — disabled-account lockout', () => {
  function makeSvc(user: Record<string, unknown> | null): {
    svc: AuthService;
    users: { findByEmail: jest.Mock; updateLastLogin: jest.Mock };
  } {
    const users = {
      findByEmail: jest.fn(async () => user),
      updateLastLogin: jest.fn(async () => undefined),
    };
    const config = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'JWT_SECRET':
            return 'test-secret';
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
      users as never, // users
      {} as never, // orgs
      {} as never, // mail
      {} as never, // refreshRepo
      {} as never, // members
      {} as never, // referrals
      {} as never, // oauthIdentities
      {} as never, // sites
      {} as never, // loginAlerts
      {} as never, // passwordHistory
      makeFakeRedis().redis, // redis (2FA attempt budget / challenge single-use)
      {} as never, // secretCipher (no sealed TOTP rows in these tests)
    );
    return { svc, users };
  }

  const dto: LoginDto = {
    email: 'banned@example.com',
    password: 'correct-horse',
  } as LoginDto;

  it('refuses a globally-banned (disabled) user even with the correct password', async () => {
    const passwordHash = await bcrypt.hash(dto.password, 4);
    const { svc } = makeSvc({
      id: 'user-1',
      email: 'banned@example.com',
      passwordHash,
      deletedAt: null,
      disabledAt: new Date(),
      totpEnabled: false,
      totpSecret: null,
    });

    await expect(svc.login(dto)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('does not reach the disabled gate when the password is wrong', async () => {
    const passwordHash = await bcrypt.hash('a-different-password', 4);
    const { svc, users } = makeSvc({
      id: 'user-1',
      email: 'banned@example.com',
      passwordHash,
      deletedAt: null,
      disabledAt: new Date(),
      totpEnabled: false,
      totpSecret: null,
    });

    await expect(svc.login(dto)).rejects.toBeInstanceOf(UnauthorizedException);
    // It never advanced to a successful session (no last-login stamp).
    expect(users.updateLastLogin).not.toHaveBeenCalled();
  });
});
