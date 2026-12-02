import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import { InvitationStatus, OrgRole } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { AuthPairCacheService } from '../../../common/auth-pair/auth-pair-cache.service';
import type { AuditLogService } from '../../audit-log/audit-log.service';
import type { MailService } from '../../../mail/mail.service';
import { User } from '../../users/entities/user.entity';
import { Invitation } from '../entities/invitation.entity';
import { Membership } from '../entities/membership.entity';
import { Organization } from '../entities/organization.entity';
import { MembersService } from '../members.service';
import type { OrganizationAccessPolicyService } from '../organization-access-policy.service';

/**
 * ADR 176 / SECURITY.md I-34 — MembersService wiring of the invitation domain
 * access policy:
 *
 *  - `invite()` consults `assertEmailAllowed` BEFORE any row is written, with
 *    the lowercased invitee email; a refusal propagates and writes nothing.
 *  - a platform SUPER_ADMIN bypasses the check (D5) — and ONLY the check: the
 *    rest of the invite path is unchanged.
 *  - `enforceInviteAcceptPolicy()` (the ACCEPT arm): allowed → pure no-op;
 *    refused → typed 403 thrown and NOTHING written. ADR 182 (consent-at-accept)
 *    removed the invite-time membership, so there is no stub seat to deactivate,
 *    no invitation to revoke, no auth-pair to evict, and no audit entry — the
 *    former drift-sweep machinery is deleted.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const INVITER_ID = '22222222-2222-4222-8222-222222222222';
const INVITEE_USER_ID = '33333333-3333-4333-8333-333333333333';
const INVITATION_ID = '44444444-4444-4444-8444-444444444444';

const INVITER = {
  id: INVITER_ID,
  firstName: 'Olive',
  lastName: 'Owner',
  email: 'olive@acme.com',
};

interface Harness {
  svc: MembersService;
  assertEmailAllowed: jest.Mock;
  isEmailAllowed: jest.Mock;
  invalidatePair: jest.Mock;
  membershipUpdate: jest.Mock;
  invitationUpdate: jest.Mock;
  invitationFind: jest.Mock;
  auditRecord: jest.Mock;
  userFindOne: jest.Mock;
  transaction: jest.Mock;
}

function makeHarness(options: { emailAllowed: boolean }): Harness {
  const assertEmailAllowed = jest.fn(async () => {
    if (!options.emailAllowed) {
      throw new ForbiddenException({
        code: 'DOMAIN_POLICY_BLOCKED',
        message: 'blocked by policy',
      });
    }
  });
  const isEmailAllowed = jest.fn(async () => options.emailAllowed);
  const invalidatePair = jest.fn();
  const membershipUpdate = jest.fn(async () => ({ affected: 1 }));
  const invitationUpdate = jest.fn(async () => ({ affected: 1 }));
  const invitationFind = jest.fn(async (): Promise<Invitation[]> => []);
  const auditRecord = jest.fn(async () => undefined);
  const userFindOne = jest.fn(async () => null);

  // Transaction stub for the new-user invite path (only reached when allowed).
  const txUserRepo = {
    findOne: jest.fn(async () => null),
    create: jest.fn((d: Partial<User>) => d),
    save: jest.fn(async (u: Partial<User>) => ({
      ...u,
      id: INVITEE_USER_ID,
      avatarUrl: null,
      lastLoginAt: null,
    })),
  };
  const txMembershipRepo = {
    findOne: jest.fn(async () => null),
    create: jest.fn((d: Partial<Membership>) => d),
    save: jest.fn(async (m: Partial<Membership>) => ({
      ...m,
      id: 'membership-new',
      createdAt: new Date('2026-07-23T00:00:00.000Z'),
    })),
  };
  const txInvitationRepo = {
    create: jest.fn((d: Partial<Invitation>) => d),
    save: jest.fn(async (i: Partial<Invitation>) => ({ ...i, id: INVITATION_ID })),
  };
  const transaction = jest.fn(
    async (cb: (tx: { getRepository: (e: unknown) => unknown }) => unknown) =>
      cb({
        getRepository: (entity: unknown): unknown => {
          if (entity === User) return txUserRepo;
          if (entity === Membership) return txMembershipRepo;
          if (entity === Invitation) return txInvitationRepo;
          throw new Error('Unexpected entity: ' + String(entity));
        },
      }),
  );

  const svc = new MembersService(
    {
      get: jest.fn(() => 'https://app.vewport.test'),
    } as unknown as ConfigService<EnvConfig, true>,
    { transaction } as unknown as DataSource,
    { findOne: userFindOne } as unknown as Repository<User>,
    { update: membershipUpdate } as unknown as Repository<Membership>,
    {
      update: invitationUpdate,
      find: invitationFind,
    } as unknown as Repository<Invitation>,
    {
      sendOrgInvitation: jest.fn(async () => undefined),
      sendOrgMembershipAdded: jest.fn(async () => undefined),
      isDevConsoleTransport: jest.fn(() => true),
    } as unknown as MailService,
    { record: auditRecord } as unknown as AuditLogService,
    {
      assertEmailAllowed,
      isEmailAllowed,
    } as unknown as OrganizationAccessPolicyService,
    undefined,
    { invalidatePair } as unknown as AuthPairCacheService,
  );

  return {
    svc,
    assertEmailAllowed,
    isEmailAllowed,
    invalidatePair,
    membershipUpdate,
    invitationUpdate,
    invitationFind,
    auditRecord,
    userFindOne,
    transaction,
  };
}

function buildOrganization(): Organization {
  const o = new Organization();
  o.id = ORG_ID;
  o.name = 'Acme Inc.';
  return o;
}

function buildInvitation(): Invitation {
  const inv = new Invitation();
  inv.id = INVITATION_ID;
  inv.organizationId = ORG_ID;
  inv.userId = INVITEE_USER_ID;
  inv.email = 'blocked@rival.com';
  inv.status = InvitationStatus.PENDING;
  return inv;
}

describe('MembersService.invite — policy gate (I-34)', () => {
  it('consults the policy with the LOWERCASED email before any read/write', async () => {
    const h = makeHarness({ emailAllowed: true });
    await h.svc.invite(
      ORG_ID,
      INVITER,
      { email: 'New.Person@Partner.COM', role: OrgRole.EDITOR },
      buildOrganization(),
    );
    expect(h.assertEmailAllowed).toHaveBeenCalledWith(
      ORG_ID,
      'new.person@partner.com',
    );
    // The gate ran before the user lookup.
    expect(h.assertEmailAllowed.mock.invocationCallOrder[0]).toBeLessThan(
      h.userFindOne.mock.invocationCallOrder[0],
    );
  });

  it('a refusal propagates the 403 and writes NOTHING', async () => {
    const h = makeHarness({ emailAllowed: false });
    await expect(
      h.svc.invite(
        ORG_ID,
        INVITER,
        { email: 'blocked@rival.com', role: OrgRole.EDITOR },
        buildOrganization(),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.userFindOne).not.toHaveBeenCalled();
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('a platform SUPER_ADMIN bypasses the policy check (D5)', async () => {
    const h = makeHarness({ emailAllowed: false });
    await expect(
      h.svc.invite(
        ORG_ID,
        INVITER,
        { email: 'blocked@rival.com', role: OrgRole.EDITOR },
        buildOrganization(),
        { isSuperAdmin: true },
      ),
    ).resolves.toBeDefined();
    expect(h.assertEmailAllowed).not.toHaveBeenCalled();
    expect(h.transaction).toHaveBeenCalled(); // the invite actually proceeded
  });

  it('an OWNER/ADMIN caller is NOT exempt (no isSuperAdmin flag ⇒ policy applies)', async () => {
    const h = makeHarness({ emailAllowed: false });
    await expect(
      h.svc.invite(
        ORG_ID,
        INVITER,
        { email: 'blocked@rival.com', role: OrgRole.ADMIN },
        buildOrganization(),
        { isSuperAdmin: false },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('MembersService.enforceInviteAcceptPolicy — accept arm (ADR 182)', () => {
  it('is a pure no-op when the policy allows', async () => {
    const h = makeHarness({ emailAllowed: true });
    await expect(
      h.svc.enforceInviteAcceptPolicy(buildInvitation()),
    ).resolves.toBeUndefined();
    expect(h.membershipUpdate).not.toHaveBeenCalled();
    expect(h.invitationUpdate).not.toHaveBeenCalled();
    expect(h.invalidatePair).not.toHaveBeenCalled();
  });

  it('on refusal: throws 403 DOMAIN_POLICY_BLOCKED and writes NOTHING (no invite-time seat to neutralize)', async () => {
    const h = makeHarness({ emailAllowed: false });
    const err: unknown = await h.svc
      .enforceInviteAcceptPolicy(buildInvitation())
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: 'DOMAIN_POLICY_BLOCKED',
    });
    // ADR 182 (consent-at-accept): there is no membership until accept, so a
    // refusal is a pure 403 — no membership deactivation, no invitation revoke,
    // no auth-pair eviction, no audit write.
    expect(h.membershipUpdate).not.toHaveBeenCalled();
    expect(h.invitationUpdate).not.toHaveBeenCalled();
    expect(h.invalidatePair).not.toHaveBeenCalled();
    expect(h.auditRecord).not.toHaveBeenCalled();
  });
});
