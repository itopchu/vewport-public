import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import {
  NotificationRuleKind,
  ScreenStatus,
  type ScreenOfflineConditions,
  type StorageThresholdConditions,
} from '@vewport/shared-types';
import { MediaService } from '../media/media.service';
import { Screen } from '../screens/entities/screen.entity';
import type { NotificationRule } from './entities/notification-rule.entity';

/**
 * Fixed pairing-code TTL in minutes. Mirrors `PairingService.ttlSeconds`
 * (600s). Pairing codes live only in Redis with this TTL — there is no
 * persistent expiry timestamp to query — so "pairing code expired" is
 * derived: a screen still unpaired this many minutes after it was
 * created has, by definition, outlived its issued code.
 */
const PAIRING_CODE_TTL_MINUTES = 10;

/**
 * A single subject (screen / org) that a rule is currently alerting on,
 * plus a short human-readable label used in the email body.
 */
export interface AlertingSubject {
  /** Stable id stored in `notification_events.subject_id`. */
  subjectId: string;
  /** Human label for the email (e.g. the screen name). */
  label: string;
  /** One-line description of the breach for the email body. */
  detail: string;
}

/**
 * Evaluates a notification rule against current screen / org state and
 * returns the set of subjects in the alerting condition *right now*.
 *
 * This service is intentionally stateless: it answers "which subjects
 * currently breach this rule?" and nothing more. Turning that snapshot
 * into fire-once-per-transition emails is
 * {@link NotificationSchedulerService}'s job.
 */
@Injectable()
export class NotificationEvaluatorService {
  private readonly logger = new Logger(NotificationEvaluatorService.name);

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    private readonly mediaService: MediaService,
  ) {}

  /**
   * Returns every subject currently breaching `rule`. An empty array
   * means the rule's condition is clear for this org.
   *
   * @param rule The rule to evaluate (its `organizationId` scopes the
   *   query).
   * @param now Reference time — injectable so tests are deterministic.
   */
  async evaluate(
    rule: NotificationRule,
    now: Date = new Date(),
  ): Promise<AlertingSubject[]> {
    switch (rule.kind) {
      case NotificationRuleKind.SCREEN_OFFLINE:
        return this.evaluateScreenOffline(rule, now);
      case NotificationRuleKind.STORAGE_THRESHOLD:
        return this.evaluateStorageThreshold(rule);
      case NotificationRuleKind.PAIRING_CODE_EXPIRED:
        return this.evaluatePairingCodeExpired(rule, now);
      default: {
        // Exhaustiveness guard — a new kind must extend this switch.
        const exhaustive: never = rule.kind;
        this.logger.warn(
          'Unknown notification rule kind, skipping: ' + String(exhaustive),
        );
        return [];
      }
    }
  }

  /**
   * SCREEN_OFFLINE — every *enabled* screen in the org whose last
   * heartbeat is older than `conditions.minutes`.
   *
   * Reuses the same `last_seen_at` signal `OfflineGraceService` uses to
   * flip screen status. A screen with a NULL `last_seen_at` (never
   * connected) is excluded: an unpaired screen that has simply never
   * reported is the PAIRING_CODE_EXPIRED rule's concern, not this one.
   * Disabled screens are skipped — an operator who switched a screen
   * off does not want offline alerts about it.
   */
  private async evaluateScreenOffline(
    rule: NotificationRule,
    now: Date,
  ): Promise<AlertingSubject[]> {
    const conditions = rule.conditions as ScreenOfflineConditions;
    const minutes = conditions.minutes;
    if (typeof minutes !== 'number' || minutes < 1) {
      this.logger.warn(
        'SCREEN_OFFLINE rule ' + rule.id + ' has no valid minutes; skipping',
      );
      return [];
    }
    const threshold = new Date(now.getTime() - minutes * 60_000);
    const screens = await this.screenRepo.find({
      where: {
        organizationId: rule.organizationId,
        enabled: true,
        lastSeenAt: LessThan(threshold),
      },
    });
    return screens.map((screen) => ({
      subjectId: screen.id,
      label: screen.name,
      detail:
        'Screen "' +
        screen.name +
        '" has not checked in since ' +
        (screen.lastSeenAt
          ? screen.lastSeenAt.toISOString()
          : 'an unknown time') +
        ' (offline for more than ' +
        String(minutes) +
        ' minute' +
        (minutes === 1 ? '' : 's') +
        ').',
    }));
  }

  /**
   * STORAGE_THRESHOLD — fires once for the org when storage usage is at
   * or above `conditions.percent` of the plan limit.
   *
   * Reuses `MediaService.getUsage`, the same usage + plan-limit
   * computation the upload quota path uses, so the alert and the
   * enforced quota can never disagree. The subject is the org id —
   * there is one storage figure per org.
   */
  private async evaluateStorageThreshold(
    rule: NotificationRule,
  ): Promise<AlertingSubject[]> {
    const conditions = rule.conditions as StorageThresholdConditions;
    const percent = conditions.percent;
    if (typeof percent !== 'number' || percent < 1) {
      this.logger.warn(
        'STORAGE_THRESHOLD rule ' + rule.id + ' has no valid percent; skipping',
      );
      return [];
    }
    const usage = await this.mediaService.getUsage(rule.organizationId);
    if (usage.percentUsed < percent) {
      return [];
    }
    return [
      {
        subjectId: rule.organizationId,
        label: 'Storage usage',
        detail:
          'Storage usage is at ' +
          String(usage.percentUsed) +
          '% of the plan limit (threshold ' +
          String(percent) +
          '%).',
      },
    ];
  }

  /**
   * PAIRING_CODE_EXPIRED — every screen in the org still in the
   * `PAIRING` status whose row was created longer ago than the pairing
   * code TTL. Such a screen was created, its code was issued, the
   * 10-minute window lapsed, and nobody completed pairing.
   *
   * Disabled screens are skipped (an operator who switched it off has
   * abandoned the pairing on purpose).
   */
  private async evaluatePairingCodeExpired(
    rule: NotificationRule,
    now: Date,
  ): Promise<AlertingSubject[]> {
    const threshold = new Date(
      now.getTime() - PAIRING_CODE_TTL_MINUTES * 60_000,
    );
    const screens = await this.screenRepo.find({
      where: {
        organizationId: rule.organizationId,
        enabled: true,
        status: ScreenStatus.PAIRING,
        createdAt: LessThan(threshold),
      },
    });
    return screens.map((screen) => ({
      subjectId: screen.id,
      label: screen.name,
      detail:
        'Screen "' +
        screen.name +
        '" is still unpaired — its pairing code has expired and pairing ' +
        'was never completed. Generate a fresh code to finish setup.',
    }));
  }
}
