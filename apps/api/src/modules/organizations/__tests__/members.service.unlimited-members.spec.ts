import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import { OrgRole } from '@vewport/shared-types';
import type { MailService } from '../../../mail/mail.service';
import { CHECK_LIMIT_KEY } from '../../../common/decorators/check-limit.decorator';
import { Invitation } from '../entities/invitation.entity';
import { Membership } from '../entities/membership.entity';
import { Organization } from '../entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { MembersController } from '../members.controller';
import { MembersService } from '../members.service';

/**
 * ADR-174 regression — SEATS ARE REMOVED. Team membership is unlimited on
 * every plan: no member-count enforcement exists anywhere any more (the
 * invite endpoint's `@CheckLimit('teamMembers')`, the accept-time seat
 * recheck, and the SAML JIT seat gate were all deleted).
 *
 * These tests pin the removal: inviting a member into an org that already
 * holds FAR more active members than any historical plan cap (FREE = 1,
 * STARTER = 3, PROFESSIONAL = 10) must succeed — no ForbiddenException from
 * any seats arm — and the invite route must carry no plan-limit metadata.
 *
 * Harness mirrors `members.service.team-api.spec.ts`: stubbed repositories
 * plus a DataSource whose transaction hands back the same stubs.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const INVITER_ID = '22222222-2222-4222-8222-222222222222';

/** Far beyond every historical seat cap (FREE 1 / STARTER 3 / PRO 10). */
const ACTIVE_MEMBERS_BEYOND_ANY_HISTORICAL_CAP = 25;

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
  return {
    transaction: jest.fn(
      async (cb: (tx: { getRepository: (entity: unknown) => unknown }) => unknown) => {
        const tx = {
          getRepository: (entity: unknown): unknown => {
            if (entity === User) return repos.user;
            if (entity === Membership) return repos.membership;
            if (entity === Invitation) return repos.invitation;
            throw new Error('Unexpected entity in tx.getRepository: ' + String(entity));
          },
        };
        return cb(tx);
      },
    ),
  } as unknown as DataSource;
}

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

function buildOrganization(): Organization {
  const o = new Organization();
  o.id = ORG_ID;
  o.name = 'Crowded Inc.';
  // FREE — the plan whose HISTORICAL cap (1 member) was the tightest.
  o.screenAddonQuantity = 0;
  return o;
}

function makeService(): {
  svc: MembersService;
  repos: RepoMocks;
  mail: jest.Mocked<MailService>;
} {
  const repos = makeRepos();
  const mail = makeMail();
  const auditLog = { record: jest.fn(async () => true) };
  // Domain access policy stub (ADR 176) — allow-all so these tests stay about
  // the ADR-174 seats removal, not the invite policy.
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
  return { svc, repos, mail };
}

describe('ADR-174 — inviting beyond any historical seat cap succeeds', () => {
  it('invites a brand-new member into an org already holding 25 active members', async () => {
    const { svc, repos } = makeService();

    // The org already has far more active members than any historical cap
    // ever allowed. Nothing in the invite path may count or refuse on it.
    (repos.membership.count as jest.Mock).mockResolvedValue(
      ACTIVE_MEMBERS_BEYOND_ANY_HISTORICAL_CAP,
    );

    // New-user invite path: no user row exists yet, anywhere.
    (repos.user.findOne as jest.Mock).mockResolvedValue(null);
    (repos.user.create as jest.Mock).mockImplementation((data: Partial<User>) => data);
    (repos.user.save as jest.Mock).mockImplementation(async (u: Partial<User>) => ({
      ...u,
      id: 'user-new',
      avatarUrl: null,
      lastLoginAt: null,
    }));

    (repos.membership.findOne as jest.Mock).mockResolvedValue(null);
    (repos.membership.create as jest.Mock).mockImplementation(
      (data: Partial<Membership>) => data,
    );
    (repos.membership.save as jest.Mock).mockImplementation(
      async (m: Partial<Membership>) => ({
        ...m,
        id: 'membership-new',
        createdAt: new Date('2026-07-22T00:00:00.000Z'),
        updatedAt: new Date('2026-07-22T00:00:00.000Z'),
      }),
    );

    (repos.invitation.create as jest.Mock).mockImplementation(
      (data: Partial<Invitation>) => data,
    );
    (repos.invitation.save as jest.Mock).mockImplementation(
      async (i: Partial<Invitation>) => ({ ...i, id: 'invitation-new' }),
    );

    let thrown: unknown = null;
    let result: Awaited<ReturnType<MembersService['invite']>> | null = null;
    try {
      result = await svc.invite(
        ORG_ID,
        { id: INVITER_ID, firstName: 'Grace', lastName: 'Hopper', email: 'owner@crowded.test' },
        { email: 'member26@crowded.test', role: OrgRole.EDITOR },
        buildOrganization(),
      );
    } catch (error: unknown) {
      thrown = error;
    }

    // Above all: NO ForbiddenException from any seats arm.
    expect(thrown).toBeNull();
    expect(result).not.toBeNull();
    // ADR 182 (consent-at-accept): the invite issues a PENDING invitation and
    // writes NO membership. The invitee only becomes a member at accept time.
    expect(result?.invitation.role).toBe(OrgRole.EDITOR);
    expect(result?.invitation.email).toBe('member26@crowded.test');
    expect(repos.membership.save).not.toHaveBeenCalled();
  });

  it('the invite route carries no @CheckLimit metadata (no LimitsGuard arm left)', () => {
    // The decorator metadata IS the guard's trigger — its absence means the
    // route can never be refused for plan capacity, whatever the org's size.
    const metadata: unknown = Reflect.getMetadata(
      CHECK_LIMIT_KEY,
      MembersController.prototype.invite,
    );
    expect(metadata).toBeUndefined();

    // Nest stores route guards under '__guards__'; none may be LimitsGuard.
    const guards: unknown = Reflect.getMetadata(
      '__guards__',
      MembersController.prototype.invite,
    );
    const guardNames = Array.isArray(guards)
      ? guards.map((g: unknown) =>
          typeof g === 'function' ? g.name : String(g),
        )
      : [];
    expect(guardNames).not.toContain('LimitsGuard');
  });

  it('sanity: the removal target really is gone from the service surface', () => {
    // Compile-level removal is proven by the build; this pins the runtime
    // surface so a re-introduction under the old name trips a failing test.
    const svcProto = MembersService.prototype as unknown as Record<string, unknown>;
    expect(svcProto['assertSeatAvailableForAccept']).toBeUndefined();
    // ForbiddenException stays imported for OTHER rules (role checks) — this
    // suite only asserts the seats arm is gone, not that 403s never happen.
    expect(ForbiddenException).toBeDefined();
  });
});
