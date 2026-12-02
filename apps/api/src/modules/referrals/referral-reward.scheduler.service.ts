import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SweepCoordinatorService } from '../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../config/app.config';
import { ReferralsService } from './referrals.service';

/** Reward sweep cadence — hourly. */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** First tick is delayed so it never collides with cold-start boot work. */
const FIRST_SWEEP_DELAY_MS = 90 * 1000;

/**
 * Hourly background sweeper that turns qualified referrals into rewards.
 *
 * Mirrors {@link OrganizationRetentionService}'s lifecycle exactly: an
 * `unref`'d `setInterval` plus a one-shot staggered first tick, both cleared
 * on destroy, every tick wrapped so a thrown error is logged rather than left
 * as an unhandled rejection. The heavy lifting (locking, cap checks, the
 * idempotent reward grant) lives in {@link ReferralsService.qualifyAndReward};
 * this class is purely the scheduler around it.
 */
@Injectable()
export class ReferralRewardSchedulerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ReferralRewardSchedulerService.name);
  private sweepHandle: NodeJS.Timeout | null = null;
  private firstSweepHandle: NodeJS.Timeout | null = null;

  constructor(
    private readonly referrals: ReferralsService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly sweeps: SweepCoordinatorService,
  ) {}

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'ReferralRewardSchedulerService not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs a
    // given sweep; siblings skip silently. Redis down → fail-open (all run).
    this.sweepHandle = setInterval(() => {
      void this.sweeps
        .withLeaderLock('referral-reward', SWEEP_INTERVAL_MS, () =>
          this.runSweep(),
        )
        .catch((err: unknown) => {
          this.logger.error(
            'reward sweep tick failed: ' +
              (err instanceof Error ? err.message : String(err)),
          );
        });
    }, SWEEP_INTERVAL_MS);
    this.sweepHandle.unref?.();

    this.firstSweepHandle = setTimeout(() => {
      void this.sweeps
        .withLeaderLock('referral-reward', SWEEP_INTERVAL_MS, () =>
          this.runSweep(),
        )
        .catch((err: unknown) => {
          this.logger.error(
            'first reward sweep failed: ' +
              (err instanceof Error ? err.message : String(err)),
          );
        });
    }, FIRST_SWEEP_DELAY_MS);
    this.firstSweepHandle.unref?.();

    this.logger.log(
      'ReferralRewardSchedulerService scheduled — first sweep in ' +
        FIRST_SWEEP_DELAY_MS / 1000 +
        's, then hourly',
    );
  }

  onModuleDestroy(): void {
    if (this.sweepHandle) clearInterval(this.sweepHandle);
    if (this.firstSweepHandle) clearTimeout(this.firstSweepHandle);
    this.sweepHandle = null;
    this.firstSweepHandle = null;
  }

  /** Run one reward pass and log a one-line summary of the outcome. */
  private async runSweep(): Promise<void> {
    const result = await this.referrals.qualifyAndReward();
    if (
      result.examined === 0 &&
      result.rewarded === 0 &&
      result.voided === 0 &&
      result.errors.length === 0
    ) {
      // Quiet path — nothing due. Keep at debug so the log isn't noisy hourly.
      this.logger.debug('reward sweep: nothing due');
      return;
    }
    this.logger.log(
      'reward sweep: ' +
        result.examined +
        ' examined, ' +
        result.rewarded +
        ' rewarded, ' +
        result.voided +
        ' voided, ' +
        result.errors.length +
        ' errors',
    );
  }
}
