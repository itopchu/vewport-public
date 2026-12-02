import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,

  Inject, Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import type { Request } from 'express';
import type { EnvConfig } from '../../config/app.config';
import { isCheckoutPurchasable } from '../../modules/billing/billing-purchasability.util';
import {
  isFreeExpired,
  resolveFreeExpiresAt,
  OrganizationsService,
} from '../../modules/organizations/organizations.service';
import {
  FREE_PERIOD_EXPIRED_CODE,
  ORG_SUSPENDED_CODE,
  type FreePeriodExpiredError,
  type OrgSuspendedError,
} from '@vewport/shared-types';
import type { AuthenticatedUser } from '../../modules/auth/types/authenticated-user';
import '../types/tenant-request';
import { SoftwareRightsService } from '../limits/software-rights.service';

const ORG_HEADER = 'x-org-id';

@Injectable()
export class TenantGuard implements CanActivate {
  private readonly logger = new Logger(TenantGuard.name);

  /**
   * Whether at least one BILLING_PRICE_* checkout price is configured.
   * Env-derived, so fixed for the process lifetime — computed once at boot.
   * While false, the free-period-expiry 403 below is suppressed: it would
   * point the operator at an "Upgrade" flow where every checkout 400s
   * (see billing-purchasability.util.ts for the full rationale).
   */
  private readonly checkoutPurchasable: boolean;

  constructor(
    private readonly organizations: OrganizationsService,
    config: ConfigService<EnvConfig, true>,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {
    this.checkoutPurchasable = isCheckoutPurchasable(config);
    if (!this.checkoutPurchasable) {
      // Once per boot (not per request): make the suppressed lock auditable.
      this.logger.log(
        'Free-period expiry lock SUSPENDED: no BILLING_PRICE_* checkout price is configured, ' +
          'so an expired org could not purchase an upgrade. Configure a checkout price to re-arm it.',
      );
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthenticatedUser }>();

    const user = req.user;
    if (!user) {
      throw new UnauthorizedException(
        'Authentication required for tenant-scoped route — JwtAuthGuard must run before TenantGuard',
      );
    }

    // Federated accounts that still owe a local password are gated to
    // /set-password SERVER-SIDE, not just by the web AuthGate: refuse every
    // tenant-scoped mutation until they choose a password. Reads (GET/HEAD/
    // OPTIONS) stay open so they can still see their workspace, and the
    // /set-password + logout routes are user-scoped (not behind TenantGuard),
    // so they remain reachable.
    if (user.mustSetPassword) {
      const m = req.method.toUpperCase();
      if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
        throw new ForbiddenException({
          code: 'PASSWORD_REQUIRED',
          message: 'Set a password for your account before making changes',
        });
      }
    }

    // ADR 196 — unverified mailboxes are gated exactly like mustSetPassword:
    // the web AuthGate sends them to /verify-email/pending, and this refusal
    // makes the gate hold server-side too. Reads stay open (they can look at
    // their workspace); every tenant-scoped mutation is refused until an
    // emailed verification (or password-reset) token proves the mailbox. The
    // escape hatches — /auth/verify-email, /users/me/resend-verification,
    // logout — are user-scoped routes that never pass through TenantGuard.
    if (!user.emailVerified) {
      const m = req.method.toUpperCase();
      if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
        throw new ForbiddenException({
          code: 'EMAIL_VERIFICATION_REQUIRED',
          message: 'Verify your email address before making changes',
        });
      }
    }

    // A key-authenticated request is BOUND to the key's organization —
    // ApiKeyGuard pre-seeded req.orgId with it. Capture that binding BEFORE
    // the header resolution below: the key's creator may be a member of other
    // orgs too, so an X-Org-Id naming one of those would otherwise pass the
    // membership check and grant the key cross-org access it was never
    // minted for.
    const apiKeyBoundOrgId = req.apiKeyId ? req.orgId : undefined;

    const headerValue = req.headers[ORG_HEADER];
    const headerOrgId = Array.isArray(headerValue) ? headerValue[0] : headerValue;

    let orgId: string;
    if (typeof headerOrgId === 'string' && headerOrgId.trim().length > 0) {
      const trimmed = headerOrgId.trim();
      if (!isUUID(trimmed)) {
        throw new BadRequestException('X-Org-Id header must be a valid UUID');
      }
      if (apiKeyBoundOrgId && trimmed !== apiKeyBoundOrgId) {
        this.logger.warn(
          'Refusing API key ' + req.apiKeyId + ' bound to org ' + apiKeyBoundOrgId +
            ' for X-Org-Id ' + trimmed,
        );
        throw new ForbiddenException('API key is not valid for this organization');
      }
      orgId = trimmed;
    } else if (apiKeyBoundOrgId) {
      // No header on a key-auth request: the key's own org is the only org it
      // can act in, so default to it (a key never needs X-Org-Id).
      orgId = apiKeyBoundOrgId;
    } else {
      const memberships = await this.organizations.listForUser(user.id);
      if (memberships.length === 0) {
        throw new ForbiddenException('User does not belong to any active organization');
      }
      if (memberships.length > 1) {
        throw new BadRequestException(
          'X-Org-Id header is required when the user belongs to multiple organizations',
        );
      }
      orgId = memberships[0].organization.id;
    }

    // Auth-pair cached resolution (SECURITY.md I-32): served from a 30s-TTL
    // Redis snapshot when warm, falling open to the DB join (membership + org
    // in ONE query) otherwise. Every check below runs against whichever
    // source answered — a membership/suspension write may lag ≤30s
    // (owner-accepted), bounded further by the write-side DELs listed in
    // I-32. An absent/inactive membership is always DB-authoritative.
    const membership = await this.organizations.findMembershipForAuth(
      user.id,
      orgId,
    );
    if (!membership) {
      this.logger.warn(
        'Denying tenant access for user ' + user.id + ' on org ' + orgId + ' (no active membership)',
      );
      throw new ForbiddenException('User is not an active member of this organization');
    }

    req.orgId = orgId;
    req.orgRole = membership.role;
    req.membership = membership;

    // Defensive: relations hydration should always populate this; fall back
    // to an explicit load so a future findMembership change can't silently
    // disable the suspension / free-expiry checks.
    const org =
      membership.organization ?? (await this.organizations.findById(orgId));

    // Platform-moderation suspension (Workstream E): a suspended org is
    // fully blocked — EVERY method including reads — until platform staff
    // un-suspend it. The body is deliberately generic: the staff-internal
    // suspension reason must never leak to the suspended operator.
    if (org.suspendedAt !== null && org.suspendedAt !== undefined) {
      this.logger.warn(
        'Org ' + orgId + ' blocked by platform suspension on ' +
          req.method + ' ' + (req.path ?? req.url ?? ''),
      );
      const payload: OrgSuspendedError = {
        code: ORG_SUSPENDED_CODE,
        message: 'This workspace has been suspended. Contact support.',
      };
      throw new ForbiddenException(payload);
    }

    // FREE 1-month complimentary period: once it lapses, the org's content is
    // PRESERVED but mutations are refused until they upgrade. Reads (GET) and
    // billing routes stay open so they can still see their work and upgrade.
    // Clearing onboarding samples is also allowed through (PRECISE path match,
    // not a broad /onboarding bypass) so a lapsed FREE org can still tidy up
    // the seeded starter content — that is housekeeping, not new work.
    const method = req.method.toUpperCase();
    const isMutation =
      method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
    const path = req.path ?? req.url ?? '';
    const isFreePeriodAllowed =
      path.includes('/billing') || path.endsWith('/onboarding/clear-samples');
    // The lock only arms while checkout is PURCHASABLE: with no
    // BILLING_PRICE_* configured (billing dark / stub without prices) the
    // 403's "upgrade" pointer would be a dead end — every checkout 400s —
    // so expiry is not enforced until billing is actually sellable.
    // (Suppression is logged once at boot in the constructor.)
    if (isMutation && !isFreePeriodAllowed && this.checkoutPurchasable) {
      if (isFreeExpired(org) && !this.softwareRights?.hasPurchasedVersion()) {
        const expiresAt = resolveFreeExpiresAt(org);
        this.logger.warn(
          'Org ' + orgId + ' blocked by free-period expiry on ' + method + ' ' + path,
        );
        const payload: FreePeriodExpiredError = {
          code: FREE_PERIOD_EXPIRED_CODE,
          freeExpiresAt: (expiresAt ?? new Date()).toISOString(),
          upgradePath: '/billing',
        };
        throw new ForbiddenException(payload);
      }
    }

    return true;
  }
}
