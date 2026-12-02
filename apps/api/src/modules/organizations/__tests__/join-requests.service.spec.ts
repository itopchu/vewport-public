import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import { JoinRequestStatus, OrgRole } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { AuthPairCacheService } from '../../../common/auth-pair/auth-pair-cache.service';
import type { MailService } from '../../../mail/mail.service';
import type { AuditLogService } from '../../audit-log/audit-log.service';
import { Invitation } from '../entities/invitation.entity';
import { Membership } from '../entities/membership.entity';
import { Organization } from '../entities/organization.entity';
import { OrganizationDomain } from '../entities/organization-domain.entity';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity';
import { JoinRequestsService } from '../join-requests.service';
import type { OrganizationAccessPolicyService } from '../organization-access-policy.service';
import type { OrganizationDomainsService } from '../organization-domains.service';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const REQ_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';

interface Overrides {
  domainRows?: Partial<OrganizationDomain>[];
  activeMembership?: Partial<Membership> | null;
  pendingInvite?: boolean;
  pendingRequest?: Partial<OrganizationJoinRequest> | null;
  emailAllowed?: boolean;
  org?: Partial<Organization> | null;
  request?: Partial<OrganizationJoinRequest> | null;
}

interface Harness {
  svc: JoinRequestsService;
  requestSave: jest.Mock;
  txMembershipSave: jest.Mock;
  invalidatePair: jest.Mock;
  auditRecord: jest.Mock;
}

function makeHarness(o: Overrides = {}): Harness {
  const invitationQb = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getExists: jest.fn(async () => o.pendingInvite ?? false),
  };
  const requestSave = jest.fn(async (r: Partial<OrganizationJoinRequest>) => ({
    ...r,
    id: REQ_ID,
  }));
  const requestRepo = {
    find: jest.fn(async () => []),
    findOne: jest.fn(async (args: { where?: { status?: JoinRequestStatus } }) => {
      // loadPending() asks for status=pending; discoverable asks for a pending row too
      if (args?.where?.status === JoinRequestStatus.PENDING) {
        return o.request ?? o.pendingRequest ?? null;
      }
      return o.pendingRequest ?? null;
    }),
    create: jest.fn((d: Partial<OrganizationJoinRequest>) => d),
    save: requestSave,
  };
  const domainRepo = {
    find: jest.fn(async () => o.domainRows ?? []),
  };
  const activeMembershipFindOne = jest.fn(async () => o.activeMembership ?? null);
  const txMembershipSave = jest.fn(async (m: Partial<Membership>) => ({ ...m, id: 'm-new' }));
  const txMembershipRepo = {
    findOne: jest.fn(async () => null),
    create: jest.fn((d: Partial<Membership>) => d),
    save: txMembershipSave,
  };
  const membershipRepo = {
    findOne: activeMembershipFindOne,
    count: jest.fn(async () => 3),
    find: jest.fn(async () => []),
  };
  const orgRepo = {
    findOne: jest.fn(async () =>
      o.org === null ? null : { id: ORG_ID, name: 'Acme', branding: null, ...(o.org ?? {}) },
    ),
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
  const auditRecord = jest.fn(async () => true);

  const svc = new JoinRequestsService(
    { get: jest.fn(() => 'https://app.vewport.test') } as unknown as ConfigService<EnvConfig, true>,
    { transaction } as unknown as DataSource,
    requestRepo as unknown as Repository<OrganizationJoinRequest>,
    domainRepo as unknown as Repository<OrganizationDomain>,
    membershipRepo as unknown as Repository<Membership>,
    orgRepo as unknown as Repository<Organization>,
    { createQueryBuilder: jest.fn(() => invitationQb) } as unknown as Repository<Invitation>,
    {
      isDomainVerifiedForOrg: jest.fn(async () => true),
    } as unknown as OrganizationDomainsService,
    { isEmailAllowed: jest.fn(async () => o.emailAllowed ?? true) } as unknown as OrganizationAccessPolicyService,
    { sendJoinRequestNotification: jest.fn(async () => undefined), sendJoinRequestApproved: jest.fn(async () => undefined) } as unknown as MailService,
    { record: auditRecord } as unknown as AuditLogService,
    { invalidatePair } as unknown as AuthPairCacheService,
  );

  return { svc, requestSave, txMembershipSave, invalidatePair, auditRecord };
}

const VERIFIED_ACTOR = { id: USER_ID, email: 'sam@acme.com', emailVerified: true };

describe('JoinRequestsService.listDiscoverable', () => {
  it('returns [] for an unverified caller', async () => {
    const { svc } = makeHarness({ domainRows: [{ organizationId: ORG_ID }] });
    const out = await svc.listDiscoverable({ ...VERIFIED_ACTOR, emailVerified: false });
    expect(out).toEqual([]);
  });

  it('filters out orgs the caller is already an active member of', async () => {
    const { svc } = makeHarness({
      domainRows: [{ organizationId: ORG_ID }],
      activeMembership: { id: 'm1', isActive: true },
    });
    const out = await svc.listDiscoverable(VERIFIED_ACTOR);
    expect(out).toEqual([]);
  });

  it('surfaces a matching org the caller is eligible to join', async () => {
    const { svc } = makeHarness({
      domainRows: [{ organizationId: ORG_ID }],
      activeMembership: null,
      pendingInvite: false,
      pendingRequest: null,
      emailAllowed: true,
    });
    const out = await svc.listDiscoverable(VERIFIED_ACTOR);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: ORG_ID, name: 'Acme', memberCount: 3 });
  });
});

describe('JoinRequestsService.createRequest', () => {
  it('rejects an unverified caller with 403 EMAIL_UNVERIFIED', async () => {
    const { svc, requestSave } = makeHarness();
    await expect(
      svc.createRequest({ ...VERIFIED_ACTOR, emailVerified: false }, ORG_ID),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(requestSave).not.toHaveBeenCalled();
  });

  it('creates a pending request for an eligible verified caller', async () => {
    const { svc, requestSave } = makeHarness({ emailAllowed: true });
    await svc.createRequest(VERIFIED_ACTOR, ORG_ID);
    expect(requestSave).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID,
        userId: USER_ID,
        status: JoinRequestStatus.PENDING,
      }),
    );
  });
});

describe('JoinRequestsService.approve', () => {
  it('creates an active membership and marks the request approved', async () => {
    const { svc, txMembershipSave, requestSave, invalidatePair } = makeHarness({
      request: {
        id: REQ_ID,
        organizationId: ORG_ID,
        userId: USER_ID,
        email: 'sam@acme.com',
        status: JoinRequestStatus.PENDING,
      },
    });
    await svc.approve(ORG_ID, REQ_ID, ACTOR_ID, 'Actor', OrgRole.VIEWER);
    expect(txMembershipSave).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, organizationId: ORG_ID, role: OrgRole.VIEWER, isActive: true }),
    );
    expect(requestSave).toHaveBeenCalledWith(
      expect.objectContaining({ status: JoinRequestStatus.APPROVED }),
    );
    expect(invalidatePair).toHaveBeenCalledWith(USER_ID, ORG_ID);
  });
});
