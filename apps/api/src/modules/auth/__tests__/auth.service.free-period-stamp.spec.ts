import 'reflect-metadata';
import { AuthService, type OAuthUserInput } from '../auth.service';
import {
  addMonths,
  FREE_PERIOD_MONTHS,
} from '../../organizations/organizations.service';
import { User } from '../../users/entities/user.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import type { RegisterDto } from '../dto/register.dto';
import { makeFakeRedis } from './fake-redis';

/**
 * Org creation must stamp `freeExpiresAt` explicitly at INSERT time
 * (createdAt + FREE_PERIOD_MONTHS — one source of truth, the exported
 * constant). Enforcement is unchanged (the lazy resolver derives the same
 * instant), but lifecycle countdown queries filter on
 * `freeExpiresAt: Not(IsNull())` and would otherwise never see self-signup
 * or OAuth-provisioned orgs. Both INSERT sites are covered: `register()` and
 * the `findOrCreateOAuthUser()` create path.
 */

interface RepoMock {
  create: jest.Mock;
  save: jest.Mock;
}

function repoMock(id: string): RepoMock {
  return {
    create: jest.fn((input: Record<string, unknown>) => ({ ...input, id })),
    save: jest.fn(async (entity: Record<string, unknown>) => ({
      ...entity,
      createdAt: new Date(),
    })),
  };
}

function makeHarness(): {
  svc: AuthService;
  orgRepo: RepoMock;
} {
  const userRepo = repoMock('user-1');
  const orgRepo = repoMock('org-1');
  const membershipRepo = repoMock('membership-1');
  const identityRepo = repoMock('identity-1');

  const tx = {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === User) return userRepo;
      if (entity === Organization) return orgRepo;
      if (entity === Membership) return membershipRepo;
      // OAuthIdentity path — only reached when a subjectId is supplied.
      return identityRepo;
    }),
    query: jest.fn(async () => []),
  };
  const dataSource = {
    transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
  };

  const users = {
    findByEmail: jest.fn(async () => null),
    updateLastLogin: jest.fn(async () => undefined),
  };
  const orgs = { allocateSlug: jest.fn(async () => 'acme') };
  const sites = { ensureDefaultSite: jest.fn(async () => undefined) };
  const refreshRepo = {
    create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
    save: jest.fn(async (entity: Record<string, unknown>) => ({
      ...entity,
      id: 'refresh-1',
    })),
  };
  const oauthIdentities = {
    findOne: jest.fn(async () => null),
    insert: jest.fn(async () => ({})),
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
    {} as never, // mail — register() sends nothing
    refreshRepo as never, // refreshRepo — buildSession()
    {} as never, // members
    {} as never, // referrals — no referralCode in these tests
    oauthIdentities as never, // oauthIdentities
    sites as never, // sites
    {} as never, // loginAlerts
    {} as never, // passwordHistory
    makeFakeRedis().redis, // redis (2FA attempt budget / challenge single-use)
    {} as never, // secretCipher (no sealed TOTP rows in these tests)
  );
  return { svc, orgRepo };
}

/** The freeExpiresAt the org row was INSERTed with. */
function stampedFreeExpiresAt(orgRepo: RepoMock): Date {
  expect(orgRepo.create).toHaveBeenCalledTimes(1);
  const arg = orgRepo.create.mock.calls[0][0] as { freeExpiresAt?: unknown };
  expect(arg.freeExpiresAt).toBeInstanceOf(Date);
  return arg.freeExpiresAt as Date;
}

/** Bounds the stamp between now+1mo taken just before and just after the call. */
async function expectStampNowPlusFreePeriod(
  run: () => Promise<unknown>,
  orgRepo: RepoMock,
): Promise<void> {
  const before = addMonths(new Date(), FREE_PERIOD_MONTHS).getTime();
  await run();
  const after = addMonths(new Date(), FREE_PERIOD_MONTHS).getTime();
  const stamped = stampedFreeExpiresAt(orgRepo).getTime();
  expect(stamped).toBeGreaterThanOrEqual(before);
  expect(stamped).toBeLessThanOrEqual(after);
}

describe('AuthService — freeExpiresAt stamped on org creation', () => {
  it('register() stamps freeExpiresAt = createdAt + FREE_PERIOD_MONTHS on the new org', async () => {
    const { svc, orgRepo } = makeHarness();
    const dto = {
      email: 'new@example.com',
      password: 'S3cure-pass!',
    } as RegisterDto;
    await expectStampNowPlusFreePeriod(() => svc.register(dto), orgRepo);
  });

  it('findOrCreateOAuthUser() create path stamps the same freeExpiresAt', async () => {
    const { svc, orgRepo } = makeHarness();
    const input: OAuthUserInput = {
      email: 'new-oauth@example.com',
      firstName: 'New',
      lastName: 'User',
      provider: 'google',
    };
    await expectStampNowPlusFreePeriod(
      () => svc.findOrCreateOAuthUser(input),
      orgRepo,
    );
  });
});
