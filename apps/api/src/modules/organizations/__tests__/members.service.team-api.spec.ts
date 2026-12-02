import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import { InvitationStatus, OrgRole } from '@vewport/shared-types';
import type { MailService } from '../../../mail/mail.service';
import { Invitation } from '../entities/invitation.entity';
import { Membership } from '../entities/membership.entity';
import { Organization } from '../entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { MembersService } from '../members.service';

/**
 * Sprint 9.2 backend follow-up — unit tests for the five new endpoints
 * filled into MembersService:
 *
 * 1. listInvitations(orgId, status)
 * 2. resendInvitation(orgId, invitationId, organization, inviter)
 * 3. cancelInvitation(orgId, invitationId, actorId)
 * 4. transferOwnership(orgId, actor, targetMembershipId, confirmEmail)
 * 5. leaveOrg(orgId, userId)
 *
 * Plus the additive `lastLoginAt` projection on the existing list path
 * (covered indirectly via the toListItem assertions on transferOwnership
 * since `list` already had its own coverage gap).
 *
 * Strategy: stub the three TypeORM repositories and the DataSource's
 * transaction(cb) to invoke the callback synchronously with a tx
 * manager that returns the same stubbed repos. No live Postgres.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const TARGET_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-05-01T10:00:00.000Z');
const FUTURE = new Date('2026-05-08T10:00:00.000Z');
const PAST = new Date('2026-04-01T10:00:00.000Z');

function buildUser(overrides: Partial<User> = {}): User {
  const u = new User();
  u.id = overrides.id ?? '44444444-4444-4444-8444-444444444444';
  u.email = overrides.email ?? 'member@example.com';
  u.passwordHash = overrides.passwordHash ?? 'hash';
  u.firstName = overrides.firstName ?? 'Ada';
  u.lastName = overrides.lastName ?? 'Lovelace';
  u.avatarUrl = overrides.avatarUrl ?? null;
  u.emailVerified = overrides.emailVerified ?? true;
  u.lastLoginAt = overrides.lastLoginAt ?? null;
  return u;
}

function buildMembership(overrides: Partial<Membership> = {}): Membership {
  const m = new Membership();
  m.id = overrides.id ?? '55555555-5555-4555-8555-555555555555';
  m.userId = overrides.userId ?? '44444444-4444-4444-8444-444444444444';
  m.organizationId = overrides.organizationId ?? ORG_ID;
  m.role = overrides.role ?? OrgRole.EDITOR;
  m.isActive = overrides.isActive ?? true;
  m.createdAt = overrides.createdAt ?? new Date('2026-04-20T00:00:00.000Z');
  m.updatedAt = overrides.updatedAt ?? new Date('2026-04-20T00:00:00.000Z');
  if (overrides.user) {
    m.user = overrides.user;
  }
  return m;
}

function buildInvitation(overrides: Partial<Invitation> = {}): Invitation {
  const inv = new Invitation();
  inv.id = overrides.id ?? '66666666-6666-4666-8666-666666666666';
  inv.organizationId = overrides.organizationId ?? ORG_ID;
  inv.userId = overrides.userId ?? '77777777-7777-4777-8777-777777777777';
  inv.email = overrides.email ?? 'invitee@example.com';
  inv.role = overrides.role ?? OrgRole.EDITOR;
  inv.tokenHash = overrides.tokenHash ?? 'tokhash';
  inv.expiresAt = overrides.expiresAt ?? FUTURE;
  inv.status = overrides.status ?? InvitationStatus.PENDING;
  inv.invitedByUserId = overrides.invitedByUserId ?? ACTOR_ID;
  inv.createdAt = overrides.createdAt ?? new Date('2026-04-25T00:00:00.000Z');
  inv.acceptedAt = overrides.acceptedAt ?? null;
  inv.revokedAt = overrides.revokedAt ?? null;
  if (overrides.invitedBy) {
    inv.invitedBy = overrides.invitedBy;
  }
  return inv;
}

function buildOrganization(): Organization {
  const o = new Organization();
  o.id = ORG_ID;
  o.name = 'Acme Inc.';
  return o;
}

interface RepoMocks {
  user: jest.Mocked<Repository<User>>;
  membership: jest.Mocked<Repository<Membership>>;
  invitation: jest.Mocked<Repository<Invitation>>;
}

function makeRepos(): RepoMocks {
  const baseRepo = (): unknown => ({
    find: jest.fn(),
    findOne: jest.fn(),
    save: jest.fn(),
    count: jest.fn(),
    createQueryBuilder: jest.fn(),
    create: jest.fn(),
  });
  return {
    user: baseRepo() as jest.Mocked<Repository<User>>,
    membership: baseRepo() as jest.Mocked<Repository<Membership>>,
    invitation: baseRepo() as jest.Mocked<Repository<Invitation>>,
  };
}

function makeDataSource(repos: RepoMocks): DataSource {
  // Transaction callback receives a tx EntityManager whose getRepository
  // returns the same stubs. Good enough for unit-level assertions on
  // method calls; we are not exercising real isolation guarantees.
  return {
    transaction: jest.fn(async (cb: (tx: { getRepository: (entity: unknown) => unknown }) => unknown) => {
      const tx = {
        getRepository: (entity: unknown): unknown => {
          if (entity === User) return repos.user;
          if (entity === Membership) return repos.membership;
          if (entity === Invitation) return repos.invitation;
          throw new Error('Unexpected entity in tx.getRepository: ' + String(entity));
        },
      };
      return cb(tx);
    }),
  } as unknown as DataSource;
}

/**
 * Console transport, so the resend assertions below can still read the
 * accept-link out of the response. Under a real transport `acceptUrl` is null
 * by design — that gate is the subject of
 * `members.service.invite-token-disclosure.spec.ts`.
 */
function makeMail(): jest.Mocked<MailService> {
  return {
    send: jest.fn(),
    sendPasswordReset: jest.fn(),
    sendEmailVerification: jest.fn(),
    sendOrgInvitation: jest.fn(),
    sendOrgMembershipAdded: jest.fn(),
    isDevConsoleTransport: jest.fn(() => true),
  } as unknown as jest.Mocked<MailService>;
}

function makeConfig(): ConfigService {
  const get = jest.fn((key: string): string => {
    if (key === 'APP_URL') return 'https://app.vewport.test';
    return '';
  });
  return { get } as unknown as ConfigService;
}

/**
 * Stub {@link AuditLogService}. `record` resolves true and never throws
 * so the best-effort contract is observed without a live DB.
 */
function makeAuditLog(): { record: jest.Mock } {
  return { record: jest.fn(async () => true) };
}

/** Builds a {@link MemberActor} for the actor-bearing mutations. */
function actor(
  id: string,
  role: OrgRole,
): { id: string; role: OrgRole; label: string } {
  return { id, role, label: 'Actor ' + id };
}

function makeService(): {
  svc: MembersService;
  repos: RepoMocks;
  mail: jest.Mocked<MailService>;
  auditLog: { record: jest.Mock };
  accessPolicy: { assertEmailAllowed: jest.Mock; isEmailAllowed: jest.Mock };
} {
  const repos = makeRepos();
  const mail = makeMail();
  const auditLog = makeAuditLog();
  // Domain access policy stub (ADR 176) — allow-all by default; policy
  // behavior is pinned in members.service.domain-policy.spec.ts. Returned so
  // individual tests can flip it to refusing.
  const accessPolicy = {
    assertEmailAllowed: jest.fn(async () => undefined),
    isEmailAllowed: jest.fn(async () => true),
  };
  const svc = new MembersService(
    makeConfig() as never,
    makeDataSource(repos),
    repos.user,
    repos.membership,
    repos.invitation,
    mail,
    auditLog as never,
    accessPolicy as never,
  );
  return { svc, repos, mail, auditLog, accessPolicy };
}

// =============================================================
// 1. listInvitations
// =============================================================
describe('MembersService.listInvitations', () => {
  function makeQbStub(rows: Invitation[]): Record<string, jest.Mock> {
    const qb: Record<string, jest.Mock> = {};
    qb.innerJoinAndSelect = jest.fn(() => qb);
    qb.where = jest.fn(() => qb);
    qb.andWhere = jest.fn(() => qb);
    qb.orderBy = jest.fn(() => qb);
    qb.getMany = jest.fn(async () => rows);
    return qb;
  }

  it('returns mapped DTOs for pending invitations and projects inviter display name', async () => {
    const { svc, repos } = makeService();
    const inviter = buildUser({
      id: ACTOR_ID,
      email: 'admin@example.com',
      firstName: 'Grace',
      lastName: 'Hopper',
    });
    const inv = buildInvitation({ invitedBy: inviter });
    const qb = makeQbStub([inv]);
    (repos.invitation.createQueryBuilder as jest.Mock).mockReturnValue(qb);

    const result = await svc.listInvitations(ORG_ID, 'pending');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: inv.id,
      email: inv.email,
      role: inv.role,
      invitedByUserId: ACTOR_ID,
      invitedByName: 'Grace Hopper',
      invitedAt: inv.createdAt.toISOString(),
      expiresAt: inv.expiresAt.toISOString(),
    });
    // pending filter must apply BOTH status==PENDING AND expiresAt>now
    expect(qb.andWhere).toHaveBeenCalledWith('inv.status = :pending', { pending: InvitationStatus.PENDING });
    expect(qb.andWhere).toHaveBeenCalledWith('inv.expiresAt > :now', expect.any(Object));
  });

  it('falls back to inviter email when first/last name are blank', async () => {
    const { svc, repos } = makeService();
    const inviter = buildUser({
      id: ACTOR_ID,
      email: 'noname@example.com',
      firstName: '',
      lastName: '',
    });
    const inv = buildInvitation({ invitedBy: inviter });
    (repos.invitation.createQueryBuilder as jest.Mock).mockReturnValue(makeQbStub([inv]));

    const [row] = await svc.listInvitations(ORG_ID, 'pending');

    expect(row.invitedByName).toBe('noname@example.com');
  });

  it('expired filter keeps PENDING status but flips the expiresAt comparator', async () => {
    const { svc, repos } = makeService();
    const qb = makeQbStub([]);
    (repos.invitation.createQueryBuilder as jest.Mock).mockReturnValue(qb);

    await svc.listInvitations(ORG_ID, 'expired');

    expect(qb.andWhere).toHaveBeenCalledWith('inv.status = :pending', { pending: InvitationStatus.PENDING });
    expect(qb.andWhere).toHaveBeenCalledWith('inv.expiresAt <= :now', expect.any(Object));
  });

  it('all filter excludes only ACCEPTED rows', async () => {
    const { svc, repos } = makeService();
    const qb = makeQbStub([]);
    (repos.invitation.createQueryBuilder as jest.Mock).mockReturnValue(qb);

    await svc.listInvitations(ORG_ID, 'all');

    expect(qb.andWhere).toHaveBeenCalledWith('inv.status != :accepted', { accepted: InvitationStatus.ACCEPTED });
    expect(qb.andWhere).not.toHaveBeenCalledWith('inv.expiresAt > :now', expect.anything());
    expect(qb.andWhere).not.toHaveBeenCalledWith('inv.expiresAt <= :now', expect.anything());
  });
});

// =============================================================
// 2. resendInvitation
// =============================================================
describe('MembersService.resendInvitation', () => {
  it('rotates token, bumps expiry, re-emails, and returns the fresh acceptUrl', async () => {
    const { svc, repos, mail } = makeService();
    const original = buildInvitation({
      tokenHash: 'OLD_HASH',
      expiresAt: PAST,
      status: InvitationStatus.PENDING,
    });
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(original);
    (repos.invitation.save as jest.Mock).mockImplementation(async (i) => i);

    const before = Date.now();
    const result = await svc.resendInvitation(
      ORG_ID,
      original.id,
      buildOrganization(),
      { id: ACTOR_ID, firstName: 'Grace', lastName: 'Hopper' },
    );
    const after = Date.now();

    expect(result.invitationId).toBe(original.id);
    expect(result.acceptUrl).toMatch(/^https:\/\/app\.vewport\.test\/accept-invite\?token=/);
    expect(result.acceptUrl).toContain(encodeURIComponent(original.email));
    // expiresAt is bumped 7 days ahead — assert it is in the future and roughly 7d from now
    const ts = Date.parse(result.expiresAt);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeGreaterThanOrEqual(before + 6 * 24 * 60 * 60 * 1000);
    expect(ts).toBeLessThanOrEqual(after + 8 * 24 * 60 * 60 * 1000);
    // Token was rotated (saved record should have a different hash)
    const saved = (repos.invitation.save as jest.Mock).mock.calls[0][0] as Invitation;
    expect(saved.tokenHash).not.toBe('OLD_HASH');
    expect(saved.status).toBe(InvitationStatus.PENDING);
    expect(saved.revokedAt).toBeNull();
    // Mail dispatched with the new accept URL
    expect(mail.sendOrgInvitation).toHaveBeenCalledWith(
      original.email,
      expect.objectContaining({
        orgName: 'Acme Inc.',
        inviterName: 'Grace Hopper',
        acceptUrl: result.acceptUrl,
      }),
    );
  });

  it('throws NotFoundException when the invitation is not in this org', async () => {
    const { svc, repos } = makeService();
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(null);

    await expect(
      svc.resendInvitation(
        ORG_ID,
        '99999999-9999-4999-8999-999999999999',
        buildOrganization(),
        { id: ACTOR_ID, firstName: 'A', lastName: 'B' },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws ConflictException when the invitation is already accepted', async () => {
    const { svc, repos } = makeService();
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(
      buildInvitation({ status: InvitationStatus.ACCEPTED }),
    );

    await expect(
      svc.resendInvitation(
        ORG_ID,
        '66666666-6666-4666-8666-666666666666',
        buildOrganization(),
        { id: ACTOR_ID, firstName: 'A', lastName: 'B' },
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses a resend the CURRENT domain access policy blocks (I-34: a resend is a fresh grant)', async () => {
    const { svc, repos, mail, accessPolicy } = makeService();
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(
      buildInvitation({ status: InvitationStatus.PENDING }),
    );
    accessPolicy.assertEmailAllowed.mockRejectedValue(
      new ForbiddenException({ code: 'DOMAIN_POLICY_BLOCKED', message: 'blocked' }),
    );

    await expect(
      svc.resendInvitation(ORG_ID, '66666666-6666-4666-8666-666666666666', buildOrganization(), {
        id: ACTOR_ID,
        firstName: 'A',
        lastName: 'B',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repos.invitation.save).not.toHaveBeenCalled();
    expect(mail.sendOrgInvitation).not.toHaveBeenCalled();
  });

  it('resend NEVER touches any membership (ADR 182: no invite-time seat)', async () => {
    const { svc, repos } = makeService();
    const inv = buildInvitation({ status: InvitationStatus.REVOKED, revokedAt: PAST });
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(inv);
    (repos.invitation.save as jest.Mock).mockImplementation(async (i) => i);

    await svc.resendInvitation(ORG_ID, inv.id, buildOrganization(), {
      id: ACTOR_ID,
      firstName: 'A',
      lastName: 'B',
    });

    // Re-opens the invitation (rotated token, PENDING) but writes no membership.
    const saved = (repos.invitation.save as jest.Mock).mock.calls[0][0] as Invitation;
    expect(saved.status).toBe(InvitationStatus.PENDING);
    expect(repos.membership.save).not.toHaveBeenCalled();
  });
});

// =============================================================
// 3. cancelInvitation
// =============================================================
describe('MembersService.cancelInvitation', () => {
  it('flips status to REVOKED and stamps revokedAt for a pending invitation', async () => {
    const { svc, repos } = makeService();
    const inv = buildInvitation({ status: InvitationStatus.PENDING });
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(inv);
    (repos.invitation.save as jest.Mock).mockImplementation(async (i) => i);
    (repos.membership.findOne as jest.Mock).mockResolvedValue(null);

    await svc.cancelInvitation(ORG_ID, inv.id, ACTOR_ID);

    const saved = (repos.invitation.save as jest.Mock).mock.calls[0][0] as Invitation;
    expect(saved.status).toBe(InvitationStatus.REVOKED);
    expect(saved.revokedAt).toBeInstanceOf(Date);
  });

  it('is idempotent on an already-revoked invitation (no save, no throw)', async () => {
    const { svc, repos } = makeService();
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(
      buildInvitation({ status: InvitationStatus.REVOKED }),
    );

    await expect(svc.cancelInvitation(ORG_ID, 'x', ACTOR_ID)).resolves.toBeUndefined();
    expect(repos.invitation.save).not.toHaveBeenCalled();
  });

  it('rejects with ConflictException when the invitation is already accepted', async () => {
    const { svc, repos } = makeService();
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(
      buildInvitation({ status: InvitationStatus.ACCEPTED }),
    );

    await expect(svc.cancelInvitation(ORG_ID, 'x', ACTOR_ID)).rejects.toBeInstanceOf(ConflictException);
  });

  it('throws NotFoundException when the invitation belongs to a different org', async () => {
    const { svc, repos } = makeService();
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(null);

    await expect(svc.cancelInvitation(ORG_ID, 'x', ACTOR_ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('cancel NEVER touches any membership (ADR 182: no invite-time seat)', async () => {
    const { svc, repos } = makeService();
    const inv = buildInvitation({ status: InvitationStatus.PENDING });
    (repos.invitation.findOne as jest.Mock).mockResolvedValue(inv);
    (repos.invitation.save as jest.Mock).mockImplementation(async (i) => i);

    await svc.cancelInvitation(ORG_ID, inv.id, ACTOR_ID);

    expect(repos.membership.save).not.toHaveBeenCalled();
  });
});

// =============================================================
// 4. transferOwnership
// =============================================================
describe('MembersService.transferOwnership', () => {
  function setupTransfer(opts: {
    targetActive?: boolean;
    targetEmail?: string;
    targetIsActor?: boolean;
    currentOwnerExists?: boolean;
  } = {}): { svc: MembersService; repos: RepoMocks; targetUser: User; ownerUser: User } {
    const { svc, repos } = makeService();
    const targetUser = buildUser({ id: TARGET_ID, email: opts.targetEmail ?? 'new.owner@example.com' });
    const target = buildMembership({
      id: '88888888-8888-4888-8888-888888888888',
      userId: opts.targetIsActor ? ACTOR_ID : TARGET_ID,
      role: OrgRole.ADMIN,
      isActive: opts.targetActive ?? true,
      user: targetUser,
    });
    const ownerUser = buildUser({ id: ACTOR_ID, email: 'owner@example.com', firstName: 'Old', lastName: 'Owner' });
    const currentOwner = buildMembership({
      id: '99999999-9999-4999-8999-999999999999',
      userId: ACTOR_ID,
      role: OrgRole.OWNER,
      isActive: true,
      user: ownerUser,
    });

    (repos.membership.findOne as jest.Mock).mockImplementation(async (opts2: { where: { id?: string; userId?: string } }) => {
      if (opts2.where.id === target.id) return target;
      if (opts2.where.userId === ACTOR_ID && opts.currentOwnerExists !== false) return currentOwner;
      if (opts2.where.userId === ACTOR_ID && opts.currentOwnerExists === false) return null;
      return null;
    });
    (repos.membership.save as jest.Mock).mockImplementation(async (m) => m);
    (repos.invitation.count as jest.Mock).mockResolvedValue(0);

    return { svc, repos, targetUser, ownerUser };
  }

  it('atomically promotes target to OWNER, demotes actor to ADMIN, returns both rows', async () => {
    const { svc } = setupTransfer();

    const result = await svc.transferOwnership(
      ORG_ID,
      actor(ACTOR_ID, OrgRole.OWNER),
      '88888888-8888-4888-8888-888888888888',
      'new.owner@example.com',
    );

    expect(result.newOwner.role).toBe(OrgRole.OWNER);
    expect(result.newOwner.email).toBe('new.owner@example.com');
    expect(result.previousOwner.role).toBe(OrgRole.ADMIN);
    expect(result.previousOwner.email).toBe('owner@example.com');
    // lastLoginAt is projected (null in this fixture, but the field is present)
    expect(result.newOwner).toHaveProperty('lastLoginAt');
    expect(result.previousOwner).toHaveProperty('lastLoginAt');
  });

  it('rejects callers who are not OWNER with ForbiddenException (defence-in-depth)', async () => {
    const { svc } = setupTransfer();

    await expect(
      svc.transferOwnership(
        ORG_ID,
        actor(ACTOR_ID, OrgRole.ADMIN),
        '88888888-8888-4888-8888-888888888888',
        'new.owner@example.com',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects when confirmEmail does not match the target email', async () => {
    const { svc } = setupTransfer({ targetEmail: 'real.owner@example.com' });

    await expect(
      svc.transferOwnership(
        ORG_ID,
        actor(ACTOR_ID, OrgRole.OWNER),
        '88888888-8888-4888-8888-888888888888',
        'wrong@example.com',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('matches confirmEmail case-insensitively', async () => {
    const { svc } = setupTransfer({ targetEmail: 'Mixed.Case@Example.com' });

    await expect(
      svc.transferOwnership(
        ORG_ID,
        actor(ACTOR_ID, OrgRole.OWNER),
        '88888888-8888-4888-8888-888888888888',
        'mixed.case@example.com',
      ),
    ).resolves.toBeDefined();
  });

  it('rejects when target membership is inactive', async () => {
    const { svc } = setupTransfer({ targetActive: false });

    await expect(
      svc.transferOwnership(
        ORG_ID,
        actor(ACTOR_ID, OrgRole.OWNER),
        '88888888-8888-4888-8888-888888888888',
        'new.owner@example.com',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects transferring to self', async () => {
    const { svc } = setupTransfer({ targetIsActor: true });

    await expect(
      svc.transferOwnership(
        ORG_ID,
        actor(ACTOR_ID, OrgRole.OWNER),
        '88888888-8888-4888-8888-888888888888',
        'new.owner@example.com',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws NotFoundException when target membership is missing', async () => {
    const { svc, repos } = setupTransfer();
    (repos.membership.findOne as jest.Mock).mockResolvedValue(null);

    await expect(
      svc.transferOwnership(
        ORG_ID,
        actor(ACTOR_ID, OrgRole.OWNER),
        '88888888-8888-4888-8888-888888888888',
        'new.owner@example.com',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

// =============================================================
// 5. leaveOrg
// =============================================================
describe('MembersService.leaveOrg', () => {
  it('soft-deletes the membership and revokes any pending invitations', async () => {
    const { svc, repos } = makeService();
    const membership = buildMembership({
      userId: ACTOR_ID,
      role: OrgRole.EDITOR,
      isActive: true,
    });
    (repos.membership.findOne as jest.Mock).mockResolvedValue(membership);
    (repos.membership.count as jest.Mock).mockResolvedValue(2);
    (repos.membership.save as jest.Mock).mockImplementation(async (m) => m);

    const updateQb: Record<string, jest.Mock> = {};
    updateQb.update = jest.fn(() => updateQb);
    updateQb.set = jest.fn(() => updateQb);
    updateQb.where = jest.fn(() => updateQb);
    updateQb.andWhere = jest.fn(() => updateQb);
    updateQb.execute = jest.fn(async () => ({ affected: 0 }));
    (repos.invitation.createQueryBuilder as jest.Mock).mockReturnValue(updateQb);

    await svc.leaveOrg(ORG_ID, ACTOR_ID);

    expect(membership.isActive).toBe(false);
    expect(repos.membership.save).toHaveBeenCalledWith(membership);
    expect(updateQb.set).toHaveBeenCalledWith(
      expect.objectContaining({ status: InvitationStatus.REVOKED }),
    );
  });

  it('rejects the OWNER with ConflictException + code OWNER_CANNOT_LEAVE', async () => {
    const { svc, repos } = makeService();
    (repos.membership.findOne as jest.Mock).mockResolvedValue(
      buildMembership({ userId: ACTOR_ID, role: OrgRole.OWNER, isActive: true }),
    );

    let caught: unknown;
    try {
      await svc.leaveOrg(ORG_ID, ACTOR_ID);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    const response = (caught as ConflictException).getResponse() as { code?: string };
    expect(response.code).toBe('OWNER_CANNOT_LEAVE');
  });

  it('rejects when this is the user only org with code LAST_ORG_MEMBERSHIP', async () => {
    const { svc, repos } = makeService();
    (repos.membership.findOne as jest.Mock).mockResolvedValue(
      buildMembership({ userId: ACTOR_ID, role: OrgRole.EDITOR, isActive: true }),
    );
    (repos.membership.count as jest.Mock).mockResolvedValue(1);

    let caught: unknown;
    try {
      await svc.leaveOrg(ORG_ID, ACTOR_ID);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    const response = (caught as ConflictException).getResponse() as { code?: string };
    expect(response.code).toBe('LAST_ORG_MEMBERSHIP');
  });

  it('throws NotFoundException when user has no active membership in this org', async () => {
    const { svc, repos } = makeService();
    (repos.membership.findOne as jest.Mock).mockResolvedValue(null);

    await expect(svc.leaveOrg(ORG_ID, ACTOR_ID)).rejects.toBeInstanceOf(NotFoundException);
  });
});

// =============================================================
// Static usage of NOW to silence unused-var warnings
// =============================================================
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _used = NOW;
