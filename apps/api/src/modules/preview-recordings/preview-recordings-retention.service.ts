import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrgPlan } from '@vewport/shared-types';
import { SweepCoordinatorService } from '../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../config/app.config';
import { Organization } from '../organizations/entities/organization.entity';
import { PreviewRecordingsService } from './preview-recordings.service';
import { RecordingRetentionPolicy } from './recording-retention-policy';

/** 24h between sweeps — recording deletion has 24h tolerance. */
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Delay the first sweep so it runs after the api is fully booted. */
const FIRST_SWEEP_DELAY_MS = 60 * 1000;

/** Aggregated outcome of one full sweep across every org. */
export interface SweepResult {
  orgsProcessed: number;
  totalEvicted: number;
  errors: ReadonlyArray<{ orgId: string; message: string }>;
}

/**
 * Session 7.4 Track C — periodic sweeper that walks every org and
 * delegates per-plan retention to
 * `PreviewRecordingsService.evictExpired(orgId, days)`.
 *
 * Lifecycle:
 *   - On `OnModuleInit`: schedules a recurring `setInterval(24h)` and
 *     a one-shot `setTimeout(60s)` for the initial post-boot sweep.
 *     Both timers are `.unref()`'d so they never keep Node alive past
 *     graceful shutdown.
 *   - On `OnModuleDestroy`: clears both handles.
 *
 * Per-org failures are isolated — one org's exception never aborts
 * the rest of the sweep, and the failure is reported in
 * `SweepResult.errors`.
 */
@Injectable()
export class PreviewRecordingsRetentionService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PreviewRecordingsRetentionService.name);
  private sweepHandle: NodeJS.Timeout | null = null;
  private firstSweepHandle: NodeJS.Timeout | null = null;

  constructor(
    private readonly recordings: PreviewRecordingsService,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    private readonly retentionPolicy: RecordingRetentionPolicy,
    private readonly config: ConfigService<EnvConfig, true>,
    // Constructor params only ever GROW AT THE END — the positional mocks in
    // the unit tests rely on it.
    private readonly sweeps: SweepCoordinatorService,
  ) {}

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'PreviewRecordingsRetentionService not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs a
    // given sweep; siblings skip silently. Redis down → fail-open (all run).
    this.sweepHandle = setInterval(() => {
      void this.sweeps
        .withLeaderLock('preview-recordings-retention', SWEEP_INTERVAL_MS, () =>
          this.sweep(),
        )
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error('sweep tick failed: ' + msg);
        });
    }, SWEEP_INTERVAL_MS);
    this.sweepHandle.unref?.();

    this.firstSweepHandle = setTimeout(() => {
      void this.sweeps
        .withLeaderLock('preview-recordings-retention', SWEEP_INTERVAL_MS, () =>
          this.sweep(),
        )
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error('first sweep failed: ' + msg);
        });
    }, FIRST_SWEEP_DELAY_MS);
    this.firstSweepHandle.unref?.();

    this.logger.log(
      'PreviewRecordingsRetentionService scheduled — first sweep in ' +
        FIRST_SWEEP_DELAY_MS / 1000 +
        's, then every ' +
        SWEEP_INTERVAL_MS / (60 * 60 * 1000) +
        'h',
    );
  }

  onModuleDestroy(): void {
    if (this.sweepHandle) {
      clearInterval(this.sweepHandle);
    }
    if (this.firstSweepHandle) {
      clearTimeout(this.firstSweepHandle);
    }
    this.sweepHandle = null;
    this.firstSweepHandle = null;
  }

  /**
   * One sweep across every org. Public so tests + the smoke script
   * can drive it directly without waiting for the timer.
   */
  async sweep(): Promise<SweepResult> {
    const orgs = await this.orgRepo.find({ select: ['id', 'plan'] });
    let totalEvicted = 0;
    const errors: Array<{ orgId: string; message: string }> = [];
    for (const org of orgs) {
      try {
        const days = this.retentionPolicy.getRetentionDaysForPlan(org.plan);
        const evicted = await this.recordings.evictExpired(org.id, days);
        totalEvicted += evicted;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error('sweep: org ' + org.id + ' failed: ' + msg);
        errors.push({ orgId: org.id, message: msg });
      }
    }
    this.logger.log(
      'sweep complete: ' +
        orgs.length +
        ' orgs processed, ' +
        totalEvicted +
        ' recordings evicted, ' +
        errors.length +
        ' errors',
    );
    return { orgsProcessed: orgs.length, totalEvicted, errors };
  }

  /**
   * Public — exposed so the smoke script + tests can mirror the policy.
   * Delegates to {@link RecordingRetentionPolicy} so the eviction window
   * and the `expiresAt` the api surfaces to the UI can never drift apart.
   */
  getRetentionDaysForPlan(plan: OrgPlan): number {
    return this.retentionPolicy.getRetentionDaysForPlan(plan);
  }
}
