import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AlertStatus, ScheduleTargetType, ScreenDeviceKind } from '@vewport/shared-types';
import type { AgentPublicationContext, PublicationResourceRef } from '@vewport/shared-types';
import { isUUID } from 'class-validator';
import type { EntityManager } from 'typeorm';
import type { EnvConfig } from '../../config/app.config';
import { AlertBroadcast } from '../alerts/entities/alert-broadcast.entity';
import { Design } from '../designs/entities/design.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Schedule } from '../schedules/entities/schedule.entity';
import { ScreenGroupMember } from '../screen-groups/entities/screen-group-member.entity';
import { Screen } from '../screens/entities/screen.entity';
import { ScreensService } from '../screens/screens.service';
import { PublicationResourceRevision } from './entities/publication-resource-revision.entity';
import { PublicationRevisionsService } from './publication-revisions.service';

/**
 * Read-only context for the first, unscheduled standalone-screen review slice.
 * The caller owns fresh creator/key/reviewer authorization and the transaction.
 * A conservative full-org revision vector deliberately invalidates on unrelated
 * semantic edits. Its configured cap bounds work; this is not a precise resource
 * dependency closure or a scalable large-workspace publication implementation.
 * Later validation must compare the exact resource set as well as generations.
 */
@Injectable()
export class PublicationPlanContextService {
  private readonly logger = new Logger(PublicationPlanContextService.name);

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly screens: ScreensService,
    private readonly revisions: PublicationRevisionsService,
  ) {}

  async capture(
    orgId: string,
    screenId: string,
    sourceDesignId: string,
    manager: EntityManager,
    at: Date,
  ): Promise<AgentPublicationContext> {
    if (![orgId, screenId, sourceDesignId].every(value => typeof value === 'string' && isUUID(value))) {
      throw new BadRequestException('Valid publication organization, screen and design identities are required');
    }
    if (!manager.queryRunner?.isTransactionActive || !(at instanceof Date) || !Number.isFinite(at.getTime())) {
      throw new InternalServerErrorException('Publication context requires an active transaction and server instant');
    }
    const capturedAt = new Date(at.getTime());
    orgId = orgId.toLowerCase();
    screenId = screenId.toLowerCase();
    sourceDesignId = sourceDesignId.toLowerCase();
    try {
      // Sequential reads preserve the supplied transaction's single connection.
      const org = await manager.getRepository(Organization).findOne({
        where: { id: orgId }, select: { id: true, suspendedAt: true },
      });
      if (!org) throw new NotFoundException('Publication workspace is unavailable');
      if (org.suspendedAt != null) this.unsupported('Suspended workspaces cannot prepare publication');
      const screen = await manager.getRepository(Screen).findOne({
        where: { id: screenId, organizationId: orgId },
        select: {
          id: true, organizationId: true, name: true, slug: true, resolutionW: true, resolutionH: true,
          enabled: true, moderationDisabledAt: true, deviceKind: true, currentGroupId: true,
          currentPlaylistId: true, currentKioskAppId: true, emergencyOverrideAlertId: true,
          emergencyOverrideUrl: true,
        },
      });
      if (!screen) throw new NotFoundException('Publication screen is unavailable');
      if (screen.enabled !== true || screen.moderationDisabledAt != null) {
        this.unsupported('Publication review currently requires an enabled, unmoderated screen');
      }
      if (screen.deviceKind !== ScreenDeviceKind.DISPLAY || screen.currentKioskAppId != null) {
        this.unsupported('Kiosk publication review is not supported yet');
      }
      if (screen.currentGroupId != null) this.unsupported('Grouped screen publication review is not supported yet');
      if (screen.emergencyOverrideAlertId != null || screen.emergencyOverrideUrl != null) {
        this.unsupported('An emergency override controls this screen; publication review cannot replace it');
      }
      if (!Number.isSafeInteger(screen.resolutionW) || screen.resolutionW <= 0
        || !Number.isSafeInteger(screen.resolutionH) || screen.resolutionH <= 0) {
        throw new ConflictException('Publication screen dimensions are unavailable');
      }
      const design = await manager.getRepository(Design).findOne({
        where: { id: sourceDesignId, organizationId: orgId },
        select: { id: true, organizationId: true, disabledAt: true },
      });
      if (!design) throw new NotFoundException('Publication source design is unavailable');
      if (design.disabledAt != null) this.unsupported('Moderated designs cannot prepare publication');

      // Membership is independent of currentGroupId. The joined parent supplies
      // tenant scope because screen_group_members has no organizationId column.
      const membership = await manager.getRepository(ScreenGroupMember).findOne({
        where: { screenId, group: { organizationId: orgId } },
        select: { screenId: true, groupId: true },
      });
      if (membership) this.unsupported('Screen-group members are not supported by this publication review');
      const schedule = await manager.getRepository(Schedule).findOne({
        where: { organizationId: orgId, targetType: ScheduleTargetType.SCREEN, targetId: screenId },
        select: { id: true },
      });
      if (schedule) this.unsupported('This screen has a schedule; use manual Vewport publication until scheduled AI review is available');
      // An active alert can precede its screen-pointer fan-out. Until precise
      // alert-target closure is implemented, conservatively refuse the org.
      const alert = await manager.getRepository(AlertBroadcast).findOne({
        where: { organizationId: orgId, status: AlertStatus.ACTIVE }, select: { id: true },
      });
      if (alert) this.unsupported('Publication review is unavailable while this workspace has an active alert');

      // The existing resolver verifies REPEATABLE READ/SERIALIZABLE isolation and
      // reuses this manager for every metadata read. It never hydrates content,
      // signs URLs or clears a stale live binding in metadata-snapshot mode.
      const identity = await this.screens.resolveContentIdentityForScreen(orgId, screenId, {
        metadataSnapshot: { manager, at: capturedAt },
      });
      if (identity.scheduleId !== null || identity.nextBoundaryAt !== null) {
        this.unsupported('Time-varying screen contexts are not supported by this publication review');
      }
      if (identity.contentKind !== null && identity.contentKind !== 'playlist') {
        this.unsupported('This effective screen content is not supported by publication review');
      }
      if ((identity.contentKind === 'playlist' && (typeof identity.contentId !== 'string' || !isUUID(identity.contentId)))
        || (identity.contentKind === null && identity.contentId !== null)) {
        throw new ConflictException('Effective screen content identity is unavailable');
      }
      if (screen.currentPlaylistId !== null && identity.contentId !== screen.currentPlaylistId) {
        throw new ConflictException('The assigned base playlist is unavailable; repair it before publication review');
      }

      const maximum = this.config.get('AGENT_PUBLICATION_MAX_REFERENCES', { infer: true });
      if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 512) {
        throw new InternalServerErrorException('Publication context resource budget is unavailable');
      }
      const rows = await manager.getRepository(PublicationResourceRevision).find({
        where: { organizationId: orgId },
        select: { resourceKind: true, resourceId: true },
        order: { resourceKind: 'ASC', resourceId: 'ASC' },
        take: maximum + 1,
      });
      if (rows.length > maximum) {
        throw new ConflictException({ code: 'AGENT_PUBLICATION_CONTEXT_LIMIT',
          message: 'This workspace exceeds the current conservative publication review resource budget' });
      }
      const references: PublicationResourceRef[] = rows.map(row => ({ kind: row.resourceKind, resourceId: row.resourceId }));
      const required: PublicationResourceRef[] = [
        { kind: 'organization', resourceId: orgId }, { kind: 'screen', resourceId: screenId },
        { kind: 'design', resourceId: sourceDesignId },
      ];
      if (identity.contentKind === 'playlist' && identity.contentId !== null) {
        required.push({ kind: 'playlist', resourceId: identity.contentId });
      }
      if (required.some(reference => !references.some(candidate => candidate.kind === reference.kind && candidate.resourceId === reference.resourceId))) {
        throw new ConflictException('Required publication resource revisions are unavailable');
      }
      const revisions = await this.revisions.readMany(orgId, references, manager);
      // Fingerprint the full identity rather than returning a possible URL.
      // referenceId is always a UUID or null, even if new resolver arms are added.
      const referenceId = typeof identity.contentId === 'string' && isUUID(identity.contentId)
        ? identity.contentId.toLowerCase() : null;
      const fingerprint = createHash('sha256').update(JSON.stringify({
        format: 1, kind: identity.contentKind, identity: identity.contentId,
      })).digest('hex');
      return {
        capturedAt: capturedAt.toISOString(),
        target: { id: screen.id, name: screen.name, slug: screen.slug, width: screen.resolutionW, height: screen.resolutionH },
        priorAssignment: { playlistId: screen.currentPlaylistId, groupId: screen.currentGroupId, kioskAppId: screen.currentKioskAppId },
        effective: { kind: identity.contentKind, referenceId, fingerprint, nextBoundaryAt: null },
        revisions,
      };
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Publication context capture failed', new Error('Sanitized publication context storage failure').stack);
      throw new ServiceUnavailableException('Publication context is unavailable. No publication was authorized.');
    }
  }

  private unsupported(message: string): never {
    throw new ConflictException({ code: 'AGENT_PUBLICATION_CONTEXT_UNSUPPORTED', message });
  }
}
