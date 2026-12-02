import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import { OrgRole } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { AuthPairCacheService } from '../../../common/auth-pair/auth-pair-cache.service';
import type { AuditLogService } from '../../audit-log/audit-log.service';
import type { MailService } from '../../../mail/mail.service';
import { User } from '../../users/entities/user.entity';
import { Invitation } from '../entities/invitation.entity';
import { Membership } from '../entities/membership.entity';
import { MembersService, type MemberActor } from '../members.service';
import type { OrganizationAccessPolicyService } from '../organization-access-policy.service';

/** Domain access policy stub (ADR 176) — allow-all, so these tests stay about I-32. */
function makeAllowAllPolicy(): OrganizationAccessPolicyService {
  return {
    assertEmailAllowed: jest.fn(async () => undefined),
    isEmailAllowed: jest.fn(async () => true),
  } as unknown as OrganizationAccessPolicyService;
}

/**
 * SECURITY.md I-32 — membership writes DEL the auth-pair entry. Pins the two
 * highest-impact sites: a role change (a downgrade must not keep working
 * under the cached old role) and a removal (a removed member must be refused
 * on their next request). Ownership transfer / leave / reactivation follow
 * the same one-line pattern at their write sites.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR: MemberActor = {
  id: '22222222-2222-4222-8222-222222222222',
  role: OrgRole.OWNER,
  label: 'Owner owner@example.com',
};
const TARGET_USER_ID = '44444444-4444-4444-8444-444444444444';
const TARGET_MEMBERSHIP_ID = '55555555-5555-4555-8555-555555555555';

function buildTarget(role: OrgRole): Membership {
  const u = new User();
  u.id = TARGET_USER_ID;
  u.email = 'member@example.com';
  u.firstName = 'Ada';
  u.lastName = 'Lovelace';
  u.avatarUrl = null;
  u.lastLoginAt = null;
  const m = new Membership();
  m.id = TARGET_MEMBERSHIP_ID;
  m.userId = TARGET_USER_ID;
  m.organizationId = ORG_ID;
  m.role = role;
  m.isActive = true;
  m.createdAt = new Date('2026-05-01T10:00:00.000Z');
  m.user = u;
  return m;
}

interface Mocks {
  service: MembersService;
  invalidatePair: jest.Mock;
  membershipSave: jest.Mock;
}

function makeService(target: Membership): Mocks {
  const invalidatePair = jest.fn();
  const membershipSave = jest.fn(async (m: Membership) => m);
  const membershipRepo = {
    findOne: jest.fn(async () => target),
    save: membershipSave,
    count: jest.fn(async () => 2),
  } as unknown as Repository<Membership>;
  const invitationRepo = {
    count: jest.fn(async () => 0),
    createQueryBuilder: jest.fn(() => ({
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => ({ affected: 0 })),
    })),
  } as unknown as Repository<Invitation>;
  const config = {
    get: jest.fn(() => 'https://app.vewport.com'),
  } as unknown as ConfigService<EnvConfig, true>;
  const service = new MembersService(
    config,
    {} as unknown as DataSource,
    {} as unknown as Repository<User>,
    membershipRepo,
    invitationRepo,
    { isDevConsoleTransport: jest.fn(() => false) } as unknown as MailService,
    { record: jest.fn(async () => undefined) } as unknown as AuditLogService,
    makeAllowAllPolicy(),
    undefined,
    { invalidatePair } as unknown as AuthPairCacheService,
  );
  return { service, invalidatePair, membershipSave };
}

describe('MembersService membership writes DEL the auth pair (I-32)', () => {
  it('updateRole persists the new role AND invalidates the (user, org) pair', async () => {
    const { service, invalidatePair, membershipSave } = makeService(
      buildTarget(OrgRole.EDITOR),
    );

    await service.updateRole(ORG_ID, ACTOR, TARGET_MEMBERSHIP_ID, OrgRole.VIEWER);
    expect(membershipSave).toHaveBeenCalled();
    expect(invalidatePair).toHaveBeenCalledWith(TARGET_USER_ID, ORG_ID);
  });

  it('a NO-OP role update (already that role) does not touch the cache', async () => {
    const { service, invalidatePair } = makeService(buildTarget(OrgRole.VIEWER));

    await service.updateRole(ORG_ID, ACTOR, TARGET_MEMBERSHIP_ID, OrgRole.VIEWER);
    expect(invalidatePair).not.toHaveBeenCalled();
  });

  it('remove soft-deletes the membership AND invalidates the (user, org) pair', async () => {
    const { service, invalidatePair } = makeService(buildTarget(OrgRole.EDITOR));

    await service.remove(ORG_ID, ACTOR, TARGET_MEMBERSHIP_ID);
    expect(invalidatePair).toHaveBeenCalledWith(TARGET_USER_ID, ORG_ID);
  });

  it('a role change still lands when NO cache is bound (invalidation is best-effort infra)', async () => {
    const target = buildTarget(OrgRole.EDITOR);
    const membershipSave = jest.fn(async (m: Membership) => m);
    const service = new MembersService(
      { get: jest.fn(() => 'https://app.vewport.com') } as unknown as ConfigService<EnvConfig, true>,
      {} as unknown as DataSource,
      {} as unknown as Repository<User>,
      {
        findOne: jest.fn(async () => target),
        save: membershipSave,
        count: jest.fn(async () => 2),
      } as unknown as Repository<Membership>,
      { count: jest.fn(async () => 0) } as unknown as Repository<Invitation>,
      { isDevConsoleTransport: jest.fn(() => false) } as unknown as MailService,
      { record: jest.fn(async () => undefined) } as unknown as AuditLogService,
      makeAllowAllPolicy(),
    );

    await service.updateRole(ORG_ID, ACTOR, TARGET_MEMBERSHIP_ID, OrgRole.VIEWER);
    expect(membershipSave).toHaveBeenCalled();
  });
});
