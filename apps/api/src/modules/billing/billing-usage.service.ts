import { Injectable, Logger, NotFoundException ,
  Inject, Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { UsageKind, UsageSnapshot } from '@vewport/shared-types';
import { StorageUsageService } from '../../common/storage-usage/storage-usage.service';
import {
  Organization,
  type OrganizationLimits,
} from '../organizations/entities/organization.entity';
import {
  effectiveLimitsFor,
} from '../organizations/organizations.service';
import { ScreenQuotaService } from '../screens/screen-quota.service';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

/**
 * `OrganizationLimits.maxStorage` is expressed in MEGABYTES (see PLAN_LIMITS
 * in organizations.service.ts). The storage usage figure is in BYTES, so the
 * cap must be converted to bytes to be comparable. Mirrors the identical
 * helper in `LimitsGuard` so the nudge and the hard guard agree to the byte.
 */
function storageLimitBytes(limits: OrganizationLimits): number {
  const MB = 1024 * 1024;
  if (limits.maxStorage >= Number.MAX_SAFE_INTEGER / MB) {
    return Number.MAX_SAFE_INTEGER;
  }
  return limits.maxStorage * MB;
}

/**
 * The cap for one usage kind, derived from the SAME sources the `LimitsGuard`
 * reads — screens uses `effectiveScreenLimit` (included + paid add-on),
 * storage converts `maxStorage` (MB) to bytes. Keeping this in lockstep with
 * the guard guarantees the nudge never claims headroom the guard would block
 * (or vice-versa).
 */
function capFor(
  kind: UsageKind,
  limits: OrganizationLimits,
): number {
  switch (kind) {
    case 'screens':
      return limits.maxScreens;
    case 'storageBytes':
      return storageLimitBytes(limits);
    default: {
      const _exhaustive: never = kind;
      return Number.MAX_SAFE_INTEGER;
    }
  }
}

/**
 * Computes an integer 0–100 fill percentage for a quota. An unlimited cap
 * (the `Number.MAX_SAFE_INTEGER` sentinel) reports 0 so an unbounded quota
 * never trips the in-app "approaching limit" nudge. A zero cap also reports 0
 * (a plan with no allowance of a kind has nothing to nudge toward). Otherwise
 * it is `round(current / limit * 100)`, NOT clamped — a genuine over-limit
 * state reports its honest figure (≥ 100); the UI band logic decides display.
 */
function pctFor(current: number, limit: number): number {
  if (!Number.isFinite(limit) || limit >= Number.MAX_SAFE_INTEGER || limit <= 0) {
    return 0;
  }
  const safeCurrent = Number.isFinite(current) && current > 0 ? current : 0;
  return Math.round((safeCurrent / limit) * 100);
}

/**
 * Read-only usage reporter behind `GET /v1/billing/usage`.
 *
 * It powers the gentle, customer-friendly in-app expansion nudge: a value-
 * framed banner that appears as an org approaches a quota. It NEVER blocks
 * anything and NEVER throws on an over-limit reading — it just reports the
 * current consumption of the two metered quotas (screens / storage) from the
 * exact same counting the enforcing `LimitsGuard` uses:
 *   - screens : PAIRED displays — paired non-sample screens + paired tiles
 *   - storage : the true footprint via {@link StorageUsageService.usedBytes}
 *               (media + structural docs; sample content already excluded)
 * Team membership is unlimited on every plan (ADR-174) and is not metered.
 */
@Injectable()
export class BillingUsageService {
  private readonly logger = new Logger(BillingUsageService.name);

  constructor(
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    private readonly storageUsage: StorageUsageService,
    // Screens usage now reflects PAIRED displays (paired screens + paired tiles)
    // via the single canonical counter — same basis the enforcing guard uses, so
    // the nudge can never claim headroom the cap would deny.
    private readonly screenQuota: ScreenQuotaService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  /**
   * Returns the org's current usage of every metered quota. Tenant-isolated:
   * every count/aggregate is scoped to `orgId`. Throws only when the org does
   * not exist — an over-limit org is reported, not rejected.
   */
  async getUsage(orgId: string): Promise<UsageSnapshot> {
    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization ' + orgId + ' not found');
    }

    const limits = effectiveLimitsFor(org, this.softwareRights);

    const [screensUsed, storageUsed] = await Promise.all([
      // PAIRED-display basis (paired non-sample screens + paired video-wall
      // tiles) — the canonical counter, matching LimitsGuard so the nudge counts
      // exactly what the cap enforces.
      this.screenQuota.countPairedDisplays(orgId),
      // True footprint: media bytes + structural design/composition/playlist/
      // video-wall bytes + recording bytes (referenced media counted once,
      // sample content already excluded inside the service).
      this.storageUsage.usedBytes(orgId),
    ]);

    const screensLimit = capFor('screens', limits);
    const storageLimit = capFor('storageBytes', limits);

    return [
      {
        kind: 'screens',
        current: screensUsed,
        limit: screensLimit,
        pct: pctFor(screensUsed, screensLimit),
      },
      {
        kind: 'storageBytes',
        current: storageUsed,
        limit: storageLimit,
        pct: pctFor(storageUsed, storageLimit),
      },
    ];
  }
}
