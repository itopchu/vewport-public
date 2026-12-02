import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrgPlan } from '@vewport/shared-types';
import type { OrganizationLimits } from '../organizations/entities/organization.entity';
import {
  getEffectivePlanLimits,
  setPlanLimitOverrides,
} from '../organizations/organizations.service';
import {
  getConfiguredRetentionDays,
  setRetentionDaysOverride,
} from '../organizations/organization-retention.service';
import { PlatformSetting } from './entities/platform-setting.entity';

const PLAN_LIMITS_KEY = 'plan-limits';
const RETENTION_DAYS_KEY = 'retention-days';
const MIN_RETENTION_DAYS = 1;
const MAX_RETENTION_DAYS = 3650;

export type PlanLimitOverrides = Partial<
  Record<OrgPlan, Partial<OrganizationLimits>>
>;

/**
 * Owns super-admin-editable platform config. On boot it loads the
 * persisted plan-limit overrides into the (synchronous) enforcement
 * path via `setPlanLimitOverrides`, so the rest of the app keeps using
 * `defaultLimitsFor` unchanged. Edits persist + re-apply immediately —
 * no deploy needed.
 */
@Injectable()
export class PlatformSettingsService implements OnModuleInit {
  private readonly logger = new Logger(PlatformSettingsService.name);

  constructor(
    @InjectRepository(PlatformSetting)
    private readonly repo: Repository<PlatformSetting>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const overrides = await this.loadOverrides();
      setPlanLimitOverrides(overrides);
      const n = Object.keys(overrides).length;
      this.logger.log(
        n > 0
          ? `Loaded plan-limit overrides for ${n} plan(s)`
          : 'No plan-limit overrides — using built-in defaults',
      );
    } catch (err: unknown) {
      // Never let a settings-load failure stop boot — fall back to the
      // built-in PLAN_LIMITS constants.
      this.logger.error(
        'Failed to load plan-limit overrides; using defaults: ' +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    try {
      const row = await this.repo.findOne({
        where: { key: RETENTION_DAYS_KEY },
      });
      const days = (row?.value as { days?: unknown } | undefined)?.days;
      if (typeof days === 'number') {
        setRetentionDaysOverride(days);
        this.logger.log('Loaded retention window override: ' + days + 'd');
      }
    } catch (err: unknown) {
      this.logger.error(
        'Failed to load retention-days override; using default: ' +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async loadOverrides(): Promise<PlanLimitOverrides> {
    const row = await this.repo.findOne({ where: { key: PLAN_LIMITS_KEY } });
    if (!row || row.value === null || typeof row.value !== 'object') {
      return {};
    }
    return row.value as PlanLimitOverrides;
  }

  getEffectivePlanLimits(): Record<OrgPlan, OrganizationLimits> {
    return getEffectivePlanLimits();
  }

  /**
   * Merge a partial limit set for one plan into the persisted overrides,
   * re-apply to the live enforcement path, and return the new effective
   * limits for every plan.
   */
  async updatePlanLimits(
    plan: OrgPlan,
    patch: Partial<OrganizationLimits>,
  ): Promise<Record<OrgPlan, OrganizationLimits>> {
    const current = await this.loadOverrides();
    const next: PlanLimitOverrides = {
      ...current,
      [plan]: { ...(current[plan] ?? {}), ...patch },
    };
    await this.repo.save(
      this.repo.create({ key: PLAN_LIMITS_KEY, value: next }),
    );
    setPlanLimitOverrides(next);
    this.logger.log(
      'Plan-limit override updated for ' +
        plan +
        ': ' +
        JSON.stringify(patch),
    );
    return getEffectivePlanLimits();
  }

  /** Effective post-cancellation retention window (days). */
  getRetentionDays(): number {
    return getConfiguredRetentionDays();
  }

  /**
   * Persist + apply the retention window. Validated 1–3650 days; the
   * constant default stays the fallback for any out-of-range value.
   */
  async updateRetentionDays(days: number): Promise<number> {
    if (
      !Number.isInteger(days) ||
      days < MIN_RETENTION_DAYS ||
      days > MAX_RETENTION_DAYS
    ) {
      throw new BadRequestException(
        `Retention window must be an integer ${MIN_RETENTION_DAYS}–${MAX_RETENTION_DAYS} days`,
      );
    }
    await this.repo.save(
      this.repo.create({ key: RETENTION_DAYS_KEY, value: { days } }),
    );
    setRetentionDaysOverride(days);
    this.logger.warn('Retention window set to ' + days + ' days');
    return getConfiguredRetentionDays();
  }
}
