import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { AuthService } from '../auth.service';
import { User } from '../../users/entities/user.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { makeFakeRedis } from './fake-redis';

/**
 * ADR 176 / SECURITY.md I-34 — the ACCEPT arm of the invitation domain access
 * policy is wired into `AuthService.acceptInvite`:
 *
 *  - the policy runs AFTER the token + membership checks and BEFORE any
 *    credential work, so a refused invitee never sets a password, never has
 *    `markAccepted` close the invitation as accepted, and never receives a
 *    session;
 *  - the refusal (thrown by `MembersService.enforceInviteAcceptPolicy`, which
 *    also deactivates the stub membership — pinned in
 *    members.service.domain-policy.spec.ts) propagates unchanged.
 */

const USER_ID = 'user-1';
const ORG_ID = 'org-1';
const INVITATION_ID = 'inv-1';
const EMAIL = 'blocked@rival.com';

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

function buildStubUser(): User {
  const u = new User();
  u.id = USER_ID;
  u.email = EMAIL;
  u.passwordHash = 'throwaway-hash';
  u.firstName = 'Invited';
  u.lastName = 'Member';
  u.emailVerified = false;
  u.tokenVersion = 0;
  u.mustSetPassword = false;
  u.passwordSetAt = null; // an invite STUB — accept would normally set the first password
  u.systemRole = 'user' as User['systemRole'];
  return u;
}

interface Harness {
  svc: AuthService;
  userUpdate: jest.Mock;
  bumpTokenVersion: jest.Mock;
  markAccepted: jest.Mock;
  enforceInviteAcceptPolicy: jest.Mock;
  membershipSave: jest.Mock;
}

function makeHarness(policyRejects: boolean): Harness {
  const invitedUser = buildStubUser();
  const userUpdate = jest.fn(async () => ({ affected: 1 }));
  const bumpTokenVersion = jest.fn(async () => undefined);
  const markAccepted = jest.fn(async () => undefined);
  const enforceInviteAcceptPolicy = jest.fn(async () => {
    if (policyRejects) {
      throw new ForbiddenException({
        code: 'DOMAIN_POLICY_BLOCKED',
        message: 'blocked by policy',
      });
    }
  });

  const users = {
    findById: jest.fn(async () => invitedUser),
    bumpTokenVersion,
  };
  const members = {
    findPendingByTokenHash: jest.fn(async () => ({
      id: INVITATION_ID,
      organizationId: ORG_ID,
      email: EMAIL,
      userId: USER_ID,
      role: 'editor',
      expiresAt: new Date(Date.now() + 60_000),
      user: invitedUser,
      organization: { id: ORG_ID },
    })),
    markAccepted,
    enforceInviteAcceptPolicy,
  };
  const orgs = {
    listForUser: jest.fn(async () => []),
  };
  const passwordHistory = {
    assertNotReused: jest.fn(async () => undefined),
    recordPrevious: jest.fn(async () => undefined),
  };
  // ADR 182: acceptInvite mints the membership inside the tx. The membership
  // repo starts empty (findOne → null) so a fresh row is created.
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
    makeFakeRedis().redis,
    {} as never, // secretCipher
  );

  return {
    svc,
    userUpdate,
    bumpTokenVersion,
    markAccepted,
    enforceInviteAcceptPolicy,
    membershipSave,
  };
}

const acceptDto = {
  token: 'raw-invitation-token',
  password: 'ChosenPassw0rd!',
  firstName: 'Blocked',
  lastName: 'Invitee',
};

describe('AuthService.acceptInvite — domain access policy (I-34)', () => {
  it('a policy refusal propagates as 403 and NO credential work runs', async () => {
    const h = makeHarness(true);

    const err: unknown = await h.svc.acceptInvite(acceptDto as never).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: 'DOMAIN_POLICY_BLOCKED',
    });
    // The decisive assertions: nothing credential-shaped happened.
    expect(h.userUpdate).not.toHaveBeenCalled();
    expect(h.bumpTokenVersion).not.toHaveBeenCalled();
    // And the invitation was NOT closed out as accepted (the refusal path
    // revokes it inside enforceInviteAcceptPolicy instead).
    expect(h.markAccepted).not.toHaveBeenCalled();
  });

  it('the policy runs BEFORE the credential write, and accept mints the membership (ADR 182)', async () => {
    const h = makeHarness(false);

    await h.svc.acceptInvite(acceptDto as never);

    expect(h.enforceInviteAcceptPolicy).toHaveBeenCalledTimes(1);
    expect(h.enforceInviteAcceptPolicy.mock.invocationCallOrder[0]).toBeLessThan(
      h.userUpdate.mock.invocationCallOrder[0],
    );
    // The active membership is created at accept time, in the same tx.
    expect(h.membershipSave).toHaveBeenCalledTimes(1);
    expect(h.membershipSave).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        organizationId: ORG_ID,
        isActive: true,
      }),
    );
  });
});
