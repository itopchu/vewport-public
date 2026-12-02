import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,

  Inject, Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { SweepCoordinatorService } from '../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../config/app.config';
import { Organization } from '../organizations/entities/organization.entity';
import { effectiveScreenLimit } from '../organizations/organizations.service';
import { Screen } from '../screens/entities/screen.entity';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { ScreensService } from '../screens/screens.service';
import {
  dunningDowngradedEmail,
  dunningFinalWarningEmail,
  dunningReminderEmail,
  screenQuotaEnforcedEmail,
  screenQuotaExceededEmail,
} from '../lifecycle/email-templates';
import { BillingService, formatEmailDate } from './billing.service';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

const SWEEP_INTERVAL_MS = 60 * 60 * 1000; // hourly
const FIRST_SWEEP_DELAY_MS = 2 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Days into the dunning window at which the stage-2 reminder fires. */
const DUNNING_REMINDER_DAY = 7;

/** Whole days elapsed from `since` to `now` (0 during the first day). */
function daysSince(since: Date, now: Date): number {
  return Math.floor((now.getTime() - since.getTime()) / DAY_MS);
}

export interface BillingGraceSweepResult {
  /** Stage-2 day-7 dunning reminders sent (org count). */
  dunningReminders: number;
  /** Stage-3 final warnings sent (org count). */
  dunningFinalWarnings: number;
  /** Orgs downgraded to FREE because the dunning grace lapsed. */
  dunningDowngrades: number;
  /** Orgs newly stamped as over their screen quota. */
  quotaStamped: number;
  /** Screens disabled across all orgs whose quota grace lapsed. */
  screensDisabled: number;
  /** Orgs whose over-quota stamp was cleared (back under the limit). */
  quotaCleared: number;
}

/**
 * Hourly billing-grace sweep — the enforcement half of the dunning + screen
 * quota grace windows. Mirrors `LifecycleSchedulerService`'s lifecycle
 * exactly (interval armed in onModuleInit, cleared in onModuleDestroy,
 * unref'd, staggered first tick, per-org failures isolated). Each sweep runs
 * under the shared `SweepCoordinatorService` leader lock (perf 3.2) so only
 * one replica executes it; every action is idempotent anyway — the lifecycle
 * send-ledger makes emails fire-once and the downgrade/disable paths are
 * no-ops on a second pass — which is the safety net for the lock's
 * fail-open path (Redis down).
 *
 * Two passes per tick:
 *  A. Dunning — orgs with `pastDueSince` set escalate through the stage-2
 *     reminder (day ≥ 7), the stage-3 final warning (day ≥ grace-1), and
 *     finally a LOCAL downgrade to FREE (day ≥ grace). The downgrade keeps
 *     the Stripe sub/price ids so a late payment re-activates via webhook,
 *     and does NOT start the content-purge countdown (that belongs to a
 *     real subscription deletion).
 *  B. Screen quota — orgs running more non-sample screens than their
 *     effective limit get stamped + warned once, then after
 *     SCREEN_QUOTA_GRACE_DAYS the newest excess screens are disabled
 *     through `ScreensService.update` so the blackout + socket fan-out of a
 *     manual disable fire identically. Back under the limit clears the stamp.
 */
@Injectable()
export class BillingGraceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BillingGraceService.name);
  private sweepHandle: NodeJS.Timeout | null = null;
  private firstSweepHandle: NodeJS.Timeout | null = null;
  private readonly screenQuotaGraceDays: number;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    // Paired-tile count for the grace sweep's paired-display total. The grouped
    // all-orgs sweep can't cheaply call the per-org ScreenQuotaService helper, so
    // it re-expresses the SAME predicate in SQL here (see runScreenQuotaPass).
    @InjectRepository(VideoWallTile)
    private readonly tileRepo: Repository<VideoWallTile>,
    private readonly billing: BillingService,
    private readonly screens: ScreensService,
    // Constructor params only ever GROW AT THE END — the positional mocks in
    // the unit tests rely on it.
    private readonly sweeps: SweepCoordinatorService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {
    this.screenQuotaGraceDays =
      this.config.get('SCREEN_QUOTA_GRACE_DAYS', { infer: true }) ?? 14;
  }

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'BillingGraceService not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs a
    // given sweep; siblings skip silently. Redis down → fail-open (all run).
    this.sweepHandle = setInterval(() => {
      void this.sweeps
        .withLeaderLock('billing-grace', SWEEP_INTERVAL_MS, () => this.sweep())
        .catch((err: unknown) => {
          this.logger.error(
            'billing-grace sweep tick failed: ' +
              (err instanceof Error ? err.message : String(err)),
          );
        });
    }, SWEEP_INTERVAL_MS);
    this.sweepHandle.unref?.();

    this.firstSweepHandle = setTimeout(() => {
      void this.sweeps
        .withLeaderLock('billing-grace', SWEEP_INTERVAL_MS, () => this.sweep())
        .catch((err: unknown) => {
          this.logger.error(
            'first billing-grace sweep failed: ' +
              (err instanceof Error ? err.message : String(err)),
          );
        });
    }, FIRST_SWEEP_DELAY_MS);
    this.firstSweepHandle.unref?.();

    this.logger.log(
      `BillingGraceService scheduled — first sweep in ${FIRST_SWEEP_DELAY_MS / 1000}s, then hourly`,
    );
  }

  onModuleDestroy(): void {
    if (this.sweepHandle) clearInterval(this.sweepHandle);
    if (this.firstSweepHandle) clearTimeout(this.firstSweepHandle);
    this.sweepHandle = null;
    this.firstSweepHandle = null;
  }

  /** One sweep. `now` is injectable for deterministic tests. */
  async sweep(now: Date = new Date()): Promise<BillingGraceSweepResult> {
    const result: BillingGraceSweepResult = {
      dunningReminders: 0,
      dunningFinalWarnings: 0,
      dunningDowngrades: 0,
      quotaStamped: 0,
      screensDisabled: 0,
      quotaCleared: 0,
    };
    await this.runDunningPass(now, result);
    await this.runScreenQuotaPass(now, result);
    if (
      result.dunningReminders + result.dunningFinalWarnings + result.dunningDowngrades +
        result.quotaStamped + result.screensDisabled + result.quotaCleared >
      0
    ) {
      this.logger.log(
        'billing-grace sweep: reminders=' + result.dunningReminders +
          ' finalWarnings=' + result.dunningFinalWarnings +
          ' downgrades=' + result.dunningDowngrades +
          ' quotaStamped=' + result.quotaStamped +
          ' screensDisabled=' + result.screensDisabled +
          ' quotaCleared=' + result.quotaCleared,
      );
    }
    return result;
  }

  // ---- Pass A: dunning escalation ----

  private async runDunningPass(
    now: Date,
    result: BillingGraceSweepResult,
  ): Promise<void> {
    // Optional hosting debt never becomes a local-software expiry notice.
    if (this.softwareRights?.isSelfDeployed()) return;
    let orgs: Organization[];
    try {
      orgs = await this.orgRepo.find({ where: { pastDueSince: Not(IsNull()) } });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('dunning pass: failed to load past-due orgs: ' + err.message, err.stack);
      return;
    }
    const graceDays = this.billing.dunningGraceDays;
    for (const org of orgs) {
      if (!org.pastDueSince) continue;
      try {
        const day = daysSince(org.pastDueSince, now);
        const episode = org.pastDueSince.getTime();
        const deadline = formatEmailDate(this.billing.graceDeadlineFor(org.pastDueSince));

        if (day >= graceDays) {
          // Window lapsed — local downgrade (keeps Stripe ids, no purge
          // countdown) + the "downgraded" notice.
          const downgraded = await this.billing.downgradeToFreeForDunning(org);
          await this.billing.notifyOwners(
            downgraded,
            'dunning_downgraded_' + episode,
            dunningDowngradedEmail,
          );
          result.dunningDowngrades += 1;
          continue;
        }

        if (day >= graceDays - 1 && org.dunningStage < 3) {
          org.dunningStage = 3;
          await this.orgRepo.save(org);
          await this.billing.notifyOwners(
            org,
            'dunning_final_' + episode,
            dunningFinalWarningEmail,
            { graceDeadline: deadline },
          );
          result.dunningFinalWarnings += 1;
          continue;
        }

        if (day >= DUNNING_REMINDER_DAY && org.dunningStage < 2) {
          org.dunningStage = 2;
          await this.orgRepo.save(org);
          await this.billing.notifyOwners(
            org,
            'dunning_reminder_' + episode,
            dunningReminderEmail,
            { graceDeadline: deadline },
          );
          result.dunningReminders += 1;
        }
      } catch (error: unknown) {
        // Per-org isolation: one bad org never blocks the rest.
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'dunning pass failed for org ' + org.id + ': ' + err.message,
          err.stack,
        );
      }
    }
  }

  // ---- Pass B: screen-quota grace ----

  private async runScreenQuotaPass(
    now: Date,
    result: BillingGraceSweepResult,
  ): Promise<void> {
    if (this.softwareRights?.hasPurchasedVersion()) return;
    // PAIRED-display count per org = paired non-sample screens + paired video-
    // wall tiles. This is the grouped, all-orgs SQL form of the CANONICAL
    // predicate in ScreenQuotaService.countPairedDisplays — kept byte-identical
    // (screens: is_sample = false AND token_hash IS NOT NULL; tiles: token_hash
    // IS NOT NULL, no is_sample column) so the hourly sweep and the hard
    // pair-time gate can never disagree about "over". Two grouped counts are
    // summed per org rather than one query because the rows live in two tables.
    let screenCounts: Array<{ orgId: string; cnt: string }>;
    let tileCounts: Array<{ orgId: string; cnt: string }>;
    try {
      [screenCounts, tileCounts] = await Promise.all([
        this.screenRepo
          .createQueryBuilder('s')
          .select('s.organization_id', 'orgId')
          .addSelect('COUNT(*)', 'cnt')
          .where('s.is_sample = false')
          .andWhere('s.token_hash IS NOT NULL')
          .groupBy('s.organization_id')
          .getRawMany<{ orgId: string; cnt: string }>(),
        this.tileRepo
          .createQueryBuilder('t')
          .select('t.organization_id', 'orgId')
          .addSelect('COUNT(*)', 'cnt')
          .where('t.token_hash IS NOT NULL')
          .groupBy('t.organization_id')
          .getRawMany<{ orgId: string; cnt: string }>(),
      ]);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'screen-quota pass: failed to count paired displays: ' + err.message,
        err.stack,
      );
      return;
    }
    const countByOrg = new Map<string, number>();
    for (const row of [...screenCounts, ...tileCounts]) {
      const prior = countByOrg.get(row.orgId) ?? 0;
      countByOrg.set(row.orgId, prior + (Number.parseInt(row.cnt, 10) || 0));
    }
    // Screens-only slice of the paired-display count, kept separately for the
    // enforcement step: "already disabled" must be computed against SCREENS
    // (the only victim type this sweep can disable) — mixing tiles in would
    // count every paired tile as an already-disabled screen and under-disable.
    const screenCountByOrg = new Map<string, number>();
    for (const row of screenCounts) {
      const prior = screenCountByOrg.get(row.orgId) ?? 0;
      screenCountByOrg.set(row.orgId, prior + (Number.parseInt(row.cnt, 10) || 0));
    }

    // Orgs to examine: every org that has any non-sample screen, plus any
    // org still carrying an over-quota stamp (so deleting all screens still
    // clears it).
    let orgs: Organization[];
    try {
      const ids = [...countByOrg.keys()];
      orgs = await this.orgRepo.find({
        where:
          ids.length > 0
            ? [{ id: In(ids) }, { screenQuotaExceededSince: Not(IsNull()) }]
            : { screenQuotaExceededSince: Not(IsNull()) },
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'screen-quota pass: failed to load orgs: ' + err.message,
        err.stack,
      );
      return;
    }

    for (const org of orgs) {
      try {
        const limit = effectiveScreenLimit(org, this.softwareRights);
        const count = countByOrg.get(org.id) ?? 0;
        if (limit >= Number.MAX_SAFE_INTEGER) {
          // Unlimited plan — make sure no stale stamp lingers.
          if (org.screenQuotaExceededSince !== null) {
            org.screenQuotaExceededSince = null;
            await this.orgRepo.save(org);
            result.quotaCleared += 1;
          }
          continue;
        }

        if (count <= limit) {
          if (org.screenQuotaExceededSince !== null) {
            org.screenQuotaExceededSince = null;
            await this.orgRepo.save(org);
            this.logger.log(
              'Org ' + org.id + ' back under its screen limit (' + count + '/' + limit +
                ') — quota grace cleared',
            );
            result.quotaCleared += 1;
          }
          continue;
        }

        // Over the limit.
        if (org.screenQuotaExceededSince === null) {
          org.screenQuotaExceededSince = now;
          await this.orgRepo.save(org);
          this.logger.warn(
            'Org ' + org.id + ' exceeds its screen limit (' + count + '/' + limit +
              ') — grace runs until ' +
              new Date(now.getTime() + this.screenQuotaGraceDays * DAY_MS).toISOString(),
          );
          await this.billing.notifyOwners(
            org,
            'screen_quota_' + now.getTime(),
            screenQuotaExceededEmail,
            {
              screenCount: count,
              screenLimit: limit,
              graceDeadline: formatEmailDate(
                new Date(now.getTime() + this.screenQuotaGraceDays * DAY_MS),
              ),
            },
          );
          result.quotaStamped += 1;
          continue;
        }

        const overFor = now.getTime() - org.screenQuotaExceededSince.getTime();
        if (overFor <= this.screenQuotaGraceDays * DAY_MS) {
          continue; // Still inside the grace window.
        }

        // Grace lapsed — disable the NEWEST excess PAIRED screens. Only paired
        // displays occupy a quota slot, so the victims are paired (token_hash
        // NOT NULL) enabled screens; disabling an unpaired draft would not
        // reduce the paired count. Sample screens never count and are never
        // touched. (Paired tiles are dormant in Phase 1 and are not disabled by
        // this sweep yet — wall-native enforcement lands with Phase 3 pairing.)
        const excess = count - limit;
        const enabled = await this.screenRepo.find({
          where: {
            organizationId: org.id,
            isSample: false,
            enabled: true,
            tokenHash: Not(IsNull()),
          },
          order: { createdAt: 'DESC' },
        });
        // Already-enforced victims = paired non-sample SCREENS that are
        // disabled: (all paired screens) − (enabled paired screens). Computed
        // from the screens-only count — `count` also contains paired TILES,
        // which are never disabled by this sweep and must not be mistaken for
        // already-disabled screens (that under-counted `toDisable`). Clamped
        // at 0 in case the grouped count and the find race a concurrent pair.
        const alreadyDisabled = Math.max(
          0,
          (screenCountByOrg.get(org.id) ?? 0) - enabled.length,
        );
        const toDisable = Math.min(enabled.length, Math.max(0, excess - alreadyDisabled));
        if (toDisable === 0) {
          continue;
        }
        const victims = enabled.slice(0, toDisable);
        const disabledNames: string[] = [];
        for (const screen of victims) {
          try {
            // Reuse the normal update path so the blackout + content
            // fan-out of a manual disable fire identically.
            await this.screens.update(org.id, screen.id, { enabled: false });
            disabledNames.push(screen.name);
          } catch (error: unknown) {
            const err = error instanceof Error ? error : new Error(String(error));
            this.logger.error(
              'Failed to disable over-quota screen ' + screen.id + ' in org ' + org.id +
                ': ' + err.message,
              err.stack,
            );
          }
        }
        if (disabledNames.length > 0) {
          this.logger.warn(
            'Org ' + org.id + ' quota grace lapsed — disabled ' + disabledNames.length +
              ' excess screen(s): ' + disabledNames.join(', '),
          );
          await this.billing.notifyOwners(
            org,
            'screen_quota_enforced_' + org.screenQuotaExceededSince.getTime(),
            screenQuotaEnforcedEmail,
            { screenLimit: limit, disabledScreens: disabledNames },
          );
          result.screensDisabled += disabledNames.length;
        }
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'screen-quota pass failed for org ' + org.id + ': ' + err.message,
          err.stack,
        );
      }
    }
  }
}
