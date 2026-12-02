import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';
import { AuthService } from '../auth.service';
import { User } from '../../users/entities/user.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import type { RegisterDto } from '../dto/register.dto';
import type { ResetPasswordDto } from '../dto/reset-password.dto';
import type { AcceptInviteDto } from '../dto/accept-invite.dto';
import { makeFakeRedis } from './fake-redis';

/**
 * Password-reuse enforcement on the two AuthService password-set paths, plus
 * the exemption that registration must keep.
 *
 * `acceptInvite` is covered because it is NOT a first-password-only path:
 * `MembersService.inviteNewUser` reuses an existing user row when one already
 * carries that email, so an established account invited into a second
 * workspace reaches it holding a real password and a real history.
 */

const CURRENT_HASH = '$2a$04$currentdigestcurrentdigestcurrentdigestcurrentdi';

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

interface RepoMock {
  create: jest.Mock;
  save: jest.Mock;
  findOne: jest.Mock;
}

/** Chainable stand-in for the refresh-token revocation query builder. */
interface QueryBuilderMock {
  update: jest.Mock;
  set: jest.Mock;
  where: jest.Mock;
  andWhere: jest.Mock;
  execute: jest.Mock;
}

function repoMock(id: string): RepoMock {
  return {
    create: jest.fn((input: Record<string, unknown>) => ({ ...input, id })),
    save: jest.fn(async (entity: Record<string, unknown>) => ({
      ...entity,
      createdAt: new Date(),
    })),
    // ADR 182: acceptInvite looks up an existing membership before creating one.
    findOne: jest.fn(async () => null),
  };
}

interface Harness {
  svc: AuthService;
  assertNotReused: jest.Mock;
  recordPrevious: jest.Mock;
  setPassword: jest.Mock;
  userUpdate: jest.Mock;
  transaction: jest.Mock;
  txGetRepository: jest.Mock;
  tx: unknown;
}

function makeHarness(
  opts: { resetUser?: Record<string, unknown> | null; reuseDetected?: boolean } = {},
): Harness {
  const userRepo = repoMock('user-1');
  const orgRepo = repoMock('org-1');
  const membershipRepo = repoMock('membership-1');
  const userUpdate = jest.fn(async () => undefined);

  const tx = {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === User) return { ...userRepo, update: userUpdate };
      if (entity === Organization) return orgRepo;
      if (entity === Membership) return membershipRepo;
      return repoMock('other-1');
    }),
    query: jest.fn(async () => []),
  };
  const dataSource = {
    transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
  };

  const setPassword = jest.fn(async () => undefined);
  const users = {
    findByEmail: jest.fn(async () => opts.resetUser ?? null),
    findById: jest.fn(async () => ({
      id: 'user-1',
      email: 'user@example.com',
      firstName: 'A',
      lastName: 'B',
      systemRole: 'user',
      passwordHash: CURRENT_HASH,
    })),
    updateLastLogin: jest.fn(async () => undefined),
    setPassword,
    bumpTokenVersion: jest.fn(async () => undefined),
  };

  const assertNotReused = jest.fn(async () => {
    if (opts.reuseDetected) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'PASSWORD_REUSED',
        message: 'reused',
      });
    }
  });
  const recordPrevious = jest.fn(async () => undefined);
  const passwordHistory = { assertNotReused, recordPrevious, purgeForUser: jest.fn() };

  const orgs = {
    allocateSlug: jest.fn(async () => 'acme'),
    findMembership: jest.fn(async () => ({ id: 'm-1', isActive: true })),
    listForUser: jest.fn(async () => []),
  };
  const members = {
    findPendingByTokenHash: jest.fn(async () => ({
      id: 'inv-1',
      organizationId: 'org-1',
      organization: { id: 'org-1', name: 'Acme' },
      expiresAt: new Date(Date.now() + 60_000),
      // `passwordSetAt: null` = an invite STUB, the only shape that still
      // writes a credential here. Since the P0 pre-emption fix (2026-07-19)
      // accept-invite refuses outright when a human already chose a password
      // on the row, so a fixture without this field would exit before the
      // reuse check these tests exist to cover.
      user: {
        id: 'user-1',
        email: 'user@example.com',
        passwordHash: CURRENT_HASH,
        passwordSetAt: null,
      },
    })),
    markAccepted: jest.fn(async () => undefined),
    // Domain access policy (ADR 176) — allow; refusal behavior is pinned in
    // auth.service.accept-domain-policy.spec.ts.
    enforceInviteAcceptPolicy: jest.fn(async () => undefined),
  };
  const refreshRepo = {
    create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
    save: jest.fn(async (entity: Record<string, unknown>) => ({
      ...entity,
      id: 'refresh-1',
    })),
    update: jest.fn(async () => undefined),
    find: jest.fn(async () => []),
    // `revokeAllForUser` (run after a successful reset) drives a query builder.
    createQueryBuilder: jest.fn((): QueryBuilderMock => {
      const qb: QueryBuilderMock = {
        update: jest.fn(() => qb),
        set: jest.fn(() => qb),
        where: jest.fn(() => qb),
        andWhere: jest.fn(() => qb),
        execute: jest.fn(async () => ({ affected: 0 })),
      };
      return qb;
    }),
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
    dataSource as never, // dataSource
    users as never, // users
    orgs as never, // orgs
    {} as never, // mail
    refreshRepo as never, // refreshRepo
    members as never, // members
    {} as never, // referrals
    { findOne: jest.fn(async () => null), insert: jest.fn(async () => ({})) } as never,
    { ensureDefaultSite: jest.fn(async () => undefined) } as never, // sites
    {} as never, // loginAlerts
    passwordHistory as never, // passwordHistory
    makeFakeRedis().redis, // redis (2FA attempt budget / challenge single-use)
    {} as never, // secretCipher (no sealed TOTP rows in these tests)
  );

  return {
    svc,
    assertNotReused,
    recordPrevious,
    setPassword,
    userUpdate,
    transaction: dataSource.transaction,
    txGetRepository: tx.getRepository,
    tx,
  };
}

describe('AuthService.resetPassword — password reuse', () => {
  const resetUser = {
    id: 'user-1',
    email: 'user@example.com',
    passwordHash: CURRENT_HASH,
    passwordResetTokenHash: sha256('valid-token'),
    passwordResetExpiresAt: new Date(Date.now() + 60_000),
  };

  const dto = {
    email: 'user@example.com',
    token: 'valid-token',
    newPassword: 'BrandNewPassw0rd!',
  } as ResetPasswordDto;

  it('checks the new password against history before writing it', async () => {
    const h = makeHarness({ resetUser });

    await h.svc.resetPassword(dto);

    expect(h.assertNotReused).toHaveBeenCalledWith(
      'user-1',
      'BrandNewPassw0rd!',
      CURRENT_HASH,
    );
    // The credential write goes through the transaction, not the standalone
    // setter — see the atomicity test below.
    expect(h.userUpdate).toHaveBeenCalledTimes(1);
    // The digest just replaced is retired into history.
    expect(h.recordPrevious).toHaveBeenCalledWith(
      'user-1',
      CURRENT_HASH,
      expect.anything(),
    );
  });

  it('N12: writes the new password and retires the old digest in ONE transaction', async () => {
    const h = makeHarness({ resetUser });

    await h.svc.resetPassword(dto);

    // Both writes must be inside the same transaction callback. Sequenced
    // outside it, a crash between them left the account on the new password
    // with the old one missing from history — so the password the user was
    // resetting AWAY from would sail through the next reuse check.
    expect(h.transaction).toHaveBeenCalledTimes(1);
    const txManager = h.recordPrevious.mock.calls[0][2];
    expect(txManager).toBe(h.tx);
    // ...and the credential write used that same manager.
    expect(h.txGetRepository).toHaveBeenCalledWith(User);
    expect(h.setPassword).not.toHaveBeenCalled();
  });

  it('rejects a reused password and never writes the new one', async () => {
    const h = makeHarness({ resetUser, reuseDetected: true });

    await expect(h.svc.resetPassword(dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.setPassword).not.toHaveBeenCalled();
    expect(h.recordPrevious).not.toHaveBeenCalled();
  });
});

describe('AuthService.acceptInvite — password reuse', () => {
  const dto = {
    token: 'invite-token',
    password: 'BrandNewPassw0rd!',
    firstName: 'New',
    lastName: 'Member',
  } as AcceptInviteDto;

  it('checks the chosen password against the invited account history', async () => {
    const h = makeHarness();

    await h.svc.acceptInvite(dto);

    expect(h.assertNotReused).toHaveBeenCalledWith(
      'user-1',
      'BrandNewPassw0rd!',
      CURRENT_HASH,
    );
    expect(h.userUpdate).toHaveBeenCalledTimes(1);
    expect(h.recordPrevious).toHaveBeenCalledWith(
      'user-1',
      CURRENT_HASH,
      expect.anything(), // recorded inside the same transaction
    );
  });

  it('rejects a reused password and never overwrites the credential', async () => {
    const h = makeHarness({ reuseDetected: true });

    await expect(h.svc.acceptInvite(dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.userUpdate).not.toHaveBeenCalled();
  });
});

describe('AuthService.register — exempt from password history', () => {
  it('does not run the reuse check for a brand-new account', async () => {
    const h = makeHarness();
    const dto = {
      email: 'new@example.com',
      password: 'S3cure-pass!',
    } as RegisterDto;

    await h.svc.register(dto);

    // A new account has no history to violate, and charging registration N
    // bcrypt comparisons would slow the one path that has nothing to check.
    expect(h.assertNotReused).not.toHaveBeenCalled();
    expect(h.recordPrevious).not.toHaveBeenCalled();
  });
});
