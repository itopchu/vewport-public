import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,

  Inject, Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Not, Repository } from 'typeorm';
import { OrgRole } from '@vewport/shared-types';
import { SweepCoordinatorService } from '../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../config/app.config';
import { MailService } from '../../mail/mail.service';
import { Organization } from './entities/organization.entity';
import { Membership } from './entities/membership.entity';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

/** Built-in default days after a subscription fully ends before purge. */
export const RETENTION_DAYS = 90;
/** Days-remaining marks at which owners get a reminder email. */
export const REMINDER_DAYS: readonly number[] = [60, 14, 1];

/**
 * Runtime override for the retention window, set by the super-admin
 * console (PlatformSettingsService loads it at boot / on edit). Null →
 * use the built-in default. Clamped to a sane 1–3650 day range; an
 * invalid value falls back to the constant so the countdown can never
 * be set to something nonsensical.
 */
let retentionDaysOverride: number | null = null;

export function setRetentionDaysOverride(days: number | null): void {
  retentionDaysOverride =
    typeof days === 'number' &&
    Number.isInteger(days) &&
    days >= 1 &&
    days <= 3650
      ? days
      : null;
}

export function getConfiguredRetentionDays(): number {
  return retentionDaysOverride ?? RETENTION_DAYS;
}

const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Content tables purged for an abandoned org, in FK-safe order. Child
 * tables (design_versions, playlist_items, screen_heartbeats,
 * screen_group_members, recording_share_tokens) cascade from these via
 * ON DELETE CASCADE, so deleting the org-scoped parents is sufficient.
 * The org row, memberships, invitations, api-keys and billing history
 * are intentionally NOT in this list — the account is kept.
 */
const PURGE_TABLES: readonly string[] = [
  'live_preview_recordings',
  'schedules',
  'playlists',
  'screen_groups',
  'screens',
  'designs',
  'media_assets',
];

export interface RetentionSweepResult {
  orgsScanned: number;
  purged: number;
  remindersSent: number;
  errors: ReadonlyArray<{ orgId: string; message: string }>;
}

/** Whole days from `now` until `deadline` (negative once overdue). */
export function daysUntil(deadline: Date, now: Date = new Date()): number {
  return Math.ceil((deadline.getTime() - now.getTime()) / DAY_MS);
}

export function retentionDeadlineFrom(endedAt: Date): Date {
  return new Date(endedAt.getTime() + RETENTION_DAYS * DAY_MS);
}

/**
 * Daily sweeper enforcing the subscription-stop retention policy
 * (mirrors `PreviewRecordingsRetentionService`'s lifecycle): when a
 * paid subscription has been gone for `RETENTION_DAYS`, the org's
 * content is purged but the account/org/memberships/billing remain, so
 * the customer can come back to an empty workspace. Owners get reminder
 * emails as the deadline approaches and a confirmation once it runs.
 *
 * Per-org failures are isolated and reported in the result.
 */
@Injectable()
export class OrganizationRetentionService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(OrganizationRetentionService.name);
  private sweepHandle: NodeJS.Timeout | null = null;
  private firstSweepHandle: NodeJS.Timeout | null = null;

  constructor(
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(Membership)
    private readonly memberRepo: Repository<Membership>,
    private readonly dataSource: DataSource,
    private readonly mail: MailService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly sweeps: SweepCoordinatorService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'OrganizationRetentionService not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs a
    // given sweep; siblings skip silently. Redis down → fail-open (all run).
    this.sweepHandle = setInterval(() => {
      void this.sweeps
        .withLeaderLock('organization-retention', SWEEP_INTERVAL_MS, () =>
          this.sweep(),
        )
        .catch((err: unknown) => {
          this.logger.error(
            'sweep tick failed: ' +
              (err instanceof Error ? err.message : String(err)),
          );
        });
    }, SWEEP_INTERVAL_MS);
    this.sweepHandle.unref?.();

    this.firstSweepHandle = setTimeout(() => {
      void this.sweeps
        .withLeaderLock('organization-retention', SWEEP_INTERVAL_MS, () =>
          this.sweep(),
        )
        .catch((err: unknown) => {
          this.logger.error(
            'first sweep failed: ' +
              (err instanceof Error ? err.message : String(err)),
          );
        });
    }, FIRST_SWEEP_DELAY_MS);
    this.firstSweepHandle.unref?.();

    this.logger.log(
      'OrganizationRetentionService scheduled — first sweep in ' +
        FIRST_SWEEP_DELAY_MS / 1000 +
        's, then every 24h (retention ' +
        RETENTION_DAYS +
        'd)',
    );
  }

  onModuleDestroy(): void {
    if (this.sweepHandle) clearInterval(this.sweepHandle);
    if (this.firstSweepHandle) clearTimeout(this.firstSweepHandle);
    this.sweepHandle = null;
    this.firstSweepHandle = null;
  }

  /** One sweep over every org with a pending (un-run) retention deadline. */
  async sweep(now: Date = new Date()): Promise<RetentionSweepResult> {
    // Hosting retention never authorizes deleting an operator's local content,
    // including older deadlines and an unavailable/invalid purchase proof.
    if (this.softwareRights?.protectsLocalContent()) return { orgsScanned: 0, purged: 0, remindersSent: 0, errors: [] };
    const orgs = await this.orgRepo.find({
      where: { contentPurgeAt: Not(IsNull()), contentPurgedAt: IsNull() },
    });
    let purged = 0;
    let remindersSent = 0;
    const errors: Array<{ orgId: string; message: string }> = [];

    for (const org of orgs) {
      if (!org.contentPurgeAt) continue;
      try {
        if (org.contentPurgeAt.getTime() <= now.getTime()) {
          const didPurge = await this.purgeOrgContent(org.id);
          if (!didPurge) continue;
          org.contentPurgedAt = now;
          org.contentPurgeAt = null;
          await this.orgRepo.save(org);
          purged += 1;
          this.logger.warn('Org ' + org.id + ' content purged (retention elapsed)');
          await this.notifyOwners(
            org,
            'Your Vewport content has been removed',
            'Your subscription ended over ' +
              RETENTION_DAYS +
              ' days ago, so the screens, designs, playlists, media and ' +
              'schedules in this workspace have now been removed. Your ' +
              'account and team remain — subscribe again any time to ' +
              'start fresh.',
          );
        } else {
          const left = daysUntil(org.contentPurgeAt, now);
          if (REMINDER_DAYS.includes(left)) {
            await this.notifyOwners(
              org,
              'Your Vewport data will be deleted in ' + left + ' day' +
                (left === 1 ? '' : 's'),
              'Your subscription has ended. In ' +
                left +
                ' day' +
                (left === 1 ? '' : 's') +
                ' the screens, designs, playlists, media and schedules in ' +
                'this workspace will be permanently removed. Re-subscribe ' +
                'before then to keep everything — your account itself is ' +
                'never deleted.',
            );
            remindersSent += 1;
          }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error('sweep: org ' + org.id + ' failed: ' + msg);
        errors.push({ orgId: org.id, message: msg });
      }
    }

    this.logger.log(
      'retention sweep: ' +
        orgs.length +
        ' pending, ' +
        purged +
        ' purged, ' +
        remindersSent +
        ' reminders, ' +
        errors.length +
        ' errors',
    );
    return {
      orgsScanned: orgs.length,
      purged,
      remindersSent,
      errors,
    };
  }

  /**
   * Delete every content row for the org in one transaction. Parameterized
   * by organization_id; children cascade. Does NOT touch organizations,
   * memberships, invitations, api_keys or billing_events.
   *
   * S3/MinIO objects for purged media + recordings are intentionally left
   * to the storage lifecycle / object sweeper — the same best-effort
   * stance the media write-path takes (orphaned objects are sweeper
   * territory, never a correctness failure here).
   */
  private async purgeOrgContent(orgId: string): Promise<boolean> {
    if (this.softwareRights?.protectsLocalContent()) return false;
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      // Final destructive fence; explicit owner clear/delete uses other paths.
      if (this.softwareRights?.protectsLocalContent()) {
        await qr.rollbackTransaction();
        return false;
      }
      for (const table of PURGE_TABLES) {
        await qr.query(
          `DELETE FROM "${table}" WHERE "organization_id" = $1`,
          [orgId],
        );
      }
      await qr.commitTransaction();
      return true;
    } catch (err: unknown) {
      await qr.rollbackTransaction();
      throw err;
    } finally {
      await qr.release();
    }
  }

  private async notifyOwners(
    org: Organization,
    subject: string,
    body: string,
  ): Promise<void> {
    const owners = await this.memberRepo.find({
      where: { organizationId: org.id, role: OrgRole.OWNER, isActive: true },
      relations: ['user'],
    });
    for (const m of owners) {
      const email = m.user?.email;
      if (!email) continue;
      try {
        await this.mail.send({ to: email, subject, text: body });
      } catch (err: unknown) {
        // Email is best-effort — never let it block/abort the sweep.
        this.logger.warn(
          'retention email to ' +
            email +
            ' failed: ' +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    }
  }
}
