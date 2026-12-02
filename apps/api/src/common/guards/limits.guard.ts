import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,

  Inject, Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import {
  PLAN_LIMIT_ERROR_CODE,
  type PlanLimitError,
  type PlanLimitKind,
} from '@vewport/shared-types';
import {
  CHECK_LIMIT_KEY,
  type CheckLimitMetadata,
} from '../decorators/check-limit.decorator';
import { PreviewRecording } from '../../modules/preview-recordings/entities/preview-recording.entity';
import { Design } from '../../modules/designs/entities/design.entity';
import {
  Organization,
  type OrganizationLimits,
} from '../../modules/organizations/entities/organization.entity';
import {
  effectiveLimitsFor,
} from '../../modules/organizations/organizations.service';
import { Screen } from '../../modules/screens/entities/screen.entity';
import { ScreenQuotaService } from '../../modules/screens/screen-quota.service';
import { StorageUsageService } from '../storage-usage/storage-usage.service';
import '../types/tenant-request';

// `toBillingPlan` / `nextTierFor` now live in `plan-limit.util.ts` (pure, no
// guard dependency). Imported for local use AND re-exported so existing
// importers (MembersService) keep their `limits.guard` import path; meanwhile
// ScreenQuotaService imports them from the util directly to stay out of the
// guard<->service import cycle.
import { nextTierFor, toBillingPlan } from './plan-limit.util';
import { SoftwareRightsService } from '../limits/software-rights.service';
export { nextTierFor, toBillingPlan };

/**
 * `OrganizationLimits.maxStorage` is expressed in MEGABYTES (see PLAN_LIMITS
 * in organizations.service.ts). Convert to bytes for storage-kind checks.
 */
function storageLimitBytes(limits: OrganizationLimits): number {
  const MB = 1024 * 1024;
  if (limits.maxStorage >= Number.MAX_SAFE_INTEGER / MB) {
    return Number.MAX_SAFE_INTEGER;
  }
  return limits.maxStorage * MB;
}

function capFor(
  kind: PlanLimitKind,
  limits: OrganizationLimits,
): number {
  switch (kind) {
    case 'screens':
      // Included screens + any paid per-screen add-on. Must match
      // ScreensService.create, or a customer who bought extra screens is
      // blocked from pairing them despite being billed for the capacity.
      return limits.maxScreens;
    case 'designs':
      return limits.maxDesigns;
    case 'storageBytes':
      return storageLimitBytes(limits);
    case 'previewRecordings':
      return limits.maxPreviewRecordings;
    default: {
      const _exhaustive: never = kind;
      return Number.MAX_SAFE_INTEGER;
    }
  }
}

@Injectable()
export class LimitsGuard implements CanActivate {
  private readonly logger = new Logger(LimitsGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(PreviewRecording)
    private readonly previewRecordingRepo: Repository<PreviewRecording>,
    private readonly storageUsage: StorageUsageService,
    // The `screens` kind no longer counts created rows — it counts PAIRED
    // displays (paired screens + paired tiles) via the single canonical helper.
    // Injected (not ScreensService) so the guard stays free of the
    // guard<->service import cycle.
    private readonly screenQuota: ScreenQuotaService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const meta = this.reflector.getAllAndOverride<CheckLimitMetadata | undefined>(
      CHECK_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!meta) {
      // No @CheckLimit — guard is a passthrough.
      return true;
    }

    const req = context.switchToHttp().getRequest<Request>();
    const orgId = req.orgId;
    if (!orgId) {
      // TenantGuard must run first.
      this.logger.warn(
        'LimitsGuard invoked without orgId — ensure TenantGuard precedes it',
      );
      throw new ForbiddenException(
        'Organization context missing — TenantGuard must run before LimitsGuard',
      );
    }

    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new ForbiddenException('Organization ' + orgId + ' not found');
    }

    const limits = effectiveLimitsFor(org, this.softwareRights);
    const billingPlan = toBillingPlan(org.plan);
    const limit = capFor(meta.kind, limits);

    // Enterprise gets MAX_SAFE_INTEGER as its cap — short-circuit to avoid a
    // useless count query when we know the answer up front.
    if (limit >= Number.MAX_SAFE_INTEGER) {
      return true;
    }

    const current = await this.currentUsage(meta.kind, orgId);

    let incoming = 0;
    if (meta.incomingSizeHeader) {
      const headerValue = req.headers[meta.incomingSizeHeader.toLowerCase()];
      const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
      if (typeof raw === 'string' && raw.length > 0) {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          incoming = parsed;
        }
      }
    }

    if (current + incoming >= limit) {
      const suggested = nextTierFor(billingPlan);
      const payload: PlanLimitError = {
        code: PLAN_LIMIT_ERROR_CODE,
        limit,
        current,
        plan: billingPlan,
        kind: meta.kind,
        upgradePath: '/billing?suggested=' + suggested,
      };
      this.logger.warn(
        'Org ' + orgId + ' blocked by LimitsGuard on ' + meta.kind +
          ' (' + current + '/' + limit + ', plan=' + billingPlan + ')',
      );
      throw new ForbiddenException(payload);
    }

    return true;
  }

  private async currentUsage(kind: PlanLimitKind, orgId: string): Promise<number> {
    switch (kind) {
      case 'screens':
        // PAIRED-display basis: the cap counts displays that hold a device
        // token (paired non-sample screens + paired video-wall tiles), NOT
        // created drafts — creation is free, the cap bites at pair/bind time.
        // Delegated to the single canonical counter so this guard and the
        // pair-time assertion can never disagree about "how many are paired".
        return this.screenQuota.countPairedDisplays(orgId);
      case 'designs':
        return this.designRepo.count({
          where: { organizationId: orgId, isSample: false },
        });
      case 'storageBytes':
        // True footprint: media bytes + structural design/composition/playlist/
        // video-wall bytes + recording bytes (referenced media counted once).
        return this.storageUsage.usedBytes(orgId);
      case 'previewRecordings':
        return this.previewRecordingRepo.count({ where: { organizationId: orgId } });
      default: {
        const _exhaustive: never = kind;
        return 0;
      }
    }
  }
}
