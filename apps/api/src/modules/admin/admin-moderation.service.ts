import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type FindOptionsWhere } from 'typeorm';
import {
  OrgPlan,
  PlatformAuditAction,
  type AdminScreenCurrentContent,
  type ModerationStateResponse,
  type ProofOfPlayPage,
} from '@vewport/shared-types';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { Design } from '../designs/entities/design.entity';
import { Screen } from '../screens/entities/screen.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { User } from '../users/entities/user.entity';
import { AuthPairCacheService } from '../../common/auth-pair/auth-pair-cache.service';
import { ScreensService } from '../screens/screens.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { AuthService } from '../auth/auth.service';
import { UsersService } from '../users/users.service';
import {
  FREE_PERIOD_MONTHS,
  defaultLimitsFor,
  resolveFreeExpiresAt,
} from '../organizations/organizations.service';
import { StripeService } from '../billing/stripe.service';
import { PlatformAuditService } from './platform-audit.service';
import { toAdminOrgSummary } from './admin-content.service';
import type { AdminOrgSummary } from './types/admin-content-rows';
import type { AdminProofOfPlayQueryDto } from './dto/moderation-action.dto';

/**
 * Identity of the SUPER_ADMIN performing a moderation action, threaded
 * from the controller (CurrentUser + resolveClientIp) into the audit row.
 */
export interface ModerationActor {
  userId: string;
  email: string;
  ip: string | null;
}

/**
 * SUPER_ADMIN moderation write service (Workstream E): per-target
 * disable/enable for media, designs and screens, plus whole-org
 * suspend/unsuspend, each audit-logged with the recorded reason.
 *
 * Cross-org BY DESIGN — every method here loads its target by bare id.
 * That is the entire point of platform moderation (acting on ANOTHER
 * tenant's content), so the usual orgId-scoped query rule does not apply;
 * access is gated upstream by `SystemRoleGuard` (SUPER_ADMIN only), the
 * same trust model as {@link AdminContentService}.
 *
 * Idempotency: re-disabling an already-disabled target (or re-enabling an
 * enabled one) is a NO-OP returning the current state with
 * `changed: false` — no write, no audit row — so admin-console retries
 * can never double-log or clobber the original reason/timestamp.
 */
@Injectable()
export class AdminModerationService {
  private readonly logger = new Logger(AdminModerationService.name);

  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly screens: ScreensService,
    private readonly analytics: AnalyticsService,
    private readonly auth: AuthService,
    private readonly users: UsersService,
    private readonly stripe: StripeService,
    private readonly audit: PlatformAuditService,
    // Auth-pair cache (SECURITY.md I-32): org suspension flips invalidate the
    // whole org's cached pairs. `@Optional()` + appended LAST for positional-
    // mock alignment; always bound in production (AdminModule imports
    // AuthPairModule).
    @Optional()
    private readonly authPairCache?: AuthPairCacheService,
  ) {}

  // ------------------------------------------------------------
  // Media
  // ------------------------------------------------------------

  async setMediaDisabled(
    id: string,
    disable: boolean,
    reason: string | undefined,
    actor: ModerationActor,
  ): Promise<ModerationStateResponse> {
    const media = await this.loadOrThrow(this.mediaRepo, id, 'Media asset');
    const wasDisabled = media.disabledAt != null;
    if (wasDisabled === disable) {
      return this.noopState('media', id, media.disabledAt, media.disabledReason);
    }

    const now = new Date();
    const nextAt = disable ? now : null;
    const nextReason = disable ? (reason ?? null) : null;
    try {
      await this.mediaRepo.update(
        { id },
        { disabledAt: nextAt, disabledReason: nextReason },
      );
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setMediaDisabled', id);
    }

    this.logger.log(
      (disable ? 'Disabled' : 'Re-enabled') +
        ' media ' + id + ' ("' + media.fileName + '") in org ' +
        media.organizationId + ' by ' + actor.email,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: disable
        ? PlatformAuditAction.DISABLE_MEDIA
        : PlatformAuditAction.ENABLE_MEDIA,
      targetType: 'media',
      targetId: id,
      metadata: {
        reason,
        organizationId: media.organizationId,
        targetLabel: media.fileName,
        before: {
          disabledAt: media.disabledAt ? media.disabledAt.toISOString() : null,
          disabledReason: media.disabledReason,
        },
        after: {
          disabledAt: nextAt ? nextAt.toISOString() : null,
          disabledReason: nextReason,
        },
      },
      ip: actor.ip,
    });

    // Dashboard fan-out so an open editor/library in the owning org
    // refreshes its view. Best-effort (notifyEntityUpdated never throws);
    // the player side picks the change up via composition resolution
    // (disabled media resolves to a blank frame) on its next refresh.
    await this.screens.notifyEntityUpdated(
      media.organizationId,
      'media',
      id,
      null,
    );

    return {
      id,
      targetType: 'media',
      disabled: disable,
      disabledAt: nextAt ? nextAt.toISOString() : null,
      disabledReason: nextReason,
      changed: true,
    };
  }

  // ------------------------------------------------------------
  // Designs
  // ------------------------------------------------------------

  async setDesignDisabled(
    id: string,
    disable: boolean,
    reason: string | undefined,
    actor: ModerationActor,
  ): Promise<ModerationStateResponse> {
    const design = await this.loadOrThrow(this.designRepo, id, 'Design');
    const wasDisabled = design.disabledAt != null;
    if (wasDisabled === disable) {
      return this.noopState('design', id, design.disabledAt, design.disabledReason);
    }

    const now = new Date();
    const nextAt = disable ? now : null;
    const nextReason = disable ? (reason ?? null) : null;
    try {
      await this.designRepo.update(
        { id },
        { disabledAt: nextAt, disabledReason: nextReason },
      );
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setDesignDisabled', id);
    }

    this.logger.log(
      (disable ? 'Disabled' : 'Re-enabled') +
        ' design ' + id + ' ("' + design.name + '") in org ' +
        design.organizationId + ' by ' + actor.email,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: disable
        ? PlatformAuditAction.DISABLE_DESIGN
        : PlatformAuditAction.ENABLE_DESIGN,
      targetType: 'design',
      targetId: id,
      metadata: {
        reason,
        organizationId: design.organizationId,
        targetLabel: design.name,
        before: {
          disabledAt: design.disabledAt ? design.disabledAt.toISOString() : null,
          disabledReason: design.disabledReason,
        },
        after: {
          disabledAt: nextAt ? nextAt.toISOString() : null,
          disabledReason: nextReason,
        },
      },
      ip: actor.ip,
    });

    // Dashboard fan-out + screen fan-out. The compositions walk re-resolves
    // every screen showing this design (through any wrapper composition /
    // playlist / video-wall zone), so the takedown — or the restore —
    // reaches the glass immediately. Both helpers are fire-and-log.
    await this.screens.notifyEntityUpdated(
      design.organizationId,
      'design',
      id,
      null,
    );
    await this.screens.notifyDesignUpdatedViaCompositions(
      design.organizationId,
      id,
      null,
    );

    return {
      id,
      targetType: 'design',
      disabled: disable,
      disabledAt: nextAt ? nextAt.toISOString() : null,
      disabledReason: nextReason,
      changed: true,
    };
  }

  // ------------------------------------------------------------
  // Screens
  // ------------------------------------------------------------

  async setScreenDisabled(
    id: string,
    disable: boolean,
    reason: string | undefined,
    actor: ModerationActor,
  ): Promise<ModerationStateResponse> {
    const screen = await this.loadOrThrow(this.screenRepo, id, 'Screen');
    const wasDisabled = screen.moderationDisabledAt != null;
    if (wasDisabled === disable) {
      return this.noopState(
        'screen',
        id,
        screen.moderationDisabledAt,
        screen.moderationDisabledReason,
      );
    }

    const now = new Date();
    const nextAt = disable ? now : null;
    const nextReason = disable ? (reason ?? null) : null;
    try {
      await this.screenRepo.update(
        { id },
        { moderationDisabledAt: nextAt, moderationDisabledReason: nextReason },
      );
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setScreenDisabled', id);
    }

    this.logger.log(
      (disable ? 'Moderation-disabled' : 'Moderation-re-enabled') +
        ' screen ' + id + ' ("' + screen.name + '") in org ' +
        screen.organizationId + ' by ' + actor.email,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: disable
        ? PlatformAuditAction.DISABLE_SCREEN
        : PlatformAuditAction.ENABLE_SCREEN,
      targetType: 'screen',
      targetId: id,
      metadata: {
        reason,
        organizationId: screen.organizationId,
        targetLabel: screen.name,
        before: {
          moderationDisabledAt: screen.moderationDisabledAt
            ? screen.moderationDisabledAt.toISOString()
            : null,
          moderationDisabledReason: screen.moderationDisabledReason,
        },
        after: {
          moderationDisabledAt: nextAt ? nextAt.toISOString() : null,
          moderationDisabledReason: nextReason,
        },
      },
      ip: actor.ip,
    });

    // Same blackout push the operator enabled-toggle uses: re-resolve the
    // screen (the resolver now lands on the moderation `sleep` arm — or,
    // on re-enable, the restored content) and push it to the live player.
    await this.screens.pushResolvedContentToScreens(screen.organizationId, [
      id,
    ]);

    return {
      id,
      targetType: 'screen',
      disabled: disable,
      disabledAt: nextAt ? nextAt.toISOString() : null,
      disabledReason: nextReason,
      changed: true,
    };
  }

  // ------------------------------------------------------------
  // Organizations
  // ------------------------------------------------------------

  async setOrgSuspended(
    id: string,
    suspend: boolean,
    reason: string | undefined,
    actor: ModerationActor,
  ): Promise<ModerationStateResponse> {
    const org = await this.loadOrThrow(this.orgRepo, id, 'Organization');
    const wasSuspended = org.suspendedAt != null;
    if (wasSuspended === suspend) {
      return this.noopState('org', id, org.suspendedAt, org.suspendedReason);
    }

    const now = new Date();
    const nextAt = suspend ? now : null;
    const nextReason = suspend ? (reason ?? null) : null;
    try {
      await this.orgRepo.update(
        { id },
        { suspendedAt: nextAt, suspendedReason: nextReason },
      );
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setOrgSuspended', id);
    }

    // I-32: drop every cached auth-pair of this org so the suspension (or the
    // un-suspension) binds on members' next requests, not up to 30s later.
    // Fire-and-forget — cache maintenance never blocks a moderation action.
    void this.authPairCache?.invalidateOrg(id);

    this.logger.log(
      (suspend ? 'Suspended' : 'Un-suspended') +
        ' organization ' + id + ' ("' + org.name + '") by ' + actor.email,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: suspend
        ? PlatformAuditAction.SUSPEND_ORG
        : PlatformAuditAction.UNSUSPEND_ORG,
      targetType: 'org',
      targetId: id,
      metadata: {
        reason,
        organizationId: id,
        targetLabel: org.name,
        before: {
          suspendedAt: org.suspendedAt ? org.suspendedAt.toISOString() : null,
          suspendedReason: org.suspendedReason,
        },
        after: {
          suspendedAt: nextAt ? nextAt.toISOString() : null,
          suspendedReason: nextReason,
        },
      },
      ip: actor.ip,
    });

    // Blackout (or restore) every screen in the org immediately — samples
    // included since ADR 171, the same target set an org-wide emergency
    // broadcast reaches. Each
    // screen re-resolves through the suspension-aware resolver, so the
    // suspend direction pushes the blank `sleep` arm and the unsuspend
    // direction pushes the restored content. Best-effort per screen.
    try {
      const screenIds = await this.screens.listBroadcastTargetScreenIds(id);
      await this.screens.pushResolvedContentToScreens(id, screenIds);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Suspension fan-out failed for org ' + id + ': ' + err.message,
      );
    }

    return {
      id,
      targetType: 'org',
      disabled: suspend,
      disabledAt: nextAt ? nextAt.toISOString() : null,
      disabledReason: nextReason,
      changed: true,
    };
  }

  // ------------------------------------------------------------
  // Users — global ban
  // ------------------------------------------------------------

  /**
   * Globally ban (or reinstate) a single user across EVERY org. A ban stamps
   * the `disabled_at` column — after which the auth layer refuses to issue or
   * accept any session for the account — AND immediately revokes live sessions
   * (refresh tokens + token version), so an already-signed-in user is kicked
   * on their very next request rather than at access-token expiry.
   *
   * Cross-org BY DESIGN: this restricts the human, not a tenant, so the bare
   * id load + the orgId-scoped query rule do not apply (gated upstream by the
   * platform-admin guards). Idempotent: re-banning a banned user (or
   * re-enabling an enabled one) is a NO-OP — no write, no audit, no session
   * churn — returning the current state with `changed: false`.
   *
   * No sole-owner guard: per spec, banning the sole owner of an org is allowed
   * (org suspension is the separate, org-level lever). The action is loudly
   * logged + audited so the consequence is visible.
   */
  async setUserDisabled(
    id: string,
    disable: boolean,
    reason: string | undefined,
    actor: ModerationActor,
  ): Promise<ModerationStateResponse> {
    const user = await this.loadOrThrow(this.userRepo, id, 'User');
    const wasDisabled = user.disabledAt != null;
    if (wasDisabled === disable) {
      return this.noopState('user', id, user.disabledAt, user.disabledReason);
    }

    const nextReason = disable ? (reason ?? null) : null;
    let updated: User;
    try {
      updated = await this.users.setDisabled(id, disable, nextReason);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setUserDisabled', id);
    }

    // On a ban, kick every live session NOW: bump the access-token generation
    // (so outstanding JWTs fail JwtStrategy.validate on their next request) and
    // revoke the refresh tokens (so they can't be exchanged for a new one).
    // Both are best-effort — the persisted ban already locks login + validate.
    if (disable) {
      try {
        await this.users.bumpTokenVersion(id);
        await this.auth.revokeAllForUser(id, 'platform-ban');
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Session-revoke fan-out failed for banned user ' + id + ': ' + err.message,
        );
      }
    }

    this.logger.log(
      (disable ? 'Banned' : 'Reinstated') +
        ' user ' + id + ' ("' + updated.email + '") by ' + actor.email,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: disable
        ? PlatformAuditAction.DISABLE_USER
        : PlatformAuditAction.ENABLE_USER,
      targetType: 'user',
      targetId: id,
      metadata: {
        reason,
        targetLabel: updated.email,
        before: {
          disabledAt: user.disabledAt ? user.disabledAt.toISOString() : null,
          disabledReason: user.disabledReason,
        },
        after: {
          disabledAt: updated.disabledAt ? updated.disabledAt.toISOString() : null,
          disabledReason: updated.disabledReason,
        },
      },
      ip: actor.ip,
    });

    return {
      id,
      targetType: 'user',
      disabled: disable,
      disabledAt: updated.disabledAt ? updated.disabledAt.toISOString() : null,
      disabledReason: updated.disabledReason,
      changed: true,
    };
  }

  // ------------------------------------------------------------
  // Organizations — force-downgrade subscription to FREE
  // ------------------------------------------------------------

  /**
   * Platform-owner "cancel subscription": force an org down to the FREE plan
   * (plan + limits reset to `defaultLimitsFor(FREE)`). Best-effort cancels the
   * Stripe subscription too — {@link StripeService.cancelSubscription} is
   * stub-safe (in BILLING_STUB_MODE it returns a synthetic canceled summary
   * without touching Stripe), and a cancel failure NEVER fails the local
   * downgrade (the org is already FREE in our system of record).
   *
   * The existing SCREEN_QUOTA_GRACE sweep handles disabling excess screens
   * after the limit drop, so this method deliberately does NOT touch screens.
   * Idempotent: downgrading an already-FREE org is a NO-OP (`changed: false`).
   */
  async downgradeOrgPlan(
    id: string,
    reason: string | undefined,
    actor: ModerationActor,
  ): Promise<ModerationStateResponse> {
    const org = await this.loadOrThrow(this.orgRepo, id, 'Organization');
    const beforePlan = org.plan;
    if (beforePlan === OrgPlan.FREE) {
      this.logger.log(
        'Org downgrade no-op on ' + id + ' (already on the FREE plan)',
      );
      return {
        id,
        targetType: 'org',
        disabled: false,
        disabledAt: null,
        disabledReason: null,
        changed: false,
      };
    }

    const stripeSubscriptionId = org.stripeSubscriptionId;
    try {
      await this.orgRepo.update(
        { id },
        {
          plan: OrgPlan.FREE,
          limits: defaultLimitsFor(OrgPlan.FREE),
        },
      );
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'downgradeOrgPlan', id);
    }

    // Best-effort cancel the Stripe subscription so the customer stops being
    // billed. Stub-safe; a failure is logged and swallowed (local plan is the
    // source of truth and is already FREE). Skipped when there is no sub id.
    if (stripeSubscriptionId) {
      try {
        await this.stripe.cancelSubscription(stripeSubscriptionId);
        this.logger.log(
          'Cancelled Stripe subscription ' + stripeSubscriptionId +
            ' for downgraded org ' + id,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Stripe cancel failed for org ' + id + ' (sub ' +
            stripeSubscriptionId + '): ' + err.message +
            ' — org is already FREE locally',
        );
      }
    }

    this.logger.log(
      'Downgraded organization ' + id + ' ("' + org.name + '") from ' +
        beforePlan + ' to FREE by ' + actor.email,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.DOWNGRADE_ORG_PLAN,
      targetType: 'org',
      targetId: id,
      metadata: {
        reason,
        organizationId: id,
        targetLabel: org.name,
        plan: OrgPlan.FREE,
        before: { plan: beforePlan },
        after: { plan: OrgPlan.FREE },
      },
      ip: actor.ip,
    });

    return {
      id,
      targetType: 'org',
      disabled: false,
      disabledAt: null,
      disabledReason: null,
      changed: true,
    };
  }

  // ------------------------------------------------------------
  // Organizations — set / extend / clear the FREE-period expiry
  // ------------------------------------------------------------

  /**
   * Platform-staff "extend the free period": stamp an explicit
   * `free_expires_at` on the org (or clear it back to the lazy default,
   * `createdAt` + {@link FREE_PERIOD_MONTHS}) so support can unlock a
   * FREE-period-expired customer without raw prod SQL.
   *
   * PAST dates are ACCEPTED — that is the deliberate-lock direction — but
   * logged at WARN so the consequence (playback locks on the next player
   * config refresh) is visible in the log stream. The value is stored on
   * any plan (it only bites while `plan === FREE`; see `isFreeExpired`).
   * Players pick a change up on their next config refresh (one heartbeat)
   * — no live fan-out, an unlock is not latency-critical.
   *
   * Idempotent: re-submitting the already-stored value (or clearing an
   * already-cleared column) is a NO-OP — no write, no audit row — so
   * admin-console retries can never double-log. Every real change writes
   * a platform-audit entry with the stored AND resolved before/after.
   */
  async setOrgFreePeriod(
    id: string,
    freeExpiresAtIso: string | null,
    reason: string | undefined,
    actor: ModerationActor,
  ): Promise<AdminOrgSummary> {
    const org = await this.loadOrThrow(this.orgRepo, id, 'Organization');

    let next: Date | null = null;
    if (freeExpiresAtIso !== null) {
      next = new Date(freeExpiresAtIso);
      if (Number.isNaN(next.getTime())) {
        throw new BadRequestException(
          'freeExpiresAt must be a valid ISO-8601 date or null',
        );
      }
    }

    const beforeStored = org.freeExpiresAt ?? null;
    const beforeResolved = resolveFreeExpiresAt(org);
    const unchanged =
      (beforeStored === null && next === null) ||
      (beforeStored !== null &&
        next !== null &&
        beforeStored.getTime() === next.getTime());
    if (unchanged) {
      this.logger.log(
        'Free-period no-op on org ' + id + ' (already at the requested value)',
      );
      return toAdminOrgSummary(org);
    }

    try {
      await this.orgRepo.update({ id }, { freeExpiresAt: next });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setOrgFreePeriod', id);
    }

    if (next !== null && next.getTime() <= Date.now()) {
      this.logger.warn(
        'Set org ' + id + ' ("' + org.name + '") free-period expiry to the PAST (' +
          next.toISOString() + ') by ' + actor.email +
          ' — FREE playback locks on the next player refresh',
      );
    } else {
      this.logger.log(
        'Set org ' + id + ' ("' + org.name + '") free-period expiry to ' +
          (next
            ? next.toISOString()
            : 'null (lazy default: createdAt + ' + FREE_PERIOD_MONTHS + ' month)') +
          ' by ' + actor.email,
      );
    }

    // Mutate the loaded row so the resolved after-value + returned summary
    // reflect the write without a re-read.
    org.freeExpiresAt = next;
    const afterResolved = resolveFreeExpiresAt(org);

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.SET_ORG_FREE_PERIOD,
      targetType: 'org',
      targetId: id,
      metadata: {
        reason,
        organizationId: id,
        targetLabel: org.name,
        plan: org.plan,
        before: {
          freeExpiresAt: beforeStored ? beforeStored.toISOString() : null,
          resolvedFreeExpiresAt: beforeResolved
            ? beforeResolved.toISOString()
            : null,
        },
        after: {
          freeExpiresAt: next ? next.toISOString() : null,
          resolvedFreeExpiresAt: afterResolved
            ? afterResolved.toISOString()
            : null,
        },
      },
      ip: actor.ip,
    });

    return toAdminOrgSummary(org);
  }

  // ------------------------------------------------------------
  // Screen inspector (read-only)
  // ------------------------------------------------------------

  /**
   * The resolved now-playing stack for one screen (cross-org): which arm
   * won (`nowPlaying.source`), the playlist/composition/schedule labels,
   * plus the screen's moderation + org-suspension state. Reuses
   * `ScreensService.getNowPlaying` so the inspector reports EXACTLY what
   * the org dashboard (and the player resolver) would.
   */
  async getScreenCurrentContent(id: string): Promise<AdminScreenCurrentContent> {
    const screen = await this.loadOrThrow(this.screenRepo, id, 'Screen');
    const org = await this.orgRepo.findOne({
      where: { id: screen.organizationId },
    });
    let nowPlaying: AdminScreenCurrentContent['nowPlaying'];
    try {
      nowPlaying = await this.screens.getNowPlaying(
        screen.organizationId,
        screen.id,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to resolve now-playing for screen ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to resolve the screen’s current content',
      );
    }
    return {
      screen: {
        id: screen.id,
        name: screen.name,
        slug: screen.slug,
        organizationId: screen.organizationId,
        organizationName: org ? org.name : '',
        enabled: screen.enabled,
        moderationDisabledAt: screen.moderationDisabledAt
          ? screen.moderationDisabledAt.toISOString()
          : null,
        moderationDisabledReason: screen.moderationDisabledReason,
        orgSuspendedAt:
          org && org.suspendedAt ? org.suspendedAt.toISOString() : null,
      },
      nowPlaying,
    };
  }

  /**
   * Recent proof-of-play events for one screen (cross-org), newest first,
   * capped at 100 — delegated to the org-scoped AnalyticsService with the
   * screen's OWN org + id, so tenant scoping inside the analytics layer
   * stays intact (we resolve the org server-side, never from the caller).
   */
  async getScreenProofOfPlay(
    id: string,
    query: AdminProofOfPlayQueryDto,
  ): Promise<ProofOfPlayPage> {
    const screen = await this.loadOrThrow(this.screenRepo, id, 'Screen');
    try {
      return await this.analytics.proofOfPlay(
        screen.organizationId,
        { screenId: screen.id, from: query.from, to: query.to },
        undefined,
        query.pageSize,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to read proof-of-play for screen ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to read proof-of-play events',
      );
    }
  }

  // ------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------

  /** Cross-org load (SUPER_ADMIN) — 404 when the id does not exist at all. */
  private async loadOrThrow<T extends { id: string }>(
    repo: Repository<T>,
    id: string,
    label: string,
  ): Promise<T> {
    let row: T | null;
    try {
      row = await repo.findOne({ where: { id } as FindOptionsWhere<T> });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'load ' + label, id);
    }
    if (!row) {
      throw new NotFoundException(label + ' ' + id + ' not found');
    }
    return row;
  }

  /** Idempotent no-op response: current state, `changed: false`. */
  private noopState(
    targetType: ModerationStateResponse['targetType'],
    id: string,
    at: Date | null,
    reason: string | null,
  ): ModerationStateResponse {
    this.logger.log(
      'Moderation no-op on ' + targetType + ' ' + id +
        ' (already in requested state)',
    );
    return {
      id,
      targetType,
      // `!= null` (not `!== null`): a legacy row hydrated without the
      // column reads as undefined and must report "enabled".
      disabled: at != null,
      disabledAt: at ? at.toISOString() : null,
      disabledReason: reason,
      changed: false,
    };
  }

  private wrapPersistError(error: unknown, op: string, id: string): Error {
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error(
      'AdminModerationService.' + op + ' failed for ' + id + ': ' + err.message,
      err.stack,
    );
    return new InternalServerErrorException('Moderation action failed');
  }
}
