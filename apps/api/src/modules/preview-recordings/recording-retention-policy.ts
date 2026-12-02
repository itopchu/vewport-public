import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';

/** Milliseconds in one day — shared by the cutoff + expiry math. */
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Single source of truth for per-plan preview-recording retention.
 *
 * The per-plan day counts come from the `PREVIEW_RECORDING_RETENTION_*_DAYS`
 * env config (see `app.config.ts`). Extracting the lookup here means the
 * numbers are read once and shared by:
 *   - `PreviewRecordingsRetentionService` — the 24h eviction sweeper.
 *   - `PreviewRecordingsService` — to stamp `expiresAt` / `retentionDays`
 *     on every recording DTO so the dashboard can warn the user before
 *     a recording is auto-deleted.
 *
 * Keeping the policy in one provider guarantees the "auto-deletes in N
 * days" the UI shows can never drift from the window the sweeper
 * actually applies.
 */
@Injectable()
export class RecordingRetentionPolicy {
  private readonly retentionByPlan: Record<OrgPlan, number>;

  constructor(config: ConfigService<EnvConfig, true>) {
    const free = config.get('PREVIEW_RECORDING_RETENTION_FREE_DAYS', {
      infer: true,
    });
    const pro = config.get('PREVIEW_RECORDING_RETENTION_PRO_DAYS', {
      infer: true,
    });
    const biz = config.get('PREVIEW_RECORDING_RETENTION_BUSINESS_DAYS', {
      infer: true,
    });
    const ent = config.get('PREVIEW_RECORDING_RETENTION_ENTERPRISE_DAYS', {
      infer: true,
    });
    this.retentionByPlan = {
      [OrgPlan.FREE]: free,
      [OrgPlan.STARTER]: pro,
      [OrgPlan.PROFESSIONAL]: pro,
      [OrgPlan.CUSTOM]: pro,
      [OrgPlan.BUSINESS]: biz,
      [OrgPlan.ENTERPRISE]: ent,
    };
  }

  /**
   * Retention window, in days, for the given plan. An unknown plan
   * value falls back to the FREE (shortest) window — fail-safe: a
   * mis-configured plan never silently keeps recordings forever.
   */
  getRetentionDaysForPlan(plan: OrgPlan): number {
    return this.retentionByPlan[plan] ?? this.retentionByPlan[OrgPlan.FREE];
  }

  /**
   * ISO-8601 timestamp at which a recording created at `createdAt`
   * will be evicted by the retention sweep, given the owning org's
   * plan. Used to stamp `PreviewRecording.expiresAt`.
   */
  computeExpiresAt(createdAt: Date, plan: OrgPlan): string {
    const days = this.getRetentionDaysForPlan(plan);
    return new Date(createdAt.getTime() + days * MS_PER_DAY).toISOString();
  }
}
