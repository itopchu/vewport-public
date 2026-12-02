import 'reflect-metadata';
import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import { SiteGuard } from '../site.guard';
import type { SitesService } from '../../../modules/sites/sites.service';
import type { SiteEntity } from '../../../modules/sites/entities/site.entity';

/**
 * Cross-site tenant isolation for SiteGuard — the second half of two-level
 * isolation (org × site). The guard runs AFTER TenantGuard (which sets
 * `req.orgId`) and must:
 *   - accept an `X-Site-Id` naming a site of the request's org,
 *   - refuse an `X-Site-Id` naming a site of a DIFFERENT org (403),
 *   - reject a non-UUID header (400),
 *   - fall back to the org's default site when the header is absent,
 *   - refuse to run if TenantGuard hasn't set `req.orgId` (misconfiguration).
 */
describe('SiteGuard — cross-site isolation', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const SITE_IN_ORG = '33333333-3333-4333-8333-333333333333';
  const FOREIGN_SITE = '44444444-4444-4444-8444-444444444444';
  const DEFAULT_SITE = '55555555-5555-4555-8555-555555555555';

  /**
   * `findEntityForOrg` is the authority: it only ever returns a site when it
   * belongs to the queried org, so a foreign site resolves to null (→ 403).
   */
  function makeSites(): SitesService {
    return {
      findEntityForOrg: jest.fn(async (orgId: string, id: string) =>
        orgId === ORG && id === SITE_IN_ORG
          ? ({ id: SITE_IN_ORG, organizationId: ORG } as SiteEntity)
          : null,
      ),
      resolveDefaultSiteId: jest.fn(async () => DEFAULT_SITE),
    } as unknown as SitesService;
  }

  function ctx(headers: Record<string, string>, orgId: string | undefined = ORG): {
    context: ExecutionContext;
    req: { orgId?: string; siteId?: string };
  } {
    const req: { orgId?: string; siteId?: string; headers: Record<string, string> } = {
      orgId,
      headers,
    };
    return {
      context: {
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext,
      req,
    };
  }

  it('accepts an X-Site-Id that belongs to the org and stashes it', async () => {
    const guard = new SiteGuard(makeSites());
    const { context, req } = ctx({ 'x-site-id': SITE_IN_ORG });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.siteId).toBe(SITE_IN_ORG);
  });

  it('refuses an X-Site-Id for a site in a DIFFERENT org (403)', async () => {
    const guard = new SiteGuard(makeSites());
    const { context } = ctx({ 'x-site-id': FOREIGN_SITE });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('rejects a non-UUID X-Site-Id (400)', async () => {
    const guard = new SiteGuard(makeSites());
    const { context } = ctx({ 'x-site-id': 'not-a-uuid' });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('falls back to the org default site when no header is sent', async () => {
    const sites = makeSites();
    const guard = new SiteGuard(sites);
    const { context, req } = ctx({});
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.siteId).toBe(DEFAULT_SITE);
    expect(sites.resolveDefaultSiteId).toHaveBeenCalledWith(ORG);
    // A header-less request never touches the validation path.
    expect(sites.findEntityForOrg).not.toHaveBeenCalled();
  });

  it('refuses to run when TenantGuard has not set req.orgId', async () => {
    const guard = new SiteGuard(makeSites());
    // Build a request with NO orgId at all (TenantGuard never ran).
    const req = { headers: { 'x-site-id': SITE_IN_ORG } };
    const context = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});
