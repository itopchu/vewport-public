import 'reflect-metadata';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { InvitationStatus, OrgRole } from '@vewport/shared-types';
import type { AuthPairCacheService } from '../../../common/auth-pair/auth-pair-cache.service';
import type { AuditLogService } from '../../audit-log/audit-log.service';
import { User } from '../../users/entities/user.entity';
import { Invitation } from '../entities/invitation.entity';
import { Membership } from '../entities/membership.entity';
import { InvitationsService } from '../invitations.service';
import type { OrganizationAccessPolicyService } from '../organization-access-policy.service';
import type { OrganizationsService } from '../organizations.service';

/**
 * ADR 182 (GitHub-model membership) — the authenticated invitation inbox.
 * Covers: email-ownership enforcement on accept + decline, the PENDING→DECLINED
 * transition (idempotent), and that accept mints an active membership.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const CALLER_ID = '22222222-2222-4222-8222-222222222222';
const INVITATION_ID = '44444444-4444-4444-8444-444444444444';
const CALLER_EMAIL = 'sam@acme.com';

function pendingInvitation(overrides: Partial<Invitation> = {}): Invitation {
  return {
    id: INVITATION_ID,
    organizationId: ORG_ID,
    email: CALLER_EMAIL,
    role: OrgRole.EDITOR,
    status: InvitationStatus.PENDING,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    ...overrides,
  } as Invitation;
}

interface Harness {
  svc: InvitationsService;
  invitationFindOne: jest.Mock;
  invitationUpdate: jest.Mock;
  invitationSave: jest.Mock;
  txMembershipFindOne: jest.Mock;
  txMembershipSave: jest.Mock;
  invalidatePair: jest.Mock;
  isEmailAllowed: jest.Mock;
  auditRecord: jest.Mock;
}

function makeHarness(opts: {
  invitation: Invitation | null;
  emailAllowed?: boolean;
  existingMembership?: Partial<Membership> | null;
}): Harness {
  const invitationFindOne = jest.fn(async () => opts.invitation);
  const invitationUpdate = jest.fn(async () => ({ affected: 1 }));
  const invitationSave = jest.fn(async (i: Partial<Invitation>) => i);
  const invitationQb = {
    innerJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getMany: jest.fn(async () => []),
  };

  const txMembershipFindOne = jest.fn(async () => opts.existingMembership ?? null);
  const txMembershipSave = jest.fn(async (m: Partial<Membership>) => ({ ...m, id: 'm-new' }));
  const txMembershipRepo = {
    findOne: txMembershipFindOne,
    create: jest.fn((d: Partial<Membership>) => d),
    save: txMembershipSave,
  };
  const transaction = jest.fn(
    async (cb: (tx: { getRepository: (e: unknown) => unknown }) => unknown) =>
      cb({
        getRepository: (entity: unknown): unknown => {
          if (entity === Membership) return txMembershipRepo;
          throw new Error('Unexpected entity: ' + String(entity));
        },
      }),
  );

  const invalidatePair = jest.fn();
  const isEmailAllowed = jest.fn(async () => opts.emailAllowed ?? true);
  const auditRecord = jest.fn(async () => true);

  const svc = new InvitationsService(
    { transaction } as unknown as DataSource,
    {
      findOne: invitationFindOne,
      update: invitationUpdate,
      save: invitationSave,
      createQueryBuilder: jest.fn(() => invitationQb),
    } as unknown as Repository<Invitation>,
    { findOne: jest.fn(async () => null) } as unknown as Repository<Membership>,
    { findOne: jest.fn(async () => null) } as unknown as Repository<User>,
    { isEmailAllowed } as unknown as OrganizationAccessPolicyService,
    { listForUser: jest.fn(async () => []) } as unknown as OrganizationsService,
    { record: auditRecord } as unknown as AuditLogService,
    { invalidatePair } as unknown as AuthPairCacheService,
  );

  return {
    svc,
    invitationFindOne,
    invitationUpdate,
    invitationSave,
    txMembershipFindOne,
    txMembershipSave,
    invalidatePair,
    isEmailAllowed,
    auditRecord,
  };
}

const CALLER = { id: CALLER_ID, email: CALLER_EMAIL };

describe('InvitationsService.accept', () => {
  it('mints an active membership and marks the invitation accepted', async () => {
    const h = makeHarness({ invitation: pendingInvitation(), emailAllowed: true });
    const result = await h.svc.accept(CALLER, INVITATION_ID);

    expect(h.txMembershipSave).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: CALLER_ID,
        organizationId: ORG_ID,
        role: OrgRole.EDITOR,
        isActive: true,
      }),
    );
    expect(h.invitationUpdate).toHaveBeenCalledWith(
      { id: INVITATION_ID },
      expect.objectContaining({ status: InvitationStatus.ACCEPTED }),
    );
    expect(h.invalidatePair).toHaveBeenCalledWith(CALLER_ID, ORG_ID);
    expect(result.joinedOrganizationId).toBe(ORG_ID);
  });

  it('refuses to accept an invitation addressed to a different email (403)', async () => {
    const h = makeHarness({
      invitation: pendingInvitation({ email: 'someone.else@acme.com' }),
    });
    await expect(h.svc.accept(CALLER, INVITATION_ID)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(h.txMembershipSave).not.toHaveBeenCalled();
  });

  it('refuses when the domain access policy no longer allows the email (403)', async () => {
    const h = makeHarness({ invitation: pendingInvitation(), emailAllowed: false });
    await expect(h.svc.accept(CALLER, INVITATION_ID)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(h.txMembershipSave).not.toHaveBeenCalled();
  });
});

describe('InvitationsService.decline', () => {
  it('transitions a pending invitation to DECLINED', async () => {
    const inv = pendingInvitation();
    const h = makeHarness({ invitation: inv });
    await h.svc.decline(CALLER, INVITATION_ID);
    expect(h.invitationSave).toHaveBeenCalledWith(
      expect.objectContaining({ status: InvitationStatus.DECLINED }),
    );
  });

  it('is idempotent on an already-declined invitation', async () => {
    const h = makeHarness({
      invitation: pendingInvitation({ status: InvitationStatus.DECLINED }),
    });
    await expect(h.svc.decline(CALLER, INVITATION_ID)).resolves.toBeUndefined();
    expect(h.invitationSave).not.toHaveBeenCalled();
  });

  it('refuses to decline an invitation addressed to a different email (403)', async () => {
    const h = makeHarness({
      invitation: pendingInvitation({ email: 'nope@acme.com' }),
    });
    await expect(h.svc.decline(CALLER, INVITATION_ID)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('rejects declining a non-pending invitation (409)', async () => {
    const h = makeHarness({
      invitation: pendingInvitation({ status: InvitationStatus.ACCEPTED }),
    });
    await expect(h.svc.decline(CALLER, INVITATION_ID)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
