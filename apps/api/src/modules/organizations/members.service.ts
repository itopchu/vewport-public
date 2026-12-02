import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import {
  AuditAction,
  DOMAIN_POLICY_BLOCKED_CODE,
  type DomainPolicyBlockedError,
  InvitationStatus,
  OrgRole,
  WebhookEventType,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import type { PaginatedResult } from '@vewport/shared-types';
import type { PaginationDto } from '../../common/dto/pagination.dto';
import { resolveActorLabel } from '../../common/audit/actor-label';
import { AuthPairCacheService } from '../../common/auth-pair/auth-pair-cache.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { MailService } from '../../mail/mail.service';
import { WebhookDeliveryService } from '../webhooks/webhook-delivery.service';
import { User } from '../users/entities/user.entity';
import { Invitation } from './entities/invitation.entity';
import { Membership } from './entities/membership.entity';
import { Organization } from './entities/organization.entity';
import { OrganizationAccessPolicyService } from './organization-access-policy.service';
import type { InvitableOrgRole } from './dto/invite-member.dto';
import type { MemberListItemDto } from './dto/member-list-item.dto';
import type { PendingInvitationListItemDto } from './dto/pending-invitation-list-item.dto';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const BCRYPT_ROUNDS = 12;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export interface InviteMemberResult {
  /**
   * The pending invitation just issued. ADR 182 (consent-at-accept): an invite
   * NEVER writes a Membership — the Invitation row IS the pending state, and the
   * active membership is only minted when the invitee accepts.
   */
  invitation: PendingInvitationListItemDto;
  acceptUrl: string | null;
}

/**
 * Acting user for a member-management mutation. `label` is the
 * denormalised display name/email snapshotted onto audit-log rows so
 * the entry survives deletion of the actor.
 */
export interface MemberActor {
  id: string;
  role: OrgRole;
  label: string;
}

export interface ListMembersOptions {
  includeInactive: boolean;
}

@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);
  private readonly appUrl: string;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly dataSource: DataSource,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Membership)
    private readonly membershipRepo: Repository<Membership>,
    @InjectRepository(Invitation)
    private readonly invitationRepo: Repository<Invitation>,
    private readonly mail: MailService,
    @Inject(forwardRef(() => AuditLogService))
    private readonly auditLog: AuditLogService,
    /**
     * Invitation domain access policy (ADR 176, SECURITY.md I-34). REQUIRED —
     * this is a security gate on both membership-adding invitation paths, so
     * it must not be `@Optional()`-silently-absent the way the best-effort
     * webhook fan-out below is. Positional test harnesses pass a stub here.
     */
    private readonly accessPolicy: OrganizationAccessPolicyService,
    /**
     * Outbound-webhook fan-out. `@Optional()` so the organizations
     * module still constructs where `WebhooksModule` is absent
     * (tests / cut-down deployments); when unbound, an invite simply
     * isn't delivered as a webhook.
     */
    @Optional()
    private readonly webhooks: WebhookDeliveryService | undefined = undefined,
    /**
     * Auth-pair cache (SECURITY.md I-32): every membership write below DELs
     * the affected `(userId, orgId)` entry so role changes / removals take
     * effect on the next request instead of up to 30s later. `@Optional()` +
     * appended LAST for positional-mock alignment; always bound in
     * production (OrganizationsModule imports AuthPairModule).
     */
    @Optional()
    private readonly authPairCache?: AuthPairCacheService,
  ) {
    this.appUrl = config.get('APP_URL', { infer: true });
  }

  async list(
    orgId: string,
    pagination: PaginationDto,
    options: ListMembersOptions,
  ): Promise<PaginatedResult<MemberListItemDto>> {
    const qb = this.membershipRepo
      .createQueryBuilder('m')
      .innerJoinAndSelect('m.user', 'u')
      .where('m.organizationId = :orgId', { orgId })
      .orderBy('m.createdAt', 'ASC')
      .skip(pagination.skip)
      .take(pagination.take);
    if (!options.includeInactive) {
      qb.andWhere('m.isActive = true');
    }

    const [rows, total] = await qb.getManyAndCount();
    if (rows.length === 0) {
      return {
        data: [],
        meta: {
          page: pagination.page,
          pageSize: pagination.pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pagination.pageSize)),
        },
      };
    }

    // ADR 182 (consent-at-accept): a member is ALWAYS an active, accepted
    // membership now — pending invitees hold only an Invitation row and never
    // appear here (they surface in the Invitations tab). The former
    // pending-invitation cross-join and `invitationPending` flag are gone.
    const data: MemberListItemDto[] = rows.map((m) => ({
      id: m.id,
      userId: m.userId,
      email: m.user.email,
      firstName: m.user.firstName,
      lastName: m.user.lastName,
      avatarUrl: m.user.avatarUrl,
      role: m.role,
      isActive: m.isActive,
      emailVerified: m.user.emailVerified,
      createdAt: m.createdAt.toISOString(),
      lastLoginAt: m.user.lastLoginAt ? m.user.lastLoginAt.toISOString() : null,
    }));

    return {
      data,
      meta: {
        page: pagination.page,
        pageSize: pagination.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pagination.pageSize)),
      },
    };
  }

  async invite(
    orgId: string,
    inviter: {
      id: string;
      firstName: string;
      lastName: string;
      email: string;
    },
    dto: { email: string; role: InvitableOrgRole },
    organization: Organization,
    options?: { isSuperAdmin?: boolean },
  ): Promise<InviteMemberResult> {
    const email = dto.email.toLowerCase();

    // Invitation domain access policy (ADR 176, SECURITY.md I-34): the org's
    // allow/block policy gates EVERY inviter — OWNER and ADMIN included; only
    // a platform SUPER_ADMIN bypasses (matching the pairing-lock bypass
    // pattern, I-33). Runs BEFORE any row is written so a refused invite
    // leaves no stub user/membership/invitation behind.
    if (options?.isSuperAdmin) {
      this.logger.warn(
        'Domain access policy BYPASSED by platform SUPER_ADMIN ' +
          inviter.id + ' inviting ' + email + ' to org ' + orgId,
      );
    } else {
      await this.accessPolicy.assertEmailAllowed(orgId, email);
    }

    const existingUser = await this.userRepo.findOne({ where: { email } });

    const result = existingUser
      ? await this.inviteExistingUser(orgId, inviter, existingUser, dto.role, organization)
      : await this.inviteNewUser(orgId, inviter, email, dto.role, organization);

    // Best-effort audit entry — never blocks the invite.
    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: inviter.id,
      actorLabel: resolveActorLabel({
        firstName: inviter.firstName,
        lastName: inviter.lastName,
        email: inviter.email,
      }),
      action: AuditAction.MEMBER_INVITED,
      targetType: 'member',
      targetId: result.invitation.id,
      targetLabel: email,
      metadata: { invitedEmail: email, invitedRole: dto.role },
    });

    // Best-effort outbound-webhook fan-out alongside the audit entry.
    // `dispatch` never throws — a webhook failure must not affect the
    // invite, which has already succeeded by this point.
    if (this.webhooks) {
      void this.webhooks.dispatch(orgId, WebhookEventType.MEMBER_INVITED, {
        invitationId: result.invitation.id,
        invitedEmail: email,
        invitedRole: dto.role,
        invitedByUserId: inviter.id,
      });
    }

    return result;
  }

  /**
   * ADR 182 (consent-at-accept): invite an ALREADY-EXISTING user. No silent
   * auto-join — this only issues a PENDING invitation; the invitee accepts from
   * their authenticated inbox (Sub-wave 2), which is what mints the active
   * membership. 409 if they are already an active member, or already hold a
   * pending invitation (uq_invitations_org_email_pending).
   */
  private async inviteExistingUser(
    orgId: string,
    inviter: { id: string; firstName: string; lastName: string; email: string },
    user: User,
    role: InvitableOrgRole,
    organization: Organization,
  ): Promise<InviteMemberResult> {
    const existing = await this.membershipRepo.findOne({
      where: { userId: user.id, organizationId: orgId },
    });
    if (existing?.isActive) {
      throw new ConflictException(
        'User ' + user.email + ' is already an active member of this organization',
      );
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    let invitation: Invitation;
    try {
      invitation = await this.invitationRepo.save(
        this.invitationRepo.create({
          organizationId: orgId,
          userId: user.id,
          email: user.email,
          role,
          tokenHash,
          expiresAt,
          status: InvitationStatus.PENDING,
          invitedByUserId: inviter.id,
        }),
      );
    } catch (error: unknown) {
      if (
        error instanceof QueryFailedError &&
        error.message.toLowerCase().includes('uq_invitations_org_email_pending')
      ) {
        throw new ConflictException(
          'An outstanding invitation already exists for ' + user.email + ' in this organization',
        );
      }
      throw error;
    }

    const acceptUrl = this.buildAcceptUrl(rawToken, user.email);
    const inviterName = (inviter.firstName + ' ' + inviter.lastName).trim() || 'A team member';
    await this.mail.sendOrgInvitation(user.email, {
      orgName: organization.name,
      inviterName,
      acceptUrl,
      expiresInDays: Math.round(INVITATION_TTL_MS / (24 * 60 * 60 * 1000)),
    });

    this.logger.log(
      'Invitation ' + invitation.id + ' issued for existing user ' + user.id +
        ' to org ' + orgId + ' as ' + role,
    );

    return {
      invitation: this.toInvitationListItem(invitation, inviter, user.email, role, expiresAt),
      acceptUrl: this.disclosableAcceptUrl(acceptUrl),
    };
  }

  /**
   * ADR 182 (consent-at-accept): invite a brand-new email. Creates the stub
   * User (needed only for the `invitation.userId` FK) and the PENDING
   * Invitation atomically — and NOTHING else. No Membership is written; the
   * active seat is minted by `AuthService.acceptInvite` when the invitee sets
   * their first password.
   */
  private async inviteNewUser(
    orgId: string,
    inviter: { id: string; firstName: string; lastName: string; email: string },
    email: string,
    role: InvitableOrgRole,
    organization: Organization,
  ): Promise<InviteMemberResult> {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    const throwawayPassword = crypto.randomBytes(32).toString('base64url');
    const throwawayHash = await bcrypt.hash(throwawayPassword, BCRYPT_ROUNDS);

    const { invitation } = await this.dataSource.transaction(async (tx) => {
      const userRepo = tx.getRepository(User);
      const invitationRepo = tx.getRepository(Invitation);

      // Reuse an existing stub row for this email if one already exists (a
      // prior invite that was cancelled/expired), so the FK below resolves.
      let createdUser = await userRepo.findOne({ where: { email } });
      if (!createdUser) {
        createdUser = await userRepo.save(
          userRepo.create({
            email,
            passwordHash: throwawayHash,
            firstName: 'Invited',
            lastName: 'Member',
            emailVerified: false,
          }),
        );
      }

      let createdInvitation: Invitation;
      try {
        createdInvitation = await invitationRepo.save(
          invitationRepo.create({
            organizationId: orgId,
            userId: createdUser.id,
            email,
            role,
            tokenHash,
            expiresAt,
            status: InvitationStatus.PENDING,
            invitedByUserId: inviter.id,
          }),
        );
      } catch (error: unknown) {
        if (
          error instanceof QueryFailedError &&
          error.message.toLowerCase().includes('uq_invitations_org_email_pending')
        ) {
          throw new ConflictException(
            'An outstanding invitation already exists for ' + email + ' in this organization',
          );
        }
        throw error;
      }

      return { invitation: createdInvitation };
    });

    const acceptUrl = this.buildAcceptUrl(rawToken, email);
    const inviterName = (inviter.firstName + ' ' + inviter.lastName).trim() || 'A team member';
    await this.mail.sendOrgInvitation(email, {
      orgName: organization.name,
      inviterName,
      acceptUrl,
      expiresInDays: Math.round(INVITATION_TTL_MS / (24 * 60 * 60 * 1000)),
    });

    this.logger.log(
      'Invitation ' + invitation.id + ' issued for ' + email + ' to org ' + orgId + ' as ' + role,
    );

    return {
      invitation: this.toInvitationListItem(invitation, inviter, email, role, expiresAt),
      acceptUrl: this.disclosableAcceptUrl(acceptUrl),
    };
  }

  /**
   * Project a freshly-created Invitation into the pending-invitation row shape
   * (same DTO the Invitations tab renders). `invitedByName` falls back to the
   * inviter's email when both names are blank, mirroring {@link listInvitations}.
   */
  private toInvitationListItem(
    invitation: Invitation,
    inviter: { id: string; firstName: string; lastName: string; email: string },
    email: string,
    role: InvitableOrgRole,
    expiresAt: Date,
  ): PendingInvitationListItemDto {
    const trimmedName = (inviter.firstName + ' ' + inviter.lastName).trim();
    return {
      id: invitation.id,
      email,
      role,
      invitedByUserId: inviter.id,
      invitedByName: trimmedName.length > 0 ? trimmedName : inviter.email,
      invitedAt: (invitation.createdAt ?? new Date()).toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Decide whether the raw accept-link may ride back in the HTTP response.
   *
   * SECURITY (P0, 2026-07-19): it may not, under any real mail transport. The
   * token IS the credential — `/auth/accept-invite` takes it plus a password
   * and credentials the target row — so returning it to the INVITER hands them
   * an account for an address they do not own. Registration is open and a
   * registrant owns their new org, so "inviter" is anyone at all: the invite
   * API was a pre-emption primitive against any email with no Vewport account.
   * Requiring the token to travel through the mailbox is what makes possession
   * of it mean "this is my address".
   *
   * The dev-console transport is the sole exception, and only because nothing
   * is sent there at all — the link would otherwise be unreachable and local
   * dev / smoke tests could not complete an invite. The response DTOs have
   * documented exactly this condition since Sprint 9.2 and the web client has
   * always handled the null; only the server never implemented the gate.
   */
  private disclosableAcceptUrl(acceptUrl: string): string | null {
    if (this.mail.isDevConsoleTransport()) {
      return acceptUrl;
    }
    return null;
  }

  async updateRole(
    orgId: string,
    actor: MemberActor,
    membershipId: string,
    role: InvitableOrgRole,
  ): Promise<MemberListItemDto> {
    const target = await this.findTargetMembership(orgId, membershipId);
    if (target.userId === actor.id) {
      throw new BadRequestException(
        'You cannot modify your own membership — use a separate self-management endpoint',
      );
    }
    this.assertCanActOn(actor.role, target.role);

    if (target.role === role) {
      this.logger.log(
        'No-op role update for membership ' + target.id + ' (already ' + role + ')',
      );
      return this.toListItem(target, target.user);
    }

    const previousRole = target.role;
    target.role = role;
    const saved = await this.membershipRepo.save(target);
    // I-32: drop the cached pair so the new role binds on the target's next
    // request (a downgrade must not keep working under the cached old role).
    this.authPairCache?.invalidatePair(target.userId, orgId);
    this.logger.log(
      'Membership ' + target.id + ' role changed to ' + role + ' by ' + actor.id + ' in org ' + orgId,
    );

    // Best-effort audit entry — never blocks the role change.
    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: actor.id,
      actorLabel: actor.label,
      action: AuditAction.MEMBER_ROLE_CHANGED,
      targetType: 'member',
      targetId: target.id,
      targetLabel: this.memberLabel(target.user),
      metadata: { fromRole: previousRole, toRole: role },
    });

    return this.toListItem(saved, target.user);
  }

  async remove(
    orgId: string,
    actor: MemberActor,
    membershipId: string,
  ): Promise<void> {
    const target = await this.findTargetMembership(orgId, membershipId);
    if (target.userId === actor.id) {
      throw new BadRequestException(
        'You cannot remove yourself — use a separate self-management endpoint',
      );
    }
    this.assertCanActOn(actor.role, target.role);

    if (target.role === OrgRole.OWNER) {
      const otherOwners = await this.membershipRepo.count({
        where: {
          organizationId: orgId,
          role: OrgRole.OWNER,
          isActive: true,
        },
      });
      if (otherOwners <= 1) {
        throw new ConflictException(
          'Cannot remove the last active owner of the organization',
        );
      }
    }

    const removedRole = target.role;
    target.isActive = false;
    await this.membershipRepo.save(target);
    // I-32: drop the cached pair so the removed member is refused on their
    // next request, not up to 30s later.
    this.authPairCache?.invalidatePair(target.userId, orgId);
    await this.invitationRepo
      .createQueryBuilder()
      .update()
      .set({ status: InvitationStatus.REVOKED, revokedAt: new Date() })
      .where('organizationId = :orgId', { orgId })
      .andWhere('userId = :userId', { userId: target.userId })
      .andWhere('status = :pending', { pending: InvitationStatus.PENDING })
      .execute();
    this.logger.log(
      'Membership ' + target.id + ' removed (soft-delete) by ' + actor.id + ' in org ' + orgId,
    );

    // Best-effort audit entry — never blocks the removal.
    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: actor.id,
      actorLabel: actor.label,
      action: AuditAction.MEMBER_REMOVED,
      targetType: 'member',
      targetId: target.id,
      targetLabel: this.memberLabel(target.user),
      metadata: { fromRole: removedRole },
    });
  }

  async findPendingByTokenHash(tokenHash: string): Promise<Invitation | null> {
    const invitation = await this.invitationRepo.findOne({
      where: { tokenHash, status: InvitationStatus.PENDING },
      relations: { user: true, organization: true },
    });
    return invitation;
  }

  async markAccepted(invitationId: string): Promise<void> {
    await this.invitationRepo.update(
      { id: invitationId },
      { status: InvitationStatus.ACCEPTED, acceptedAt: new Date() },
    );
  }

  /**
   * ACCEPT-time arm of the invitation domain access policy (ADR 176,
   * SECURITY.md I-34). Called by `AuthService.acceptInvite` on the token path
   * for a stub user, AFTER the token/expiry checks and BEFORE any credential
   * work.
   *
   * ADR 182 (consent-at-accept): there is NO invite-time membership any more, so
   * a refusal is a pure 403 — there is no stub seat to deactivate. The Invitation
   * simply stays PENDING (and will expire), and no membership is ever created.
   */
  async enforceInviteAcceptPolicy(invitation: Invitation): Promise<void> {
    const allowed = await this.accessPolicy.isEmailAllowed(
      invitation.organizationId,
      invitation.email,
    );
    if (allowed) return;

    // Same typed 403 body as the invite-time arm.
    const payload: DomainPolicyBlockedError = {
      code: DOMAIN_POLICY_BLOCKED_CODE,
      message:
        "This email address is not permitted by the organization's access policy. " +
        'Contact an owner or admin of the workspace.',
    };
    throw new ForbiddenException(payload);
  }

  async expireOldPending(): Promise<number> {
    const result = await this.invitationRepo
      .createQueryBuilder()
      .update()
      .set({ status: InvitationStatus.EXPIRED })
      .where('status = :pending', { pending: InvitationStatus.PENDING })
      .andWhere('expiresAt < :now', { now: new Date() })
      .execute();
    return result.affected ?? 0;
  }

  private async findTargetMembership(orgId: string, membershipId: string): Promise<Membership> {
    const membership = await this.membershipRepo.findOne({
      where: { id: membershipId, organizationId: orgId },
      relations: { user: true },
    });
    if (!membership) {
      throw new NotFoundException('Membership ' + membershipId + ' not found in this organization');
    }
    return membership;
  }

  private assertCanActOn(actorRole: OrgRole, targetRole: OrgRole): void {
    if (actorRole === OrgRole.OWNER) {
      return;
    }
    if (actorRole === OrgRole.ADMIN) {
      if (targetRole === OrgRole.OWNER || targetRole === OrgRole.ADMIN) {
        throw new ForbiddenException(
          'Admins cannot modify owners or other admins — ask an owner to perform this action',
        );
      }
      return;
    }
    throw new ForbiddenException('Only OWNER or ADMIN can manage memberships');
  }

  /**
   * Denormalised display label for a user, written onto audit-log
   * `targetLabel`. Prefers the full name, falls back to the email.
   */
  private memberLabel(user: User): string {
    return resolveActorLabel({
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
    });
  }

  private toListItem(membership: Membership, user: User): MemberListItemDto {
    return {
      id: membership.id,
      userId: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      avatarUrl: user.avatarUrl,
      role: membership.role,
      isActive: membership.isActive,
      emailVerified: user.emailVerified,
      createdAt: membership.createdAt.toISOString(),
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    };
  }

  /**
   * List invitations issued for the active organization filtered by status.
   *
   * - `pending` (default): rows where status === PENDING and expiresAt > now()
   * - `expired`: rows where status === PENDING and expiresAt <= now()
   * - `all`: every row whose status is NOT yet ACCEPTED (i.e. pending,
   *    expired, or revoked) — useful when the UI wants full history.
   *
   * `accepted` rows are intentionally excluded across the board: once
   * an invite is accepted, the resulting active membership is the
   * canonical row to render and an "old" invite would be noise.
   */
  async listInvitations(
    orgId: string,
    statusFilter: 'pending' | 'expired' | 'all',
  ): Promise<PendingInvitationListItemDto[]> {
    const now = new Date();
    const qb = this.invitationRepo
      .createQueryBuilder('inv')
      .innerJoinAndSelect('inv.invitedBy', 'inviter')
      .where('inv.organizationId = :orgId', { orgId })
      .orderBy('inv.createdAt', 'DESC');

    if (statusFilter === 'pending') {
      qb.andWhere('inv.status = :pending', { pending: InvitationStatus.PENDING });
      qb.andWhere('inv.expiresAt > :now', { now });
    } else if (statusFilter === 'expired') {
      qb.andWhere('inv.status = :pending', { pending: InvitationStatus.PENDING });
      qb.andWhere('inv.expiresAt <= :now', { now });
    } else {
      // 'all' — everything except already-accepted (those are real members).
      qb.andWhere('inv.status != :accepted', { accepted: InvitationStatus.ACCEPTED });
    }

    const rows = await qb.getMany();
    return rows.map((inv) => {
      const inviter = inv.invitedBy;
      const trimmedName = (inviter.firstName + ' ' + inviter.lastName).trim();
      const displayName = trimmedName.length > 0 ? trimmedName : inviter.email;
      return {
        id: inv.id,
        email: inv.email,
        role: inv.role,
        invitedByUserId: inv.invitedByUserId,
        invitedByName: displayName,
        invitedAt: inv.createdAt.toISOString(),
        expiresAt: inv.expiresAt.toISOString(),
      };
    });
  }

  /**
   * Resend a pending invitation.
   *
   * Rotates the token (the previous accept-link is invalidated), bumps
   * the expiry by INVITATION_TTL_MS, and re-emails the invitee through
   * the existing {@link MailService.sendOrgInvitation} adapter.
   *
   * Rejects if the invitation belongs to a different org (404), or has
   * already been accepted (409).
   *
   * The returned `acceptUrl` is null under any real mail transport — resend is
   * the same token-disclosure primitive as the initial invite and is gated the
   * same way. See {@link disclosableAcceptUrl}.
   *
   * RBAC is enforced at the controller layer — this method assumes the
   * caller has already passed the OWNER/ADMIN guard.
   */
  async resendInvitation(
    orgId: string,
    invitationId: string,
    organization: Organization,
    inviter: { id: string; firstName: string; lastName: string },
  ): Promise<{ invitationId: string; acceptUrl: string | null; expiresAt: string }> {
    const invitation = await this.invitationRepo.findOne({
      where: { id: invitationId, organizationId: orgId },
    });
    if (!invitation) {
      throw new NotFoundException('Invitation ' + invitationId + ' not found in this organization');
    }
    if (invitation.status === InvitationStatus.ACCEPTED) {
      throw new ConflictException(
        'Invitation ' + invitationId + ' has already been accepted and cannot be resent',
      );
    }

    // ADR 176 / I-34: a resend re-opens the invite, so it is a fresh grant —
    // the CURRENT policy must allow the email (typed 403 otherwise). This is
    // what makes a policy-revoked invite recoverable: loosen the policy,
    // then resend.
    await this.accessPolicy.assertEmailAllowed(orgId, invitation.email);

    // ADR 182 (consent-at-accept): a resend NO LONGER touches any membership —
    // there is no invite-time seat to restore. It only rotates the token and
    // re-emails; the active membership is minted at accept time.

    // Rotate token + bump expiry. Resending also re-opens revoked /
    // expired invites (status flipped back to pending) so the recipient
    // can act on the freshly-emailed link.
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    invitation.tokenHash = tokenHash;
    invitation.expiresAt = expiresAt;
    invitation.status = InvitationStatus.PENDING;
    invitation.revokedAt = null;
    await this.invitationRepo.save(invitation);

    const acceptUrl = this.buildAcceptUrl(rawToken, invitation.email);
    const inviterName = (inviter.firstName + ' ' + inviter.lastName).trim() || 'A team member';
    await this.mail.sendOrgInvitation(invitation.email, {
      orgName: organization.name,
      inviterName,
      acceptUrl,
      expiresInDays: Math.round(INVITATION_TTL_MS / (24 * 60 * 60 * 1000)),
    });

    this.logger.log(
      'Invitation ' + invitation.id + ' resent for ' + invitation.email +
        ' in org ' + orgId + ' by ' + inviter.id,
    );

    return {
      invitationId: invitation.id,
      acceptUrl: this.disclosableAcceptUrl(acceptUrl),
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Cancel (revoke) a pending invitation.
   *
   * This is distinct from {@link remove}: removing a *membership* also
   * revokes any open invitation for that user as a cascade side-effect,
   * but cancelling an invitation operates on the invitation row directly
   * (so a never-accepted invite can be torn down without first creating
   * and then removing a stub membership).
   *
   * Soft-delete is used (status flipped to REVOKED + revokedAt stamped)
   * so the audit trail is preserved per Sprint 9.2 audit §6.7.
   *
   * ADR 182 (consent-at-accept): there is no invite-time membership, so
   * cancelling touches only the invitation row.
   *
   * RBAC is enforced at the controller layer.
   */
  async cancelInvitation(
    orgId: string,
    invitationId: string,
    actorId: string,
  ): Promise<void> {
    const invitation = await this.invitationRepo.findOne({
      where: { id: invitationId, organizationId: orgId },
    });
    if (!invitation) {
      throw new NotFoundException('Invitation ' + invitationId + ' not found in this organization');
    }
    if (invitation.status === InvitationStatus.ACCEPTED) {
      throw new ConflictException(
        'Invitation ' + invitationId + ' has already been accepted and cannot be cancelled',
      );
    }
    if (invitation.status === InvitationStatus.REVOKED) {
      // Idempotent — already cancelled. Treat as success so a double-click
      // from the UI does not surface an error to the user.
      this.logger.log(
        'Invitation ' + invitationId + ' already revoked — cancel is a no-op',
      );
      return;
    }

    invitation.status = InvitationStatus.REVOKED;
    invitation.revokedAt = new Date();
    await this.invitationRepo.save(invitation);

    // ADR 182 (consent-at-accept): cancelling an invite NO LONGER touches any
    // membership — there is no invite-time stub seat to neutralize. Revoking the
    // invitation is the whole operation.

    this.logger.log(
      'Invitation ' + invitationId + ' cancelled by ' + actorId + ' in org ' + orgId,
    );
  }

  /**
   * Atomically transfer ownership of the organization.
   *
   * - Promotes the target membership to OWNER
   * - Demotes the current OWNER to ADMIN
   * - All in a single transaction so the org is never left without an
   *   owner (and never left with two owners) on failure
   *
   * Pre-conditions enforced here:
   * - Actor must be the current OWNER (controller-level guard checks
   *   the role; this method also re-asserts as defence-in-depth).
   * - Target membership must exist in this org.
   * - Target membership must be active (no transferring to revoked
   *   memberships).
   * - Target user is NOT the actor (cannot transfer to self).
   * - Target email must equal `confirmEmail` (case insensitive) — UX
   *   guard against fat-fingered transfers.
   *
   * Returns BOTH affected rows so the UI can re-render without an
   * extra round-trip.
   */
  async transferOwnership(
    orgId: string,
    actor: MemberActor,
    targetMembershipId: string,
    confirmEmail: string,
  ): Promise<{ newOwner: MemberListItemDto; previousOwner: MemberListItemDto }> {
    if (actor.role !== OrgRole.OWNER) {
      throw new ForbiddenException('Only the current OWNER can transfer ownership');
    }

    const result = await this.dataSource.transaction(async (tx) => {
      const membershipRepo = tx.getRepository(Membership);

      const target = await membershipRepo.findOne({
        where: { id: targetMembershipId, organizationId: orgId },
        relations: { user: true },
      });
      if (!target) {
        throw new NotFoundException(
          'Membership ' + targetMembershipId + ' not found in this organization',
        );
      }
      if (target.userId === actor.id) {
        throw new BadRequestException(
          'You are already the owner of this organization — there is nothing to transfer',
        );
      }
      if (!target.isActive) {
        throw new BadRequestException(
          'Cannot transfer ownership to an inactive membership — invite or reactivate the user first',
        );
      }
      if (target.user.email.toLowerCase() !== confirmEmail.toLowerCase()) {
        throw new BadRequestException(
          'confirmEmail does not match the target membership email — transfer aborted',
        );
      }

      const currentOwner = await membershipRepo.findOne({
        where: { userId: actor.id, organizationId: orgId },
        relations: { user: true },
      });
      if (!currentOwner || currentOwner.role !== OrgRole.OWNER) {
        // The actor is somehow no longer the owner of this org (e.g.
        // a concurrent transfer). Bail rather than create a second
        // owner row.
        throw new ConflictException(
          'Your OWNER membership in this organization could not be located — refresh and try again',
        );
      }

      currentOwner.role = OrgRole.ADMIN;
      target.role = OrgRole.OWNER;
      const [savedPrevOwner, savedNewOwner] = await Promise.all([
        membershipRepo.save(currentOwner),
        membershipRepo.save(target),
      ]);

      return {
        previousOwner: savedPrevOwner,
        newOwner: savedNewOwner,
        previousOwnerUser: currentOwner.user,
        newOwnerUser: target.user,
      };
    });

    // I-32: both roles changed — drop both pairs AFTER the transaction
    // committed (a DEL inside the tx could be refilled with pre-commit rows
    // by a concurrent request, pinning the old roles for a full TTL).
    this.authPairCache?.invalidatePair(actor.id, orgId);
    this.authPairCache?.invalidatePair(result.newOwner.userId, orgId);

    this.logger.log(
      'Ownership of org ' + orgId + ' transferred from ' + actor.id +
        ' to membership ' + targetMembershipId,
    );

    // Best-effort audit entry — never blocks the transfer.
    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: actor.id,
      actorLabel: actor.label,
      action: AuditAction.OWNERSHIP_TRANSFERRED,
      targetType: 'member',
      targetId: result.newOwner.id,
      targetLabel: this.memberLabel(result.newOwnerUser),
      metadata: null,
    });

    return {
      newOwner: this.toListItem(result.newOwner, result.newOwnerUser),
      previousOwner: this.toListItem(result.previousOwner, result.previousOwnerUser),
    };
  }

  /**
   * Self-leave: the current user voluntarily exits the active org.
   *
   * Rejects if:
   * - The caller is the OWNER (must transfer ownership first — server
   *   refuses to leave an org without an owner)
   * - This is the user's only org (returns 409 with code
   *   `LAST_ORG_MEMBERSHIP` so the UI can route the user to org
   *   creation rather than an empty-state brick)
   *
   * Soft-delete (isActive=false), mirroring {@link remove}.
   */
  async leaveOrg(orgId: string, userId: string): Promise<void> {
    const membership = await this.membershipRepo.findOne({
      where: { userId, organizationId: orgId, isActive: true },
    });
    if (!membership) {
      throw new NotFoundException(
        'You are not an active member of this organization',
      );
    }

    if (membership.role === OrgRole.OWNER) {
      throw new ConflictException({
        statusCode: 409,
        code: 'OWNER_CANNOT_LEAVE',
        message:
          'Owners cannot leave their own organization — transfer ownership to another member first.',
      });
    }

    const otherActiveMemberships = await this.membershipRepo.count({
      where: { userId, isActive: true },
    });
    if (otherActiveMemberships <= 1) {
      throw new ConflictException({
        statusCode: 409,
        code: 'LAST_ORG_MEMBERSHIP',
        message:
          'You cannot leave your only organization — create or join another organization first.',
      });
    }

    membership.isActive = false;
    await this.membershipRepo.save(membership);
    // I-32: drop the cached pair — the leaver's own tokens must stop
    // resolving this org on their next request.
    this.authPairCache?.invalidatePair(userId, orgId);
    // Revoke any open invitations the user holds for this org so the
    // soft-deleted row cannot be silently reactivated by an old token.
    await this.invitationRepo
      .createQueryBuilder()
      .update()
      .set({ status: InvitationStatus.REVOKED, revokedAt: new Date() })
      .where('organizationId = :orgId', { orgId })
      .andWhere('userId = :userId', { userId })
      .andWhere('status = :pending', { pending: InvitationStatus.PENDING })
      .execute();

    this.logger.log(
      'User ' + userId + ' voluntarily left org ' + orgId + ' (membership ' + membership.id + ')',
    );
  }

  private buildUrl(path: string): string {
    const base = this.appUrl.replace(/\/$/, '');
    const suffix = path.startsWith('/') ? path : '/' + path;
    return base + suffix;
  }

  private buildAcceptUrl(token: string, email: string): string {
    return (
      this.buildUrl('/accept-invite') +
      '?token=' +
      encodeURIComponent(token) +
      '&email=' +
      encodeURIComponent(email)
    );
  }
}
