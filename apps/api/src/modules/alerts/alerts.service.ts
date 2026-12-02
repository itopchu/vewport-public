import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { isUUID } from 'class-validator';
import type { Redis } from 'ioredis';
import { QueryFailedError, Repository } from 'typeorm';
import {
  AlertContentKind,
  AlertScope,
  AlertSeverity,
  AlertSource,
  AlertStatus,
  AuditAction,
} from '@vewport/shared-types';
import type {
  ActiveAlertsResponse,
  AlertBroadcastSummary,
  AlertsHistoryPage,
} from '@vewport/shared-types';
import { isPublicUrl } from '../widgets/util/is-public-url';
import { assertHostResolvesPublic } from '../../common/net/assert-host-resolves-public';
import {
  ALERTS_CHANGED_CHANNEL,
  REDIS_CLIENT,
  type AlertsChangedMessage,
} from '../../redis/redis.constants';
import { AuditLogService } from '../audit-log/audit-log.service';
import { ScreensService } from '../screens/screens.service';
import { bumpOrgConfigEpoch } from '../screens/services/player-config-etag-cache.service';
import { ScreenGroupsService } from '../screen-groups/screen-groups.service';
import { TemplatesService } from '../templates/templates.service';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { AlertBroadcast } from './entities/alert-broadcast.entity';
import { BroadcastAlertDto } from './dto/broadcast-alert.dto';
import { buildAlertMessageDesign } from './alert-design.builder';
import {
  ALERT_EXPIRY_JOB_NAME,
  ALERTS_QUEUE,
  alertExpiryJobId,
  type AlertExpiryJobData,
} from './alerts.constants';

/**
 * Who fired a broadcast — an operator (`userId` set) or the env-gated CAP
 * poller (`userId` null, label "CAP feed").
 */
export interface AlertActor {
  userId: string | null;
  label: string;
}

/**
 * P2 — Emergency Alert.
 *
 * Org-level broadcasts that take over targeted screens by REUSING the
 * per-screen priority-0 override primitive (`ScreensService.setAlertOverride`)
 * and the existing REALTIME `content:updated` fan-out — no parallel push path.
 * Content is BAKED at fire time (a chosen template's `DesignData`, a full-bleed
 * layout synthesized from a raw message, or a public URL) and auto-restored by
 * a delayed BullMQ job after `durationSec` (clearing the pointer lets the
 * resolver restore each screen's underlying content — the override sits outside
 * the content mutex).
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    @InjectRepository(AlertBroadcast)
    private readonly alertRepo: Repository<AlertBroadcast>,
    private readonly screens: ScreensService,
    private readonly screenGroups: ScreenGroupsService,
    private readonly templates: TemplatesService,
    private readonly auditLog: AuditLogService,
    @InjectQueue(ALERTS_QUEUE)
    private readonly expiryQueue: Queue<AlertExpiryJobData>,
    // Performance Plan 4.1 (API side) — `alerts:changed` realtime push. This
    // module's dependency on ScreensModule is deliberately one-way through
    // ScreensService (and the DashboardGateway is not exported), so the
    // lifecycle flip rides the media:status Redis-pub pattern: publish here,
    // the dashboard gateway subscribes and forwards to the org's room.
    // `@Optional()` + appended LAST so the positional constructor mocks in
    // the unit tests stay aligned; always bound in production (RedisModule
    // is @Global). When unbound, the push is simply skipped.
    @Optional()
    @Inject(REDIS_CLIENT)
    private readonly redis?: Redis,
  ) {}

  /**
   * Best-effort `alerts:changed` push after an alert lifecycle mutation
   * (broadcast / clear / clear-all / expire — expire and clear-all both run
   * through {@link clear}). Fire-and-forget by design: the realtime nudge is
   * an optimization over the web's fallback polling, so a Redis hiccup must
   * never fail the mutation that already committed.
   */
  private publishAlertsChanged(orgId: string): void {
    if (!this.redis) return;
    const message: AlertsChangedMessage = { orgId };
    void this.redis
      .publish(ALERTS_CHANGED_CHANNEL, JSON.stringify(message))
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Failed to publish alerts:changed for org ' + orgId + ': ' + err.message,
        );
      });
  }

  /**
   * Fire an org-level emergency broadcast. Resolves the target screens, bakes
   * the content, sets the priority-0 override on each screen (live), and
   * schedules auto-restore. Returns the broadcast summary.
   */
  async broadcast(
    orgId: string,
    dto: BroadcastAlertDto,
    actor: AlertActor,
    source: AlertSource = AlertSource.MANUAL,
  ): Promise<AlertBroadcastSummary> {
    // Defence-in-depth: callers normally pass TenantGuard's orgId, but the CAP
    // poller passes CAP_TARGET_ORG_ID straight from env — a typo there must
    // not become an unscoped broadcast.
    if (!orgId || !isUUID(orgId)) {
      throw new BadRequestException('broadcast requires a valid organization id');
    }
    this.assertExactlyOneContent(dto);

    // 1. Resolve the target screen ids (tenant-scoped throughout).
    const screenIds = await this.resolveTargetScreenIds(orgId, dto);
    if (screenIds.length === 0) {
      throw new BadRequestException(
        'No screens matched the alert target. Add or pair a screen, or widen the scope.',
      );
    }

    // 2. Bake the content (fixed for the alert's lifetime).
    const baked = await this.bakeContent(orgId, dto);

    // 3. Persist the alert row (status ACTIVE).
    const autoRestore = dto.autoRestore ?? true;
    const startedAt = new Date();
    const expiresAt = autoRestore
      ? new Date(startedAt.getTime() + dto.durationSec * 1000)
      : null;

    let alert: AlertBroadcast;
    try {
      alert = await this.alertRepo.save(
        this.alertRepo.create({
          organizationId: orgId,
          scope: dto.scope,
          status: AlertStatus.ACTIVE,
          source,
          contentKind: baked.contentKind,
          contentDesign: baked.contentDesign,
          contentUrl: baked.contentUrl,
          contentMediaUrl: baked.contentMediaUrl,
          contentWithSound: baked.contentWithSound,
          contentLabel: baked.contentLabel,
          severity: baked.severity,
          message: baked.message,
          sourceTemplateId: baked.sourceTemplateId,
          targetGroupIds:
            dto.scope === AlertScope.GROUPS ? (dto.target ?? []) : null,
          targetScreenIds:
            dto.scope === AlertScope.SCREENS ? (dto.target ?? []) : null,
          screenCount: screenIds.length,
          durationSec: dto.durationSec,
          autoRestore,
          startedAt,
          expiresAt,
          createdByUserId: actor.userId,
          createdByLabel: actor.label,
        }),
      );
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'broadcast');
    }

    // 4. Fan out the override to every targeted screen (live content:updated).
    let applied = 0;
    try {
      for (const screenId of screenIds) {
        const ok = await this.screens.setAlertOverride(orgId, screenId, alert.id);
        if (ok) applied += 1;
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to fan out alert ' + alert.id + ': ' + err.message,
        err.stack,
      );
      await this.rollbackBroadcastActivation(orgId, alert);
      throw new InternalServerErrorException(
        'Emergency alert could not be activated',
      );
    }

    // 5. Schedule auto-restore.
    if (autoRestore) {
      try {
        await this.expiryQueue.add(
          ALERT_EXPIRY_JOB_NAME,
          { orgId, alertId: alert.id },
          {
            delay: dto.durationSec * 1000,
            jobId: alertExpiryJobId(alert.id),
          },
        );
        alert.expiryJobId = alertExpiryJobId(alert.id);
        await this.alertRepo.update(
          { id: alert.id, organizationId: orgId },
          { expiryJobId: alert.expiryJobId },
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to schedule auto-restore for alert ' + alert.id + ': ' + err.message,
          err.stack,
        );
        await this.rollbackBroadcastActivation(
          orgId,
          alert,
          alertExpiryJobId(alert.id),
        );
        throw new ServiceUnavailableException(
          'Emergency alert could not be activated because auto-restore is unavailable',
        );
      }
    }

    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: actor.userId,
      actorLabel: actor.label,
      action: AuditAction.EMERGENCY_OVERRIDE_SET,
      targetType: 'org',
      targetId: alert.id,
      targetLabel: alert.contentLabel,
      metadata: baked.contentUrl ? { emergencyOverrideUrl: baked.contentUrl } : null,
    });

    this.logger.log(
      'Alert ' + alert.id + ' (' + source + '/' + dto.scope + '/' +
        baked.contentKind + ') broadcast to ' + String(applied) +
        '/' + String(screenIds.length) + ' screen(s) in org ' + orgId +
        ' for ' + String(dto.durationSec) + 's (autoRestore=' + String(autoRestore) + ')',
    );

    // 4.1 — realtime nudge: a new active alert exists.
    this.publishAlertsChanged(orgId);
    // Perf 3.6 — org-wide config-epoch bump: ONE INCR invalidates every
    // screen's config-ETag fast path, instead of relying only on the N
    // best-effort per-screen pushes above (a screen whose setAlertOverride
    // push failed must still resolve fresh on its next conditional poll).
    // Fire-and-forget like the nudge; the helper never throws.
    if (this.redis) void bumpOrgConfigEpoch(this.redis, orgId, this.logger);

    return this.toSummary(alert);
  }

  /** Best-effort cleanup when activation fails after the alert row is saved. */
  private async rollbackBroadcastActivation(
    orgId: string,
    alert: AlertBroadcast,
    jobId?: string,
  ): Promise<void> {
    try {
      await this.screens.clearAlertPointersForAlert(orgId, alert.id);
    } catch (clearError: unknown) {
      const err = clearError instanceof Error ? clearError : new Error(String(clearError));
      this.logger.error(
        'Failed to clear partial screen fan-out for alert ' + alert.id + ': ' +
          err.message,
        err.stack,
      );
    }

    if (jobId) {
      try {
        await this.expiryQueue.remove(jobId);
      } catch (removeError: unknown) {
        const err = removeError instanceof Error
          ? removeError
          : new Error(String(removeError));
        this.logger.error(
          'Failed to remove partial auto-restore job for alert ' +
            alert.id + ': ' + err.message,
          err.stack,
        );
      }
    }

    alert.status = AlertStatus.CLEARED;
    alert.expiryJobId = null;
    alert.clearedAt = new Date();
    try {
      await this.alertRepo.save(alert);
    } catch (persistError: unknown) {
      const err = persistError instanceof Error
        ? persistError
        : new Error(String(persistError));
      this.logger.error(
        'Failed to persist rollback for alert ' + alert.id + ': ' + err.message,
        err.stack,
      );
    }
  }

  /**
   * Manually clear ONE active alert: restore prior content on every screen it
   * holds, cancel the pending auto-restore job, and mark it cleared. Idempotent
   * — clearing an already-cleared/expired alert is a no-op that returns its
   * summary.
   */
  async clear(
    orgId: string,
    alertId: string,
    actor: AlertActor,
    status: AlertStatus = AlertStatus.CLEARED,
  ): Promise<AlertBroadcastSummary> {
    const alert = await this.alertRepo.findOne({
      where: { id: alertId, organizationId: orgId },
    });
    if (!alert) {
      throw new NotFoundException('Alert ' + alertId + ' not found');
    }
    if (alert.status !== AlertStatus.ACTIVE) {
      return this.toSummary(alert);
    }

    // Restore prior content on every screen still pointing at this alert.
    const cleared = await this.screens.clearAlertPointersForAlert(orgId, alertId);

    // Cancel the pending auto-restore job (no-op if already fired/removed).
    if (alert.expiryJobId) {
      try {
        await this.expiryQueue.remove(alert.expiryJobId);
      } catch {
        // The job may have already fired or been removed — not an error.
      }
    }

    alert.status = status;
    alert.clearedAt = new Date();
    try {
      await this.alertRepo.save(alert);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'clear');
    }

    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: actor.userId,
      actorLabel: actor.label,
      action: AuditAction.EMERGENCY_OVERRIDE_CLEARED,
      targetType: 'org',
      targetId: alert.id,
      targetLabel: alert.contentLabel,
      metadata: null,
    });

    this.logger.log(
      'Alert ' + alertId + ' ' + status + ' (' + String(cleared) +
        ' screen(s) restored) in org ' + orgId,
    );
    // 4.1 — realtime nudge: an alert left the active set (manual clear,
    // clear-all, or expiry — all lifecycle exits run through here). The
    // idempotent no-op path (already cleared/expired) returned above without
    // publishing: nothing mutated, nothing to announce.
    this.publishAlertsChanged(orgId);
    // Perf 3.6 — same org-wide config-epoch bump as broadcast: every
    // lifecycle exit (manual clear / clear-all / auto-restore expiry) runs
    // through here, so one INCR covers any screen whose per-screen restore
    // push failed. Fire-and-forget; the helper never throws.
    if (this.redis) void bumpOrgConfigEpoch(this.redis, orgId, this.logger);
    return this.toSummary(alert);
  }

  /**
   * Clear EVERY active alert in the org (the "clear all" panic action). Returns
   * the count cleared.
   */
  async clearAllActive(
    orgId: string,
    actor: AlertActor,
  ): Promise<{ cleared: number }> {
    const active = await this.alertRepo.find({
      where: { organizationId: orgId, status: AlertStatus.ACTIVE },
      select: { id: true },
    });
    let cleared = 0;
    for (const a of active) {
      await this.clear(orgId, a.id, actor, AlertStatus.CLEARED);
      cleared += 1;
    }
    return { cleared };
  }

  /**
   * Auto-restore an expired alert — called by `AlertExpiryProcessor` at the
   * delay. Same as a manual clear but stamps `EXPIRED` and skips the job
   * cancellation (this IS the job firing).
   */
  async expire(orgId: string, alertId: string): Promise<void> {
    await this.clear(
      orgId,
      alertId,
      { userId: null, label: 'Auto-restore' },
      AlertStatus.EXPIRED,
    );
  }

  /** Active alerts for the org (newest first). */
  async listActive(orgId: string): Promise<ActiveAlertsResponse> {
    const rows = await this.alertRepo.find({
      where: { organizationId: orgId, status: AlertStatus.ACTIVE },
      order: { startedAt: 'DESC' },
    });
    return { active: rows.map((r) => this.toSummary(r)) };
  }

  /** Paginated broadcast history for the org (newest first). */
  async history(
    orgId: string,
    query: PaginationDto,
  ): Promise<AlertsHistoryPage> {
    const [items, total] = await this.alertRepo.findAndCount({
      where: { organizationId: orgId },
      order: { createdAt: 'DESC' },
      skip: query.skip,
      take: query.take,
    });
    return {
      data: items.map((i) => this.toSummary(i)),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  // ---------------------------------------------------------------------------

  /** Enforce that exactly one of message / templateId / url / mediaUrl is supplied. */
  private assertExactlyOneContent(dto: BroadcastAlertDto): void {
    const provided = [dto.message, dto.templateId, dto.url, dto.mediaUrl].filter(
      (v) => v !== undefined && v !== null && String(v).trim().length > 0,
    );
    if (provided.length !== 1) {
      throw new BadRequestException(
        'Provide exactly one of message, templateId, url, or mediaUrl.',
      );
    }
  }

  /** Resolve `{scope, target}` to a de-duplicated list of org-owned screen ids. */
  private async resolveTargetScreenIds(
    orgId: string,
    dto: BroadcastAlertDto,
  ): Promise<string[]> {
    if (dto.scope === AlertScope.ALL) {
      return this.screens.listBroadcastTargetScreenIds(orgId);
    }
    if (dto.scope === AlertScope.SCREENS) {
      return this.screens.filterScreenIdsInOrg(orgId, dto.target ?? []);
    }
    // GROUPS — union of each group's members (each lookup tenant-scoped + 404s
    // a foreign group). An unknown group id surfaces as a 404, not a silent drop.
    const ids = new Set<string>();
    for (const groupId of dto.target ?? []) {
      const detail = await this.screenGroups.findOne(orgId, groupId);
      for (const screenId of detail.screenIds) ids.add(screenId);
    }
    return Array.from(ids);
  }

  /** Bake the broadcast content into its persisted shape (fixed for the alert). */
  private async bakeContent(
    orgId: string,
    dto: BroadcastAlertDto,
  ): Promise<{
    contentKind: AlertContentKind;
    contentDesign: AlertBroadcast['contentDesign'];
    contentUrl: string | null;
    contentMediaUrl: string | null;
    contentWithSound: boolean;
    contentLabel: string;
    severity: AlertSeverity | null;
    message: string | null;
    sourceTemplateId: string | null;
  }> {
    if (dto.url !== undefined) {
      const url = dto.url.trim();
      if (!isPublicUrl(url)) {
        throw new BadRequestException(
          'Alert URL must be a public http(s) address (private, loopback, and link-local hosts are rejected)',
        );
      }
      // Second-line SSRF defence (DNS-rebind) — parity with the screen
      // emergency-override + widgets/media URL paths. The baked URL is
      // rendered full-screen in the player browser at resolver priority 0.
      await assertHostResolvesPublic(url);
      return {
        contentKind: AlertContentKind.URL,
        contentDesign: null,
        contentUrl: url,
        contentMediaUrl: null,
        contentWithSound: false,
        contentLabel: this.hostLabel(url),
        severity: null,
        message: null,
        sourceTemplateId: null,
      };
    }

    if (dto.mediaUrl !== undefined) {
      const mediaUrl = dto.mediaUrl.trim();
      // SSRF-guard the emergency media URL with the SAME guard the `url` arm
      // uses — it is fetched/played full-screen in the player browser at
      // resolver priority 0, so private/loopback/link-local hosts are rejected
      // and (second line) the host must still resolve public (DNS-rebind).
      if (!isPublicUrl(mediaUrl)) {
        throw new BadRequestException(
          'Alert media URL must be a public http(s) address (private, loopback, and link-local hosts are rejected)',
        );
      }
      await assertHostResolvesPublic(mediaUrl);
      return {
        contentKind: AlertContentKind.MEDIA,
        contentDesign: null,
        contentUrl: null,
        contentMediaUrl: mediaUrl,
        contentWithSound: dto.withSound ?? false,
        contentLabel: this.hostLabel(mediaUrl),
        severity: null,
        message: null,
        sourceTemplateId: null,
      };
    }

    if (dto.templateId !== undefined) {
      // findOne is org-scoped (system OR org-owned) and 404s a foreign template.
      const template = await this.templates.findOne(orgId, dto.templateId);
      return {
        contentKind: AlertContentKind.DESIGN,
        contentDesign: template.canvasData,
        contentUrl: null,
        contentMediaUrl: null,
        contentWithSound: false,
        contentLabel: template.name,
        severity: null,
        message: null,
        sourceTemplateId: template.id,
      };
    }

    // message — synthesize a full-bleed layout.
    const severity = dto.severity ?? AlertSeverity.WARNING;
    const message = (dto.message ?? '').trim();
    const design = buildAlertMessageDesign({
      message,
      title: dto.title,
      severity,
    });
    return {
      contentKind: AlertContentKind.DESIGN,
      contentDesign: design,
      contentUrl: null,
      contentMediaUrl: null,
      contentWithSound: false,
      contentLabel: 'Custom message',
      severity,
      message,
      sourceTemplateId: null,
    };
  }

  private hostLabel(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url.slice(0, 64);
    }
  }

  private toSummary(alert: AlertBroadcast): AlertBroadcastSummary {
    return {
      id: alert.id,
      organizationId: alert.organizationId,
      scope: alert.scope,
      status: alert.status,
      source: alert.source,
      contentKind: alert.contentKind,
      contentLabel: alert.contentLabel,
      severity: alert.severity,
      message: alert.message,
      url: alert.contentUrl,
      screenCount: alert.screenCount,
      durationSec: alert.durationSec,
      autoRestore: alert.autoRestore,
      startedAt: alert.startedAt.toISOString(),
      expiresAt: alert.expiresAt ? alert.expiresAt.toISOString() : null,
      clearedAt: alert.clearedAt ? alert.clearedAt.toISOString() : null,
      createdByUserId: alert.createdByUserId,
      createdByLabel: alert.createdByLabel,
    };
  }

  private wrapPersistError(error: unknown, op: string): Error {
    if (error instanceof QueryFailedError) {
      this.logger.error('Alert ' + op + ' DB error: ' + error.message, error.stack);
    } else {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Alert ' + op + ' failed: ' + err.message, err.stack);
    }
    return new InternalServerErrorException('Failed to ' + op + ' alert');
  }
}
