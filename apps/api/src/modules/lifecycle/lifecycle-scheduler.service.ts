import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Inject,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, IsNull, LessThan, Not, Repository } from 'typeorm';
import { OrgPlan, OrgRole } from '@vewport/shared-types';
import { SweepCoordinatorService } from '../../common/sweeps/sweep-coordinator.service';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';
import type { EnvConfig } from '../../config/app.config';
import { Organization } from '../organizations/entities/organization.entity';
import { Membership } from '../organizations/entities/membership.entity';
import { User } from '../users/entities/user.entity';
import { CAMPAIGNS, LifecycleService } from './lifecycle.service';
import {
  dormantEmail,
  freeCountdownEmail,
  welcomeEmail,
  winbackEmail,
} from './email-templates';

const SWEEP_INTERVAL_MS = 60 * 60 * 1000; // hourly
const FIRST_SWEEP_DELAY_MS = 90 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WELCOME_WINDOW_MS = 2 * DAY_MS;
const WINBACK_WINDOW_MS = 7 * DAY_MS;
/** Days-remaining marks at which the free-period countdown fires. */
const COUNTDOWN_DAYS: readonly number[] = [30, 14, 3];

/** Whole days from `now` until `deadline` (negative once overdue). */
function daysUntil(deadline: Date, now: Date): number {
  return Math.ceil((deadline.getTime() - now.getTime()) / DAY_MS);
}

export interface LifecycleSweepResult {
  welcome: number;
  countdown: number;
  winback: number;
  dormant: number;
}

/**
 * Hourly lifecycle-email sweep. Mirrors `OrganizationRetentionService`'s
 * lifecycle exactly (interval armed in onModuleInit, cleared in
 * onModuleDestroy, unref'd, staggered first tick, per-org failures isolated).
 * It SELECTS who is due and delegates the gated send to `LifecycleService`;
 * the fire-once ledger means a re-scan never re-sends.
 *
 * Ships dark: when `LIFECYCLE_ENABLED` is false the sweep is a no-op, so the
 * scheduler can land in production sending nothing until opt-in copy + a real
 * ESP are reviewed.
 */
@Injectable()
export class LifecycleSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LifecycleSchedulerService.name);
  private sweepHandle: NodeJS.Timeout | null = null;
  private firstSweepHandle: NodeJS.Timeout | null = null;
  private readonly enabled: boolean;
  private readonly dormantDays: number;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(Membership)
    private readonly memberRepo: Repository<Membership>,
    private readonly lifecycle: LifecycleService,
    private readonly sweeps: SweepCoordinatorService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  ) {
    this.enabled = config.get('LIFECYCLE_ENABLED', { infer: true });
    this.dormantDays = config.get('DORMANT_DAYS', { infer: true });
  }

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'LifecycleSchedulerService not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    if (!this.enabled) {
      this.logger.log('LifecycleSchedulerService disabled (LIFECYCLE_ENABLED=false)');
      return;
    }
    // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs a
    // given sweep; siblings skip silently. Redis down → fail-open (all run).
    this.sweepHandle = setInterval(() => {
      void this.sweeps
        .withLeaderLock('lifecycle', SWEEP_INTERVAL_MS, () => this.sweep())
        .catch((err: unknown) => {
          this.logger.error(
            'sweep tick failed: ' + (err instanceof Error ? err.message : String(err)),
          );
        });
    }, SWEEP_INTERVAL_MS);
    this.sweepHandle.unref?.();

    this.firstSweepHandle = setTimeout(() => {
      void this.sweeps
        .withLeaderLock('lifecycle', SWEEP_INTERVAL_MS, () => this.sweep())
        .catch((err: unknown) => {
          this.logger.error(
            'first sweep failed: ' + (err instanceof Error ? err.message : String(err)),
          );
        });
    }, FIRST_SWEEP_DELAY_MS);
    this.firstSweepHandle.unref?.();

    this.logger.log(
      `LifecycleSchedulerService scheduled — first sweep in ${FIRST_SWEEP_DELAY_MS / 1000}s, then hourly`,
    );
  }

  onModuleDestroy(): void {
    if (this.sweepHandle) clearInterval(this.sweepHandle);
    if (this.firstSweepHandle) clearTimeout(this.firstSweepHandle);
    this.sweepHandle = null;
    this.firstSweepHandle = null;
  }

  /** One sweep across all due campaigns. */
  async sweep(now: Date = new Date()): Promise<LifecycleSweepResult> {
    if (!this.enabled) return { welcome: 0, countdown: 0, winback: 0, dormant: 0 };
    const result: LifecycleSweepResult = { welcome: 0, countdown: 0, winback: 0, dormant: 0 };

    result.welcome = await this.runWelcome(now);
    result.countdown = await this.runCountdown(now);
    result.winback = await this.runWinback(now);
    result.dormant = await this.runDormant(now);

    this.logger.log(
      `lifecycle sweep: welcome=${result.welcome} countdown=${result.countdown} ` +
        `winback=${result.winback} dormant=${result.dormant}`,
    );
    return result;
  }

  /** Day-0 welcome for orgs created in the last 2 days. */
  private async runWelcome(now: Date): Promise<number> {
    const orgs = await this.orgRepo.find({
      where: { createdAt: Between(new Date(now.getTime() - WELCOME_WINDOW_MS), now) },
    });
    let sent = 0;
    for (const org of orgs) {
      for (const user of await this.ownersOf(org.id)) {
        const ctx = this.lifecycle.buildContext(user);
        if (await this.lifecycle.send(user, CAMPAIGNS.WELCOME, welcomeEmail(ctx, !this.softwareRights?.isSelfDeployed()))) sent += 1;
      }
    }
    return sent;
  }

  /** Free-period countdown at 30 / 14 / 3 days remaining. */
  private async runCountdown(now: Date): Promise<number> {
    // These notices promise a local software lock after a monthly free period.
    // Explicit self-deployment must not receive them, even when proof fails.
    if (this.softwareRights?.isSelfDeployed()) return 0;
    const orgs = await this.orgRepo.find({
      where: { plan: OrgPlan.FREE, freeExpiresAt: Not(IsNull()) },
    });
    let sent = 0;
    for (const org of orgs) {
      if (!org.freeExpiresAt) continue;
      const left = daysUntil(org.freeExpiresAt, now);
      if (!COUNTDOWN_DAYS.includes(left)) continue;
      const campaign =
        left === 30
          ? CAMPAIGNS.FREE_COUNTDOWN_30
          : left === 14
            ? CAMPAIGNS.FREE_COUNTDOWN_14
            : CAMPAIGNS.FREE_COUNTDOWN_3;
      for (const user of await this.ownersOf(org.id)) {
        const ctx = this.lifecycle.buildContext(user, { daysLeft: left });
        if (await this.lifecycle.send(user, campaign, freeCountdownEmail(ctx))) sent += 1;
      }
    }
    return sent;
  }

  /** Win-back for FREE orgs whose free period ended in the last 7 days. */
  private async runWinback(now: Date): Promise<number> {
    if (this.softwareRights?.isSelfDeployed()) return 0;
    const orgs = await this.orgRepo.find({
      where: {
        plan: OrgPlan.FREE,
        freeExpiresAt: Between(new Date(now.getTime() - WINBACK_WINDOW_MS), now),
      },
    });
    let sent = 0;
    for (const org of orgs) {
      for (const user of await this.ownersOf(org.id)) {
        const ctx = this.lifecycle.buildContext(user);
        if (await this.lifecycle.send(user, CAMPAIGNS.WINBACK, winbackEmail(ctx))) sent += 1;
      }
    }
    return sent;
  }

  /** Dormant re-engagement (MARKETING — only sends to opted-in users). */
  private async runDormant(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - this.dormantDays * DAY_MS);
    const orgs = await this.orgRepo.find({
      where: { lastActiveAt: LessThan(cutoff) },
    });
    let sent = 0;
    for (const org of orgs) {
      for (const user of await this.ownersOf(org.id)) {
        const ctx = this.lifecycle.buildContext(user);
        if (await this.lifecycle.send(user, CAMPAIGNS.DORMANT, dormantEmail(ctx))) sent += 1;
      }
    }
    return sent;
  }

  /** Active OWNER users of an org (the recipients of org-level lifecycle email). */
  private async ownersOf(orgId: string): Promise<User[]> {
    const owners = await this.memberRepo.find({
      where: { organizationId: orgId, role: OrgRole.OWNER, isActive: true },
      relations: ['user'],
    });
    return owners
      .map((m) => m.user)
      .filter((u): u is User => u !== null && u !== undefined && Boolean(u.email));
  }
}
