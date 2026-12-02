import 'reflect-metadata';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { OrgPlan, OrgRole } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type {
  AuthPairCacheService,
  AuthPairSnapshot,
} from '../../../common/auth-pair/auth-pair-cache.service';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import { Membership } from '../entities/membership.entity';
import { Organization } from '../entities/organization.entity';
import { OrganizationsService } from '../organizations.service';

/**
 * SECURITY.md I-32 — the OrganizationsService half of the auth-pair cache:
 * `findMembershipForAuth` must resolve the (userId, orgId) pair from a warm
 * snapshot without touching Postgres, populate the cache from the DB join on
 * a miss, NEVER cache an absent/inactive membership, and reconstruct exactly
 * the entity slice TenantGuard consumes. The final block runs the REAL
 * TenantGuard over both sources to pin decision equivalence — including that
 * a cached suspension still blocks.
 */

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const MEMBERSHIP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function buildDbMembership(overrides: {
  role?: OrgRole;
  suspendedAt?: Date | null;
} = {}): Membership {
  const org = new Organization();
  org.id = ORG_ID;
  org.plan = OrgPlan.PROFESSIONAL;
  org.suspendedAt = overrides.suspendedAt ?? null;
  org.freeExpiresAt = null;
  org.createdAt = new Date('2026-01-01T00:00:00.000Z');
  const m = new Membership();
  m.id = MEMBERSHIP_ID;
  m.userId = USER_ID;
  m.organizationId = ORG_ID;
  m.role = overrides.role ?? OrgRole.ADMIN;
  m.isActive = true;
  m.organization = org;
  return m;
}

function snapshotOf(overrides: {
  role?: OrgRole;
  suspendedAt?: string | null;
} = {}): AuthPairSnapshot {
  return {
    membership: {
      id: MEMBERSHIP_ID,
      userId: USER_ID,
      organizationId: ORG_ID,
      role: overrides.role ?? OrgRole.ADMIN,
    },
    organization: {
      id: ORG_ID,
      plan: OrgPlan.PROFESSIONAL,
      suspendedAt: overrides.suspendedAt ?? null,
      freeExpiresAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  };
}

interface CacheMock {
  getPair: jest.Mock;
  setPair: jest.Mock;
  invalidatePair: jest.Mock;
}

function makeCache(overrides: Partial<CacheMock> = {}): CacheMock {
  return {
    getPair: jest.fn(async () => null),
    setPair: jest.fn(),
    invalidatePair: jest.fn(),
    ...overrides,
  };
}

function makeService(
  dbMembership: Membership | null,
  cache?: CacheMock,
): { service: OrganizationsService; membershipFindOne: jest.Mock } {
  const membershipFindOne = jest.fn(async () => dbMembership);
  const service = new OrganizationsService(
    { findOne: jest.fn(async () => null) } as unknown as Repository<Organization>,
    { findOne: membershipFindOne } as unknown as Repository<Membership>,
    undefined,
    cache as unknown as AuthPairCacheService | undefined,
  );
  return { service, membershipFindOne };
}

describe('OrganizationsService.findMembershipForAuth (I-32)', () => {
  it('serves a warm snapshot without touching Postgres, rebuilding the guard slice', async () => {
    const cache = makeCache({ getPair: jest.fn(async () => snapshotOf()) });
    const { service, membershipFindOne } = makeService(buildDbMembership(), cache);

    const result = await service.findMembershipForAuth(USER_ID, ORG_ID);
    expect(membershipFindOne).not.toHaveBeenCalled();
    expect(cache.setPair).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      id: MEMBERSHIP_ID,
      userId: USER_ID,
      organizationId: ORG_ID,
      role: OrgRole.ADMIN,
      isActive: true,
    });
    expect(result?.organization).toMatchObject({ id: ORG_ID, plan: OrgPlan.PROFESSIONAL });
    expect(result?.organization.createdAt).toEqual(new Date('2026-01-01T00:00:00.000Z'));
    expect(result?.organization.suspendedAt).toBeNull();
  });

  it('falls through to the DB join on a miss and populates the cache', async () => {
    const cache = makeCache();
    const { service, membershipFindOne } = makeService(buildDbMembership(), cache);

    const result = await service.findMembershipForAuth(USER_ID, ORG_ID);
    expect(membershipFindOne).toHaveBeenCalledWith({
      where: { userId: USER_ID, organizationId: ORG_ID, isActive: true },
      relations: { organization: true },
    });
    expect(result?.role).toBe(OrgRole.ADMIN);
    expect(cache.setPair).toHaveBeenCalledWith(USER_ID, ORG_ID, snapshotOf());
  });

  it('NEVER caches an absent/inactive membership — denies stay DB-authoritative', async () => {
    const cache = makeCache();
    const { service } = makeService(null, cache);

    await expect(service.findMembershipForAuth(USER_ID, ORG_ID)).resolves.toBeNull();
    expect(cache.setPair).not.toHaveBeenCalled();
  });

  it('works with no cache bound at all (DB-only fallback)', async () => {
    const { service, membershipFindOne } = makeService(buildDbMembership(), undefined);
    await expect(service.findMembershipForAuth(USER_ID, ORG_ID)).resolves.toMatchObject({
      role: OrgRole.ADMIN,
    });
    expect(membershipFindOne).toHaveBeenCalledTimes(1);
  });
});

describe('TenantGuard over the cached path — decision equivalence (I-32)', () => {
  const user: AuthenticatedUser = {
    id: USER_ID,
    email: 'member@example.com',
    systemRole: 'user' as AuthenticatedUser['systemRole'],
    mustSetPassword: false,
    emailVerified: true,
  };

  function pricedConfig(): ConfigService<EnvConfig, true> {
    return {
      get: jest.fn((key: string) =>
        key === 'BILLING_PRICE_STARTER' ? 'price_starter_monthly' : undefined,
      ),
    } as unknown as ConfigService<EnvConfig, true>;
  }

  function ctxFor(method: string): ExecutionContext {
    const req = {
      headers: { 'x-org-id': ORG_ID },
      method,
      path: '/v1/screens',
      url: '/v1/screens',
      user,
    };
    return {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
  }

  it('admits from a warm snapshot with ZERO membership queries and stamps role on the request', async () => {
    const cache = makeCache({ getPair: jest.fn(async () => snapshotOf()) });
    const { service, membershipFindOne } = makeService(null, cache);
    const guard = new TenantGuard(service, pricedConfig());

    const ctx = ctxFor('GET');
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(membershipFindOne).not.toHaveBeenCalled();
    const req = ctx.switchToHttp().getRequest<{ orgId?: string; orgRole?: OrgRole }>();
    expect(req.orgId).toBe(ORG_ID);
    expect(req.orgRole).toBe(OrgRole.ADMIN);
  });

  it('a CACHED suspension still blocks with ORG_SUSPENDED (deny decisions survive the cache)', async () => {
    const cache = makeCache({
      getPair: jest.fn(async () => snapshotOf({ suspendedAt: '2026-07-20T00:00:00.000Z' })),
    });
    const { service } = makeService(null, cache);
    const guard = new TenantGuard(service, pricedConfig());

    await expect(guard.canActivate(ctxFor('GET'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an ABSENT pair falls to the DB and denies on no membership (never cached)', async () => {
    const cache = makeCache();
    const { service, membershipFindOne } = makeService(null, cache);
    const guard = new TenantGuard(service, pricedConfig());

    await expect(guard.canActivate(ctxFor('GET'))).rejects.toBeInstanceOf(ForbiddenException);
    expect(membershipFindOne).toHaveBeenCalledTimes(1);
    expect(cache.setPair).not.toHaveBeenCalled();
  });
});
