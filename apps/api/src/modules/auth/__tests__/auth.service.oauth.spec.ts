import { UnauthorizedException } from '@nestjs/common';
import { AuthService, type OAuthUserInput } from '../auth.service';
import { makeFakeRedis } from './fake-redis';

/**
 * R-002 — federated sign-in identity binding.
 *
 * Part 1 (gate): merging onto an existing local account by email is allowed
 * only when the provider VERIFIED the address — an IdP that asserts an
 * arbitrary unverified email (GitHub public profile, Microsoft personal MSA)
 * must NOT be able to take over a pre-existing account.
 *
 * Part 2 (binding): a provider's stable subject id is bound in
 * `oauth_identities` so a returning user is matched by (provider, subject),
 * never by a mutable/unverified email. Only the lookup/merge branches are
 * exercised here, so the harness stubs `users` + `oauthIdentities` + the
 * config the constructor reads (the create path hits the DB transaction and is
 * covered by integration tests).
 */
describe('AuthService.findOrCreateOAuthUser — identity binding + verified-merge gate (R-002)', () => {
  /**
   * An ESTABLISHED, mailbox-proven account: it registered, verified its email,
   * and chose its own password. R-002 is about whether an unverified PROVIDER
   * claim can merge onto it, so the row itself has to be one that merging is
   * otherwise allowed for — the P0 pre-emption gate added 2026-07-19 refuses
   * rows carrying a password that was never confirmed against the mailbox
   * (see `auth.service.account-preemption.spec.ts`), and would mask this gate
   * entirely if the fixture left those fields unset.
   */
  const EXISTING = {
    id: 'user-1',
    email: 'victim@example.com',
    systemRole: 'user',
    mustSetPassword: false,
    emailVerified: true,
    passwordSetAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  function makeSvc(
    existing: typeof EXISTING | null,
    identity: { userId: string } | null = null,
  ): {
    svc: AuthService;
    users: { findByEmail: jest.Mock; findById: jest.Mock; updateLastLogin: jest.Mock };
    oauthIdentities: { findOne: jest.Mock; insert: jest.Mock };
  } {
    const users = {
      findByEmail: jest.fn(async () => existing),
      findById: jest.fn(async () => existing),
      updateLastLogin: jest.fn(async () => undefined),
    };
    const oauthIdentities = {
      findOne: jest.fn(async () => identity),
      insert: jest.fn(async () => ({})),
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
      oauthIdentities as never, // oauthIdentities
      {} as never, // sites
      {} as never, // loginAlerts
      {} as never, // passwordHistory
      makeFakeRedis().redis, // redis (2FA attempt budget / challenge single-use)
      {} as never, // secretCipher (no sealed TOTP rows in these tests)
    );
    return { svc, users, oauthIdentities };
  }

  function input(overrides: Partial<OAuthUserInput> = {}): OAuthUserInput {
    return {
      email: 'victim@example.com',
      firstName: 'V',
      lastName: 'Ictim',
      provider: 'github',
      ...overrides,
    };
  }

  it('refuses to merge onto an existing account when the provider email is UNVERIFIED', async () => {
    const { svc, users, oauthIdentities } = makeSvc(EXISTING);
    await expect(
      svc.findOrCreateOAuthUser(input({ emailVerified: false })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // It did NOT authenticate or link the pre-existing account.
    expect(users.updateLastLogin).not.toHaveBeenCalled();
    expect(oauthIdentities.insert).not.toHaveBeenCalled();
  });

  it('merges onto an existing account when the provider email IS verified', async () => {
    const { svc, users } = makeSvc(EXISTING);
    const result = await svc.findOrCreateOAuthUser(input({ emailVerified: true }));
    expect(result.id).toBe('user-1');
    expect(users.updateLastLogin).toHaveBeenCalledWith('user-1');
  });

  it('treats an undefined emailVerified as trusted (Google / Apple / Odoo path)', async () => {
    const { svc, users } = makeSvc(EXISTING);
    const result = await svc.findOrCreateOAuthUser(input({ emailVerified: undefined }));
    expect(result.id).toBe('user-1');
    expect(users.updateLastLogin).toHaveBeenCalledWith('user-1');
  });

  it('matches a previously-linked identity by (provider, subject), NOT by email', async () => {
    const { svc, users, oauthIdentities } = makeSvc(EXISTING, { userId: 'user-1' });
    // Even with a changed/unverified email, the identity match wins and the
    // email branch is never consulted.
    const result = await svc.findOrCreateOAuthUser(
      input({ email: 'changed@example.com', emailVerified: false, subjectId: 'sub-123' }),
    );
    expect(result.id).toBe('user-1');
    expect(oauthIdentities.findOne).toHaveBeenCalledWith({
      where: { provider: 'github', subjectId: 'sub-123' },
    });
    expect(users.findByEmail).not.toHaveBeenCalled();
    expect(users.updateLastLogin).toHaveBeenCalledWith('user-1');
  });

  it('binds the provider identity when merging onto a verified existing email', async () => {
    const { svc, oauthIdentities } = makeSvc(EXISTING, null);
    const result = await svc.findOrCreateOAuthUser(
      input({ emailVerified: true, subjectId: 'sub-xyz' }),
    );
    expect(result.id).toBe('user-1');
    expect(oauthIdentities.insert).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', provider: 'github', subjectId: 'sub-xyz' }),
    );
  });

  it('does NOT bind an identity when merging an unverified email (gate wins first)', async () => {
    const { svc, oauthIdentities } = makeSvc(EXISTING, null);
    await expect(
      svc.findOrCreateOAuthUser(input({ emailVerified: false, subjectId: 'sub-evil' })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(oauthIdentities.insert).not.toHaveBeenCalled();
  });
});
