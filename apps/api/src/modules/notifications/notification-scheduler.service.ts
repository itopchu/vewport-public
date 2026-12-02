import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { NotificationRuleKind } from '@vewport/shared-types';
import { SweepCoordinatorService } from '../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../config/app.config';
import { MailService } from '../../mail/mail.service';
import { NotificationEvent } from './entities/notification-event.entity';
import { NotificationRule } from './entities/notification-rule.entity';
import {
  NotificationEvaluatorService,
  type AlertingSubject,
} from './notification-evaluator.service';

/** How often the scheduler re-evaluates every enabled rule. */
const TICK_INTERVAL_MS = 60_000;
/** Delay before the first tick, so the API finishes booting first. */
const FIRST_TICK_DELAY_MS = 30_000;

/**
 * Outcome of a single scheduler tick — returned by {@link tick} so
 * tests (and ops logging) can assert what happened.
 */
export interface NotificationTickResult {
  /** Enabled rules evaluated this tick. */
  rulesEvaluated: number;
  /** Distinct `(rule, subject)` transitions that fired an alert. */
  alertsFired: number;
  /** Open events resolved because their condition cleared. */
  alertsResolved: number;
  /** Rules whose evaluation threw — isolated, never aborts the tick. */
  ruleErrors: number;
}

/**
 * Periodic evaluator for notification rules.
 *
 * Lifecycle mirrors `OfflineGraceService` / `OrganizationRetentionService`:
 * a module-level `setInterval` armed in `onModuleInit` and cleared in
 * `onApplicationShutdown`. The codebase deliberately uses `setInterval`
 * rather than a BullMQ repeatable job for these stateless periodic
 * sweeps (see `OfflineGraceService`'s class comment) — the BullMQ
 * queues here are reserved for the event-driven media/transcode
 * workers. A boot re-establishes the interval; the tick itself carries
 * no in-memory state — fire-state lives entirely in the
 * `notification_events` table.
 *
 * Fire-once-per-transition contract
 * ---------------------------------
 * For every enabled rule, each tick:
 *  1. Asks {@link NotificationEvaluatorService} for the subjects
 *     currently breaching the rule.
 *  2. For a breaching subject with NO open `NotificationEvent`: this is
 *     a *new transition* — send the email, then record an open event so
 *     the next tick suppresses a re-fire.
 *  3. For a breaching subject that already has an open event: suppress
 *     (it is already alerting).
 *  4. For an open event whose subject is no longer breaching: resolve
 *     it (`resolvedAt` set), re-arming the pair so a future breach
 *     fires again.
 *
 * Defensiveness: every rule is processed in its own try/catch and every
 * email send is isolated — a bad rule or a failed SMTP send can never
 * crash the tick or stop sibling rules from being evaluated.
 */
@Injectable()
export class NotificationSchedulerService
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(NotificationSchedulerService.name);
  private intervalHandle: NodeJS.Timeout | null = null;
  private firstTickHandle: NodeJS.Timeout | null = null;
  /** Guards against overlapping ticks if one run outlasts the interval. */
  private running = false;

  constructor(
    @InjectRepository(NotificationRule)
    private readonly ruleRepo: Repository<NotificationRule>,
    @InjectRepository(NotificationEvent)
    private readonly eventRepo: Repository<NotificationEvent>,
    private readonly evaluator: NotificationEvaluatorService,
    private readonly mail: MailService,
    private readonly config: ConfigService<EnvConfig, true>,
    // Constructor params only ever GROW AT THE END — the positional mocks in
    // the unit tests rely on it.
    private readonly sweeps: SweepCoordinatorService,
  ) {}

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'NotificationSchedulerService not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs a
    // given tick; siblings skip silently. Redis down → fail-open (all run).
    this.firstTickHandle = setTimeout(() => {
      void this.sweeps.withLeaderLock('notification-rules', TICK_INTERVAL_MS, () =>
        this.runGuardedTick('first'),
      );
    }, FIRST_TICK_DELAY_MS);
    this.firstTickHandle.unref?.();

    this.intervalHandle = setInterval(() => {
      void this.sweeps.withLeaderLock('notification-rules', TICK_INTERVAL_MS, () =>
        this.runGuardedTick('interval'),
      );
    }, TICK_INTERVAL_MS);
    this.intervalHandle.unref?.();

    this.logger.log(
      'NotificationSchedulerService armed — first tick in ' +
        String(FIRST_TICK_DELAY_MS / 1000) +
        's, then every ' +
        String(TICK_INTERVAL_MS / 1000) +
        's',
    );
  }

  onApplicationShutdown(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    if (this.firstTickHandle) {
      clearTimeout(this.firstTickHandle);
      this.firstTickHandle = null;
    }
  }

  /** Wraps {@link tick} so a thrown tick never bubbles into the timer. */
  private async runGuardedTick(source: 'first' | 'interval'): Promise<void> {
    try {
      await this.tick();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Notification scheduler ' + source + ' tick failed: ' + err.message,
        err.stack,
      );
    }
  }

  /**
   * Evaluates every enabled rule once. Public so the unit tests can
   * drive it deterministically without waiting on the timer.
   *
   * @param now Reference time — injectable for deterministic tests.
   */
  async tick(now: Date = new Date()): Promise<NotificationTickResult> {
    const rules = await this.ruleRepo.find({ where: { enabled: true } });
    const result: NotificationTickResult = {
      rulesEvaluated: 0,
      alertsFired: 0,
      alertsResolved: 0,
      ruleErrors: 0,
    };

    for (const rule of rules) {
      try {
        const perRule = await this.processRule(rule, now);
        result.rulesEvaluated += 1;
        result.alertsFired += perRule.fired;
        result.alertsResolved += perRule.resolved;
      } catch (error: unknown) {
        // Isolate the failure: one bad rule must not stop the others.
        result.ruleErrors += 1;
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Notification rule ' +
            rule.id +
            ' (kind=' +
            rule.kind +
            ', org=' +
            rule.organizationId +
            ') failed during tick: ' +
            err.message,
          err.stack,
        );
      }
    }

    if (result.alertsFired > 0 || result.alertsResolved > 0) {
      this.logger.log(
        'Notification tick: ' +
          String(result.rulesEvaluated) +
          ' rules, ' +
          String(result.alertsFired) +
          ' fired, ' +
          String(result.alertsResolved) +
          ' resolved, ' +
          String(result.ruleErrors) +
          ' errors',
      );
    }
    return result;
  }

  /**
   * Processes one rule: diffs the currently-breaching subjects against
   * the rule's open `notification_events` and reconciles fire/resolve.
   */
  private async processRule(
    rule: NotificationRule,
    now: Date,
  ): Promise<{ fired: number; resolved: number }> {
    const breaching = await this.evaluator.evaluate(rule, now);
    const breachingById = new Map<string, AlertingSubject>();
    for (const subject of breaching) {
      breachingById.set(subject.subjectId, subject);
    }

    const openEvents = await this.eventRepo.find({
      where: { ruleId: rule.id, resolvedAt: IsNull() },
    });
    const openBySubject = new Set(openEvents.map((e) => e.subjectId));

    let fired = 0;
    let resolved = 0;

    // New transitions: breaching now, no open event yet → fire + record.
    for (const subject of breaching) {
      if (openBySubject.has(subject.subjectId)) {
        continue;
      }
      await this.fireAlert(rule, subject, now);
      fired += 1;
    }

    // Cleared transitions: open event whose subject no longer breaches
    // → resolve it, re-arming the pair.
    for (const event of openEvents) {
      if (breachingById.has(event.subjectId)) {
        continue;
      }
      event.resolvedAt = now;
      await this.eventRepo.save(event);
      resolved += 1;
      this.logger.log(
        'Notification rule ' +
          rule.id +
          ' subject ' +
          event.subjectId +
          ' cleared — event ' +
          event.id +
          ' resolved (re-armed)',
      );
    }

    return { fired, resolved };
  }

  /**
   * Sends the alert email(s) for a single new transition, then records
   * an open `NotificationEvent`.
   *
   * Ordering: the event row is written only AFTER at least one email
   * was attempted. If every send fails the event is still recorded — a
   * persistent SMTP outage must not turn into an unbounded retry storm
   * that re-emails every minute; the failure is logged loudly for ops
   * and the next *transition* (clear → re-breach) will alert again.
   * A per-channel try/catch keeps one bad address from blocking the
   * others.
   */
  private async fireAlert(
    rule: NotificationRule,
    subject: AlertingSubject,
    now: Date,
  ): Promise<void> {
    const subjectLine = this.buildSubjectLine(rule);
    const body = this.buildBody(rule, subject);

    let anyAttempted = false;
    for (const channel of rule.channels) {
      if (channel.type !== 'email') {
        // EMAIL-only subset — defensively skip anything else.
        continue;
      }
      anyAttempted = true;
      try {
        await this.mail.send({
          to: channel.address,
          subject: subjectLine,
          text: body,
        });
        this.logger.log(
          'Notification alert sent for rule ' +
            rule.id +
            ' subject ' +
            subject.subjectId +
            ' to ' +
            channel.address,
        );
      } catch (error: unknown) {
        // Isolate: a failed send must not block sibling channels or
        // abort recording the transition.
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Notification email failed for rule ' +
            rule.id +
            ' to ' +
            channel.address +
            ': ' +
            err.message,
        );
      }
    }

    if (!anyAttempted) {
      this.logger.warn(
        'Notification rule ' +
          rule.id +
          ' has no email channels — alert for subject ' +
          subject.subjectId +
          ' recorded without sending',
      );
    }

    const event = this.eventRepo.create({
      ruleId: rule.id,
      subjectId: subject.subjectId,
      firedAt: now,
      resolvedAt: null,
    });
    await this.eventRepo.save(event);
    this.logger.log(
      'Notification event ' +
        event.id +
        ' opened for rule ' +
        rule.id +
        ' subject ' +
        subject.subjectId,
    );
  }

  /** Human subject line for the alert email, by rule kind. */
  private buildSubjectLine(rule: NotificationRule): string {
    switch (rule.kind) {
      case NotificationRuleKind.SCREEN_OFFLINE:
        return 'Vewport alert: a screen is offline';
      case NotificationRuleKind.STORAGE_THRESHOLD:
        return 'Vewport alert: storage usage is high';
      case NotificationRuleKind.PAIRING_CODE_EXPIRED:
        return 'Vewport alert: a screen is still unpaired';
      default:
        return 'Vewport alert';
    }
  }

  /** Plain-text body for the alert email. */
  private buildBody(rule: NotificationRule, subject: AlertingSubject): string {
    return (
      'A Vewport notification rule has been triggered.\n\n' +
      subject.detail +
      '\n\n' +
      'You are receiving this because a notification rule in your ' +
      'organization is configured to email this address. Manage your ' +
      'alert rules under Settings → Alerts.\n'
    );
  }
}
