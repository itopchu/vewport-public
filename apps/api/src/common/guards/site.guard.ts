import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { Request } from 'express';
import { SITE_HEADER } from '@vewport/shared-types';
import { SitesService } from '../../modules/sites/sites.service';
import '../types/tenant-request';

/**
 * Resolves and validates the active **site** for site-scoped routes. Runs AFTER
 * `TenantGuard` (which sets `req.orgId`) and mirrors its shape:
 *
 *  - With an `X-Site-Id` header: the value must be a UUID naming a site that
 *    belongs to `req.orgId`. A header for a foreign org's site is refused with
 *    403 — the second half of two-level tenant isolation (org × site).
 *  - Without the header: defaults to the org's primary (default) site, so
 *    single-site clients never need to send it.
 *
 * The resolved id is stashed on `req.siteId` for the `@Site()` decorator.
 */
@Injectable()
export class SiteGuard implements CanActivate {
  private readonly logger = new Logger(SiteGuard.name);

  constructor(private readonly sites: SitesService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();

    const orgId = req.orgId;
    if (!orgId) {
      throw new InternalServerErrorException(
        'SiteGuard requires TenantGuard to run before it on the route',
      );
    }

    const headerValue = req.headers[SITE_HEADER];
    const headerSiteId = Array.isArray(headerValue) ? headerValue[0] : headerValue;

    if (typeof headerSiteId === 'string' && headerSiteId.trim().length > 0) {
      const trimmed = headerSiteId.trim();
      if (!isUUID(trimmed)) {
        throw new BadRequestException('X-Site-Id header must be a valid UUID');
      }
      const site = await this.sites.findEntityForOrg(orgId, trimmed);
      if (!site) {
        this.logger.warn(
          'Denying site access for org ' + orgId + ' on site ' + trimmed + ' (not in org)',
        );
        throw new ForbiddenException('Site is not part of this organization');
      }
      req.siteId = site.id;
    } else {
      // No header — fall back to the org's primary site (created lazily if the
      // org somehow has none, so a request can never be left without a site).
      req.siteId = await this.sites.resolveDefaultSiteId(orgId);
    }

    return true;
  }
}
