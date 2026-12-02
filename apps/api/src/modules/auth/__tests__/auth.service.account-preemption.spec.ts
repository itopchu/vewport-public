import 'reflect-metadata';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { AuthService, type OAuthUserInput } from '../auth.service';
import { User } from '../../users/entities/user.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { makeFakeRedis } from './fake-redis';

/**
 * P0 regression — account pre-emption (2026-07-19).
 *
 * The attack the invite API allowed: register (open) → become OWNER of a fresh
 * org → invite an address you do not own → read the raw token out of the 201
 * body → POST /auth/accept-invite with your own password. The victim's row now
 * exists, carries the attacker's password, and was stamped `emailVerified`, so
 * the victim could never register and their eventual Google sign-in merged
 * straight into it.
 *
 * Token disclosure is closed in `members.service.invite-token-disclosure.spec`.
 * This file pins the three downstream defences, each of which independently
 * breaks a later link in that chain:
 *  1. accept-invite does not manufacture mailbox proof;
 *  2. accept-invite never re-credentials an account that already has a
 *     human-chosen password;
 *  3. OAuth does not silently adopt a row someone else may hold a password for.
 */

const USER_ID = 'user-1';
const ORG_ID = 'org-1';
const INVITATION_ID = 'inv-1';
const EMAIL = 'victim@example.com';

function makeConfig(): { get: jest.Mock } {
  return {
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
}

function buildUser(overrides: Partial<User> = {}): User {
  const u = new User();
  u.id = overrides.id ?? USER_ID;
  u.email = overrides.email ?? EMAIL;
  u.passwordHash = overrides.passwordHash ?? 'placeholder-hash';
  u.firstName = overrides.firstName ?? 'Invited';
  u.lastName = overrides.lastName ?? 'Member';
  u.emailVerified = overrides.emailVerified ?? false;
  u.tokenVersion = overrides.tokenVersion ?? 0;
  u.mustSetPassword = overrides.mustSetPassword ?? false;
  u.passwordSetAt = overrides.passwordSetAt ?? null;
  u.systemRole = overrides.systemRole ?? ('user' as User['systemRole']);
  return u;
}

// ---------------------------------------------------------------
// accept-invite harness
// ---------------------------------------------------------------

interface AcceptHarness {
  svc: AuthService;
  userUpdate: jest.Mock;
  membershipSave: jest.Mock;
  users: { bumpTokenVersion: jest.Mock; findById: jest.Mock };
  members: { markAccepted: jest.Mock };
  refreshRepo: { save: jest.Mock; create: jest.Mock; revokeExecute: jest.Mock };
}

function makeAcceptHarness(invitedUser: User): AcceptHarness {
  const userUpdate = jest.fn(async () => ({ affected: 1 }));
  const users = {
    findById: jest.fn(async () => invitedUser),
    bumpTokenVersion: jest.fn(async () => undefined),
  };
  const members = {
    findPendingByTokenHash: jest.fn(async () => ({
      id: INVITATION_ID,
      organizationId: ORG_ID,
      role: 'editor',
      expiresAt: new Date(Date.now() + 60_000),
      user: invitedUser,
      organization: { id: ORG_ID },
    })),
    markAccepted: jest.fn(async () => undefined),
    // Domain access policy (ADR 176) — allow; refusal behavior is pinned in
    // auth.service.accept-domain-policy.spec.ts.
    enforceInviteAcceptPolicy: jest.fn(async () => undefined),
  };
  const orgs = {
    listForUser: jest.fn(async () => []),
  };
  const passwordHistory = {
    assertNotReused: jest.fn(async () => undefined),
    recordPrevious: jest.fn(async () => undefined),
  };
  // ADR 182: accept mints the active membership in the tx (membership repo
  // starts empty → a fresh row is created).
  const membershipSave = jest.fn(async (m: unknown) => m);
  const membershipRepo = {
    findOne: jest.fn(async () => null),
    create: jest.fn((m: unknown) => m),
    save: membershipSave,
  };
  const dataSource = {
    transaction: jest.fn(
      async (cb: (tx: { getRepository: (e: unknown) => unknown }) => unknown) =>
        cb({
          getRepository: (entity: unknown): unknown =>
            entity === Membership ? membershipRepo : { update: userUpdate },
        }),
    ),
  };
  // `revokeAllForUser` sweeps via a query builder, so the stub has to be
  // chainable; `execute` is the observable end of that chain.
  const revokeExecute = jest.fn(async () => ({ affected: 0 }));
  const revokeQb: Record<string, jest.Mock> = {
    update: jest.fn(() => revokeQb),
    set: jest.fn(() => revokeQb),
    where: jest.fn(() => revokeQb),
    andWhere: jest.fn(() => revokeQb),
    execute: revokeExecute,
  };
  const refreshRepo = {
    create: jest.fn((row: unknown) => row),
    save: jest.fn(async (row: Record<string, unknown>) => ({ ...row, id: 'refresh-1' })),
    createQueryBuilder: jest.fn(() => revokeQb),
    revokeExecute,
  };

  const svc = new AuthService(
    makeConfig() as never,
    dataSource as never,
    users as never,
    orgs as never,
    {} as never, // mail
    refreshRepo as never,
    members as never,
    {} as never, // referrals
    {} as never, // oauthIdentities
    {} as never, // sites
    {} as never, // loginAlerts
    passwordHistory as never,
    makeFakeRedis().redis, // redis (revocation fan-out)
    {} as never, // secretCipher (no sealed TOTP rows in these tests)
  );

  return { svc, userUpdate, membershipSave, users, members, refreshRepo };
}

function acceptDto(): { token: string; password: string; firstName: string; lastName: string } {
  return {
    token: 'raw-invitation-token',
    password: 'AttackerChosenPassw0rd!',
    firstName: 'Mallory',
    lastName: 'Attacker',
  };
}

describe('AuthService.acceptInvite — mailbox proof is not manufactured (P0)', () => {
  it('does NOT stamp emailVerified when a token is redeemed', async () => {
    const { svc, userUpdate } = makeAcceptHarness(buildUser());

    await svc.acceptInvite(acceptDto() as never);

    expect(userUpdate).toHaveBeenCalledTimes(1);
    const patch = userUpdate.mock.calls[0][1] as Record<string, unknown>;
    // Possession of the token is proof of the MAILBOX only if the token could
    // not have been obtained elsewhere — which is exactly what failed here.
    expect(patch).not.toHaveProperty('emailVerified', true);
    expect(patch.emailVerified).toBeUndefined();
    // The credential itself is still written: this IS the stub's first password.
    expect(patch.passwordHash).toEqual(expect.any(String));
    expect(patch.passwordSetAt).toBeInstanceOf(Date);
  });

  it('bumps tokenVersion and revokes refresh tokens on the credential write', async () => {
    const { svc, users, refreshRepo } = makeAcceptHarness(buildUser());

    await svc.acceptInvite(acceptDto() as never);

    expect(users.bumpTokenVersion).toHaveBeenCalledWith(USER_ID);
    expect(refreshRepo.revokeExecute).toHaveBeenCalled();
  });

  it('mints the ACTIVE membership at accept time (ADR 182 consent-at-accept)', async () => {
    const { svc, membershipSave } = makeAcceptHarness(buildUser());

    await svc.acceptInvite(acceptDto() as never);

    expect(membershipSave).toHaveBeenCalledTimes(1);
    expect(membershipSave).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        organizationId: ORG_ID,
        isActive: true,
      }),
    );
  });
});

describe('AuthService.acceptInvite — refuses to re-credential a live account (P0 / ADR 182)', () => {
  it('rejects with ACCOUNT_EXISTS and writes NOTHING when the target already self-set a password', async () => {
    const established = buildUser({
      passwordSetAt: new Date('2026-01-01T00:00:00.000Z'),
      passwordHash: 'the-real-owners-hash',
      emailVerified: true,
      firstName: 'Real',
      lastName: 'Owner',
    });
    const { svc, userUpdate, membershipSave, members, users } =
      makeAcceptHarness(established);

    const err: unknown = await svc.acceptInvite(acceptDto() as never).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ACCOUNT_EXISTS',
    });
    // ADR 182: an established account NEVER accepts via the token path. NO
    // write of any kind — no password overwrite, no membership, and the
    // invitation is NOT closed out (they accept via the authenticated inbox).
    expect(userUpdate).not.toHaveBeenCalled();
    expect(users.bumpTokenVersion).not.toHaveBeenCalled();
    expect(membershipSave).not.toHaveBeenCalled();
    expect(members.markAccepted).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------
// OAuth adoption harness
// ---------------------------------------------------------------

function makeOAuthHarness(existing: User | null): {
  svc: AuthService;
  users: {
    findByEmail: jest.Mock;
    findById: jest.Mock;
    updateLastLogin: jest.Mock;
    adoptUnclaimedAccountForOAuth: jest.Mock;
  };
  oauthIdentities: { findOne: jest.Mock; insert: jest.Mock };
} {
  const users = {
    findByEmail: jest.fn(async () => existing),
    findById: jest.fn(async () => existing),
    updateLastLogin: jest.fn(async () => undefined),
    adoptUnclaimedAccountForOAuth: jest.fn(async () => undefined),
  };
  const oauthIdentities = {
    findOne: jest.fn(async () => null),
    insert: jest.fn(async () => ({})),
  };
  const svc = new AuthService(
    makeConfig() as never,
    {} as never, // dataSource
    users as never,
    {} as never, // orgs
    {} as never, // mail
    {} as never, // refreshRepo
    {} as never, // members
    {} as never, // referrals
    oauthIdentities as never,
    {} as never, // sites
    {} as never, // loginAlerts
    {} as never, // passwordHistory
    makeFakeRedis().redis, // redis (revocation fan-out)
    {} as never, // secretCipher (no sealed TOTP rows in these tests)
  );
  return { svc, users, oauthIdentities };
}

function oauthInput(overrides: Partial<OAuthUserInput> = {}): OAuthUserInput {
  return {
    email: EMAIL,
    firstName: 'V',
    lastName: 'Ictim',
    provider: 'google',
    emailVerified: true,
    subjectId: 'google-sub-123',
    ...overrides,
  };
}

describe('AuthService.findOrCreateOAuthUser — no silent adoption of a credentialed row (P0)', () => {
  it('refuses to merge into a row with a self-set password and no mailbox proof', async () => {
    // The exact post-attack state: attacker credentialed the row through the
    // invite path, so a password exists that the mailbox owner never chose.
    const preempted = buildUser({
      passwordSetAt: new Date('2026-07-18T00:00:00.000Z'),
      passwordHash: 'attacker-hash',
      emailVerified: false,
    });
    const { svc, users, oauthIdentities } = makeOAuthHarness(preempted);

    await expect(svc.findOrCreateOAuthUser(oauthInput())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(users.updateLastLogin).not.toHaveBeenCalled();
    expect(users.adoptUnclaimedAccountForOAuth).not.toHaveBeenCalled();
    // No identity binding either — a refused merge must leave nothing behind
    // that would make the NEXT sign-in take the already-linked fast path.
    expect(oauthIdentities.insert).not.toHaveBeenCalled();
  });

  it('adopts an unclaimed invite stub (no human password) and forces a password set', async () => {
    const stub = buildUser({ passwordSetAt: null, emailVerified: false });
    const { svc, users } = makeOAuthHarness(stub);

    const result = await svc.findOrCreateOAuthUser(oauthInput());

    expect(users.adoptUnclaimedAccountForOAuth).toHaveBeenCalledWith(USER_ID);
    expect(result.id).toBe(USER_ID);
    // Reported post-adoption, not from the stale in-memory row: the placeholder
    // hash must not pass for a real credential.
    expect(result.mustSetPassword).toBe(true);
  });

  it('still merges into an established, mailbox-proven account', async () => {
    const legitimate = buildUser({
      passwordSetAt: new Date('2026-01-01T00:00:00.000Z'),
      emailVerified: true,
      mustSetPassword: false,
    });
    const { svc, users } = makeOAuthHarness(legitimate);

    const result = await svc.findOrCreateOAuthUser(oauthInput());

    expect(result.id).toBe(USER_ID);
    expect(result.mustSetPassword).toBe(false);
    expect(users.updateLastLogin).toHaveBeenCalledWith(USER_ID);
    expect(users.adoptUnclaimedAccountForOAuth).not.toHaveBeenCalled();
  });
});
