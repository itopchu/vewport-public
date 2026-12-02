import 'reflect-metadata';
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
 * P0 regression — account pre-emption via invitation-token disclosure
 * (2026-07-19).
 *
 * The invite and resend responses used to hand the caller the raw invitation
 * token in `acceptUrl`. Registration is open and a registrant owns their new
 * org, so every user passed the OWNER/ADMIN gate on those routes: anyone could
 * mint a `users` row for an address they do not own, read the token out of the
 * 201 body with no mailbox access whatsoever, and credential the row through
 * `/auth/accept-invite`.
 *
 * The invariant these tests pin: under a REAL mail transport the token reaches
 * the invitee's mailbox and appears in NO response body. The console transport
 * is the one exception, and only because it sends nothing at all.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const INVITEE = 'victim@example.com';

function buildOrganization(): Organization {
  const o = new Organization();
  o.id = ORG_ID;
  o.name = 'Acme Inc.';
  return o;
}

function buildInvitation(overrides: Partial<Invitation> = {}): Invitation {
  const inv = new Invitation();
  inv.id = overrides.id ?? '66666666-6666-4666-8666-666666666666';
  inv.organizationId = overrides.organizationId ?? ORG_ID;
  inv.userId = overrides.userId ?? '77777777-7777-4777-8777-777777777777';
  inv.email = overrides.email ?? INVITEE;
  inv.role = overrides.role ?? OrgRole.EDITOR;
  inv.tokenHash = overrides.tokenHash ?? 'tokhash';
  inv.expiresAt = overrides.expiresAt ?? new Date('2099-01-01T00:00:00.000Z');
  inv.status = overrides.status ?? InvitationStatus.PENDING;
  inv.invitedByUserId = overrides.invitedByUserId ?? ACTOR_ID;
  inv.createdAt = overrides.createdAt ?? new Date('2026-04-25T00:00:00.000Z');
  inv.acceptedAt = overrides.acceptedAt ?? null;
  inv.revokedAt = overrides.revokedAt ?? null;
  return inv;
}

interface RepoMocks {
  user: jest.Mocked<Repository<User>>;
  membership: jest.Mocked<Repository<Membership>>;
  invitation: jest.Mocked<Repository<Invitation>>;
}

function makeRepos(): RepoMocks {
  // `save` stamps the timestamps Postgres would generate, because the
  // invite path projects the saved membership through `toListItem`.
  const baseRepo = (): unknown => ({
    find: jest.fn(),
    findOne: jest.fn(async () => null),
    save: jest.fn(async (row: Record<string, unknown>) => ({
      id: 'generated-id',
      createdAt: new Date('2026-07-19T00:00:00.000Z'),
      updatedAt: new Date('2026-07-19T00:00:00.000Z'),
      ...row,
    })),
    count: jest.fn(),
    createQueryBuilder: jest.fn(),
    create: jest.fn((row: unknown) => row),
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

/**
 * `transportKind` drives the only branch under test. The real service exposes
 * it through `isDevConsoleTransport()`, so the stub mirrors that shape rather
 * than a bare boolean — a mock that answered a method the service does not call
 * would pass while the gate was wide open.
 */
function makeMail(transportKind: 'smtp' | 'console' | 'resend'): jest.Mocked<MailService> {
  return {
    send: jest.fn(),
    sendPasswordReset: jest.fn(),
    sendEmailVerification: jest.fn(),
    sendOrgInvitation: jest.fn(async () => undefined),
    sendOrgMembershipAdded: jest.fn(async () => undefined),
    isDevConsoleTransport: jest.fn(() => transportKind === 'console'),
  } as unknown as jest.Mocked<MailService>;
}

function makeConfig(): ConfigService {
  const get = jest.fn((key: string): string =>
    key === 'APP_URL' ? 'https://app.vewport.test' : '',
  );
  return { get } as unknown as ConfigService;
}

function makeService(transportKind: 'smtp' | 'console' | 'resend'): {
  svc: MembersService;
  repos: RepoMocks;
  mail: jest.Mocked<MailService>;
} {
  const repos = makeRepos();
  const mail = makeMail(transportKind);
  const svc = new MembersService(
    makeConfig() as never,
    makeDataSource(repos),
    repos.user,
    repos.membership,
    repos.invitation,
    mail,
    { record: jest.fn(async () => true) } as never,
    // Domain access policy stub (ADR 176) — allow-all; policy behavior is
    // pinned in members.service.domain-policy.spec.ts.
    {
      assertEmailAllowed: jest.fn(async () => undefined),
      isEmailAllowed: jest.fn(async () => true),
    } as never,
  );
  return { svc, repos, mail };
}

const inviter = { id: ACTOR_ID, firstName: 'Grace', lastName: 'Hopper' };

/**
 * `inviteNewUser` is private — it is the branch `invite()` takes for an unknown
 * email, and reaching it through the public method would drag in the seat-limit
 * and audit collaborators this file does not stub. The disclosure lives in its
 * return value, so it is called directly.
 */
function inviteNewUser(svc: MembersService): Promise<{ acceptUrl: string | null }> {
  return (
    svc as unknown as {
      inviteNewUser: (
        orgId: string,
        inviter: { id: string; firstName: string; lastName: string },
        email: string,
        role: OrgRole,
        organization: Organization,
      ) => Promise<{ acceptUrl: string | null }>;
    }
  ).inviteNewUser(ORG_ID, inviter, INVITEE, OrgRole.EDITOR, buildOrganization());
}

describe('MembersService — invitation-token disclosure gate (P0)', () => {
  describe('invite', () => {
    it.each(['smtp', 'resend'] as const)(
      'withholds acceptUrl from the response under the %s transport',
      async (kind) => {
        const { svc, mail } = makeService(kind);

        const result = await inviteNewUser(svc);

        expect(result.acceptUrl).toBeNull();
        // The invitee still gets a working link — it goes to the mailbox, which
        // is the whole point. A gate that also broke delivery would be a bug.
        const emailed = (mail.sendOrgInvitation as jest.Mock).mock.calls[0][1] as {
          acceptUrl: string;
        };
        expect(emailed.acceptUrl).toMatch(
          /^https:\/\/app\.vewport\.test\/accept-invite\?token=.+/,
        );
      },
    );

    it('returns acceptUrl under the dev console transport so smoke tests can accept', async () => {
      const { svc, mail } = makeService('console');

      const result = await inviteNewUser(svc);

      expect(result.acceptUrl).toMatch(
        /^https:\/\/app\.vewport\.test\/accept-invite\?token=.+/,
      );
      const emailed = (mail.sendOrgInvitation as jest.Mock).mock.calls[0][1] as {
        acceptUrl: string;
      };
      expect(result.acceptUrl).toBe(emailed.acceptUrl);
    });
  });

  describe('resendInvitation', () => {
    it.each(['smtp', 'resend'] as const)(
      'withholds the rotated acceptUrl under the %s transport',
      async (kind) => {
        const { svc, repos } = makeService(kind);
        (repos.invitation.findOne as jest.Mock).mockResolvedValue(
          buildInvitation({ tokenHash: 'OLD_HASH' }),
        );

        const result = await svc.resendInvitation(
          ORG_ID,
          '66666666-6666-4666-8666-666666666666',
          buildOrganization(),
          inviter,
        );

        expect(result.acceptUrl).toBeNull();
        // Rotation must still have happened; the gate hides the token, it does
        // not turn resend into a no-op.
        const saved = (repos.invitation.save as jest.Mock).mock.calls[0][0] as Invitation;
        expect(saved.tokenHash).not.toBe('OLD_HASH');
      },
    );

    it('returns the rotated acceptUrl under the dev console transport', async () => {
      const { svc, repos } = makeService('console');
      (repos.invitation.findOne as jest.Mock).mockResolvedValue(
        buildInvitation({ tokenHash: 'OLD_HASH' }),
      );

      const result = await svc.resendInvitation(
        ORG_ID,
        '66666666-6666-4666-8666-666666666666',
        buildOrganization(),
        inviter,
      );

      expect(result.acceptUrl).toMatch(
        /^https:\/\/app\.vewport\.test\/accept-invite\?token=.+/,
      );
    });
  });
});
