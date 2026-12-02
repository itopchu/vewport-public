import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { FREE_PERIOD_EXPIRED_CODE, OrgPlan, OrgRole } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { TenantGuard } from '../tenant.guard';
import type { OrganizationsService } from '../../../modules/organizations/organizations.service';
import type { AuthenticatedUser } from '../../../modules/auth/types/authenticated-user';

/**
 * ConfigService stand-in for the guard's checkout-purchasability probe. The
 * default has a STARTER price configured (checkout purchasable — the lock is
 * armed, matching production-with-billing); pass `{}` for the unpurchasable
 * (no BILLING_PRICE_* configured) state.
 */
function pricedConfig(
  prices: Record<string, string> = { BILLING_PRICE_STARTER: 'price_starter_monthly' },
): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string) => prices[key]),
  } as unknown as ConfigService<EnvConfig, true>;
}

/**
 * Focused coverage for the server-side `mustSetPassword` gate added to
 * TenantGuard: a federated account that still owes a local password may READ its
 * workspace but cannot make any tenant-scoped MUTATION until it sets one — the
 * web /set-password gate is no longer bypassable by calling the API directly.
 */
describe('TenantGuard — mustSetPassword gate', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';

  function makeOrgs(): OrganizationsService {
    const membership = { role: OrgRole.OWNER, isActive: true };
    return {
      listForUser: jest.fn(async () => [{ organization: { id: ORG } }]),
      findMembershipForAuth: jest.fn(async () => membership),
      findById: jest.fn(async () => ({ id: ORG, plan: 'professional' })),
    } as unknown as OrganizationsService;
  }

  function ctxFor(user: AuthenticatedUser, method: string): ExecutionContext {
    const req = {
      headers: { 'x-org-id': ORG },
      method,
      path: '/v1/screens',
      url: '/v1/screens',
      user,
    };
    return {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
  }

  const owed: AuthenticatedUser = {
    id: 'user-1',
    email: 'oauth@example.com',
    systemRole: 'user' as AuthenticatedUser['systemRole'],
    mustSetPassword: true,
    emailVerified: true,
  };
  const settled: AuthenticatedUser = { ...owed, mustSetPassword: false };

  it('blocks a mutation (POST) from a must-set-password account', async () => {
    const guard = new TenantGuard(makeOrgs(), pricedConfig());
    await expect(guard.canActivate(ctxFor(owed, 'POST'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('allows a read (GET) from a must-set-password account', async () => {
    const guard = new TenantGuard(makeOrgs(), pricedConfig());
    await expect(guard.canActivate(ctxFor(owed, 'GET'))).resolves.toBe(true);
  });

  it('does not block a mutation from a settled account', async () => {
    const guard = new TenantGuard(makeOrgs(), pricedConfig());
    await expect(guard.canActivate(ctxFor(settled, 'POST'))).resolves.toBe(true);
  });

  // ADR 196 — the emailVerified gate mirrors mustSetPassword exactly.
  const unverified: AuthenticatedUser = {
    ...settled,
    emailVerified: false,
  };

  it('blocks a mutation (POST) from an unverified-email account with code EMAIL_VERIFICATION_REQUIRED', async () => {
    const guard = new TenantGuard(makeOrgs(), pricedConfig());
    await expect(guard.canActivate(ctxFor(unverified, 'POST'))).rejects.toMatchObject({
      response: { code: 'EMAIL_VERIFICATION_REQUIRED' },
    });
  });

  it('allows a read (GET) from an unverified-email account', async () => {
    const guard = new TenantGuard(makeOrgs(), pricedConfig());
    await expect(guard.canActivate(ctxFor(unverified, 'GET'))).resolves.toBe(true);
  });
});

/**
 * API-key org binding: ApiKeyGuard pre-seeds req.orgId with the KEY's org, but
 * the key's creator may be a member of other orgs too. An X-Org-Id naming one
 * of those would previously pass the membership check and grant the key
 * cross-org access it was never minted for.
 */
describe('TenantGuard — API-key org binding', () => {
  const KEY_ORG = '11111111-1111-4111-8111-111111111111';
  const OTHER_ORG = '22222222-2222-4222-8222-222222222222';

  const user: AuthenticatedUser = {
    id: 'creator-1',
    email: 'creator@example.com',
    systemRole: 'user' as AuthenticatedUser['systemRole'],
    mustSetPassword: false,
    emailVerified: true,
  };

  // The creator is a legitimate member of BOTH orgs — the binding, not the
  // membership, is what must refuse the cross-org request.
  function makeOrgs(): OrganizationsService {
    const membership = { role: OrgRole.OWNER, isActive: true };
    return {
      listForUser: jest.fn(async () => [
        { organization: { id: KEY_ORG } },
        { organization: { id: OTHER_ORG } },
      ]),
      findMembershipForAuth: jest.fn(async () => membership),
      findById: jest.fn(async (id: string) => ({ id, plan: 'professional' })),
    } as unknown as OrganizationsService;
  }

  function keyCtx(headerOrgId?: string): ExecutionContext {
    const req = {
      headers: headerOrgId ? { 'x-org-id': headerOrgId } : {},
      method: 'GET',
      path: '/v1/agent/screens',
      url: '/v1/agent/screens',
      user,
      apiKeyId: 'key-1',
      orgId: KEY_ORG, // pre-seeded by ApiKeyGuard
    };
    return {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
  }

  it('refuses an X-Org-Id for an org the key was not minted for', async () => {
    const guard = new TenantGuard(makeOrgs(), pricedConfig());
    await expect(guard.canActivate(keyCtx(OTHER_ORG))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('allows an X-Org-Id matching the key org', async () => {
    const guard = new TenantGuard(makeOrgs(), pricedConfig());
    await expect(guard.canActivate(keyCtx(KEY_ORG))).resolves.toBe(true);
  });

  it('defaults to the key org when no header is sent (no multi-org 400)', async () => {
    const orgs = makeOrgs();
    const guard = new TenantGuard(orgs, pricedConfig());
    const ctx = keyCtx();
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    const req = ctx.switchToHttp().getRequest<{ orgId?: string }>();
    expect(req.orgId).toBe(KEY_ORG);
    // The key's binding answers the org question — no membership enumeration.
    expect(orgs.listForUser).not.toHaveBeenCalled();
  });

  it('leaves JWT (non-key) header resolution unchanged', async () => {
    const guard = new TenantGuard(makeOrgs(), pricedConfig());
    const req = {
      headers: { 'x-org-id': OTHER_ORG },
      method: 'GET',
      path: '/v1/screens',
      url: '/v1/screens',
      user,
    };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });
});

/**
 * Workstream E — platform-moderation suspension. A suspended org is fully
 * blocked: EVERY method (reads included) is refused with a 403 whose body
 * carries `code: 'ORG_SUSPENDED'` and a generic message — the staff-internal
 * suspension reason must never leak to the suspended operator.
 */
describe('TenantGuard — ORG_SUSPENDED enforcement', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';

  const user: AuthenticatedUser = {
    id: 'user-1',
    email: 'member@example.com',
    systemRole: 'user' as AuthenticatedUser['systemRole'],
    mustSetPassword: false,
    emailVerified: true,
  };

  function makeOrgs(suspendedAt: Date | null): OrganizationsService {
    const organization = {
      id: ORG,
      plan: 'professional',
      suspendedAt,
      suspendedReason: suspendedAt ? 'internal: repeated DMCA strikes' : null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      freeExpiresAt: null,
    };
    const membership = { role: OrgRole.OWNER, isActive: true, organization };
    return {
      listForUser: jest.fn(async () => [{ organization }]),
      findMembershipForAuth: jest.fn(async () => membership),
      findById: jest.fn(async () => organization),
    } as unknown as OrganizationsService;
  }

  function ctxFor(method: string): ExecutionContext {
    const req = {
      headers: { 'x-org-id': ORG },
      method,
      path: '/v1/screens',
      url: '/v1/screens',
      user,
    };
    return {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
  }

  async function captureForbidden(
    guard: TenantGuard,
    method: string,
  ): Promise<Record<string, unknown>> {
    try {
      await guard.canActivate(ctxFor(method));
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ForbiddenException);
      return (error as ForbiddenException).getResponse() as Record<
        string,
        unknown
      >;
    }
    throw new Error('expected the guard to throw');
  }

  it('blocks a GET (reads included) on a suspended org with code ORG_SUSPENDED', async () => {
    const guard = new TenantGuard(makeOrgs(new Date('2026-06-12T00:00:00Z')), pricedConfig());
    const body = await captureForbidden(guard, 'GET');
    expect(body.code).toBe('ORG_SUSPENDED');
    expect(body.message).toBe(
      'This workspace has been suspended. Contact support.',
    );
  });

  it('blocks a mutation (POST) on a suspended org', async () => {
    const guard = new TenantGuard(makeOrgs(new Date('2026-06-12T00:00:00Z')), pricedConfig());
    const body = await captureForbidden(guard, 'POST');
    expect(body.code).toBe('ORG_SUSPENDED');
  });

  it('never leaks the internal suspension reason in the 403 body', async () => {
    const guard = new TenantGuard(makeOrgs(new Date('2026-06-12T00:00:00Z')), pricedConfig());
    const body = await captureForbidden(guard, 'GET');
    expect(JSON.stringify(body)).not.toContain('DMCA');
  });

  it('passes a non-suspended org untouched (no extra findById query)', async () => {
    const orgs = makeOrgs(null);
    const guard = new TenantGuard(orgs, pricedConfig());
    await expect(guard.canActivate(ctxFor('GET'))).resolves.toBe(true);
    // The org rode along on the membership join — no second lookup.
    expect(orgs.findById).not.toHaveBeenCalled();
  });
});

/**
 * Free-period lock ↔ checkout purchasability. The FREE_PERIOD_EXPIRED 403
 * points the operator at /billing to upgrade — so it must only fire while at
 * least one BILLING_PRICE_* checkout price is configured. With no price
 * configured (billing dark / stub without prices) every checkout 400s, and
 * the lock would be a dead end: it is suppressed instead.
 */
describe('TenantGuard — free-period lock vs checkout purchasability', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const EXPIRES_AT = new Date('2026-02-01T00:00:00.000Z'); // long past

  const user: AuthenticatedUser = {
    id: 'user-1',
    email: 'owner@example.com',
    systemRole: 'user' as AuthenticatedUser['systemRole'],
    mustSetPassword: false,
    emailVerified: true,
  };

  /** A FREE org whose complimentary period lapsed months ago. */
  function makeExpiredOrgs(): OrganizationsService {
    const organization = {
      id: ORG,
      plan: OrgPlan.FREE,
      suspendedAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      freeExpiresAt: EXPIRES_AT,
    };
    const membership = { role: OrgRole.OWNER, isActive: true, organization };
    return {
      listForUser: jest.fn(async () => [{ organization }]),
      findMembershipForAuth: jest.fn(async () => membership),
      findById: jest.fn(async () => organization),
    } as unknown as OrganizationsService;
  }

  function ctxFor(method: string, path = '/v1/screens'): ExecutionContext {
    const req = {
      headers: { 'x-org-id': ORG },
      method,
      path,
      url: path,
      user,
    };
    return {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
  }

  it('blocks a mutation with 403 FREE_PERIOD_EXPIRED when a checkout price IS configured (existing behavior pinned)', async () => {
    const guard = new TenantGuard(makeExpiredOrgs(), pricedConfig());
    let body: Record<string, unknown> | null = null;
    try {
      await guard.canActivate(ctxFor('POST'));
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ForbiddenException);
      body = (error as ForbiddenException).getResponse() as Record<string, unknown>;
    }
    expect(body).not.toBeNull();
    expect(body?.code).toBe(FREE_PERIOD_EXPIRED_CODE);
    expect(body?.freeExpiresAt).toBe(EXPIRES_AT.toISOString());
    expect(body?.upgradePath).toBe('/billing');
  });

  it('ALLOWS the same mutation while checkout is unpurchasable (no BILLING_PRICE_* configured)', async () => {
    const guard = new TenantGuard(makeExpiredOrgs(), pricedConfig({}));
    await expect(guard.canActivate(ctxFor('POST'))).resolves.toBe(true);
  });

  it('treats an empty-string price as unconfigured (still allowed)', async () => {
    const guard = new TenantGuard(
      makeExpiredOrgs(),
      pricedConfig({ BILLING_PRICE_STARTER: '   ' }),
    );
    await expect(guard.canActivate(ctxFor('POST'))).resolves.toBe(true);
  });

  it('leaves reads (GET) open on an expired org when priced (unchanged)', async () => {
    const guard = new TenantGuard(makeExpiredOrgs(), pricedConfig());
    await expect(guard.canActivate(ctxFor('GET'))).resolves.toBe(true);
  });

  it('keeps the /billing mutation exemption when priced (unchanged)', async () => {
    const guard = new TenantGuard(makeExpiredOrgs(), pricedConfig());
    await expect(
      guard.canActivate(ctxFor('POST', '/v1/billing/checkout')),
    ).resolves.toBe(true);
  });
});
