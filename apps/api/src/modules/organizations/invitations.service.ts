import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import {
  type AuthOrganization,
  AuditAction,
  DOMAIN_POLICY_BLOCKED_CODE,
  type DomainPolicyBlockedError,
  InvitationStatus,
  type MyInvitationListItem,
} from '@vewport/shared-types';
import { resolveActorLabel } from '../../common/audit/actor-label';
import { AuthPairCacheService } from '../../common/auth-pair/auth-pair-cache.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { User } from '../users/entities/user.entity';
import { Invitation } from './entities/invitation.entity';
import { Membership } from './entities/membership.entity';
import { OrganizationAccessPolicyService } from './organization-access-policy.service';
import { OrganizationsService } from './organizations.service';

/** Result of an authenticated invitation accept. */
export interface AcceptInvitationResult {
  /** The org the caller just joined — the web switches into it. */
  joinedOrganizationId: string;
  /** The caller's refreshed active-org list (post-join). */
  organizations: AuthOrganization[];
}

/**
 * ADR 182 (GitHub-model membership) — the AUTHENTICATED cross-org invitation
 * inbox. An established account (one that already has a Vewport login) never
 * accepts via the token+password path (`auth.service.acceptInvite` 409s
 * ACCOUNT_EXISTS for it); it accepts here instead, where identity is proven by
 * the session, not by possessing an emailed token.
 *
 * Every mutation re-checks that `invitation.email === caller.email` (the ONLY
 * thing that binds an invitation to a person here) and that the invitation is
 * still PENDING and unexpired, then re-runs the org's domain access policy
 * before minting the membership.
 */
@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Invitation)
    private readonly invitationRepo: Repository<Invitation>,
    @InjectRepository(Membership)
    private readonly membershipRepo: Repository<Membership>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly accessPolicy: OrganizationAccessPolicyService,
    private readonly organizations: OrganizationsService,
    private readonly auditLog: AuditLogService,
    @Optional()
    private readonly authPairCache?: AuthPairCacheService,
  ) {}

  /**
   * Every PENDING, unexpired invitation addressed to the caller's email, across
   * ALL orgs. Case-insensitive email match — the stored `invitation.email` is
   * already lowercased at issue time, so we compare against the lowercased
   * caller email.
   */
  async listMine(email: string): Promise<MyInvitationListItem[]> {
    const normalized = email.trim().toLowerCase();
    const rows = await this.invitationRepo
      .createQueryBuilder('inv')
      .innerJoinAndSelect('inv.organization', 'org')
      .innerJoinAndSelect('inv.invitedBy', 'inviter')
      .where('LOWER(inv.email) = :email', { email: normalized })
      .andWhere('inv.status = :pending', { pending: InvitationStatus.PENDING })
      .andWhere('inv.expiresAt > :now', { now: new Date() })
      .orderBy('inv.createdAt', 'DESC')
      .getMany();

    return rows.map((inv) => {
      const inviter = inv.invitedBy;
      const trimmedName = (inviter.firstName + ' ' + inviter.lastName).trim();
      return {
        id: inv.id,
        organizationId: inv.organizationId,
        organizationName: inv.organization.name,
        role: inv.role,
        invitedByName: trimmedName.length > 0 ? trimmedName : inviter.email,
        invitedAt: inv.createdAt.toISOString(),
        expiresAt: inv.expiresAt.toISOString(),
      };
    });
  }

  /**
   * Accept a pending invitation as the authenticated caller. Mints (or
   * reactivates) an ACTIVE membership in the invitation's org — this is the
   * caller's act of consent to join.
   */
  async accept(
    caller: { id: string; email: string },
    invitationId: string,
  ): Promise<AcceptInvitationResult> {
    const invitation = await this.loadOwnedPending(caller, invitationId);

    // Domain access policy (ADR 176, SECURITY.md I-34): re-checked at accept
    // time — the policy may have tightened since the invite was issued. Pure
    // 403, no seat to clean up.
    const allowed = await this.accessPolicy.isEmailAllowed(
      invitation.organizationId,
      invitation.email,
    );
    if (!allowed) {
      const payload: DomainPolicyBlockedError = {
        code: DOMAIN_POLICY_BLOCKED_CODE,
        message:
          "This email address is not permitted by the organization's access policy. " +
          'Contact an owner or admin of the workspace.',
      };
      throw new ForbiddenException(payload);
    }

    await this.createOrReactivateMembership(
      caller.id,
      invitation.organizationId,
      invitation.role,
    );
    await this.invitationRepo.update(
      { id: invitation.id },
      { status: InvitationStatus.ACCEPTED, acceptedAt: new Date() },
    );
    // I-32: the new membership must resolve on the caller's next request.
    this.authPairCache?.invalidatePair(caller.id, invitation.organizationId);

    await this.recordAudit(
      invitation.organizationId,
      caller.id,
      AuditAction.MEMBER_INVITED,
      invitation.id,
      invitation.email,
      { invitedEmail: invitation.email, invitedRole: invitation.role },
    );

    this.logger.log(
      'Invitation ' + invitation.id + ' accepted (authenticated inbox) by user ' +
        caller.id + ' for org ' + invitation.organizationId,
    );

    const organizations = await this.buildOrgList(caller.id);
    return { joinedOrganizationId: invitation.organizationId, organizations };
  }

  /**
   * Decline a pending invitation. Idempotent: a second decline of an
   * already-declined invite succeeds quietly.
   */
  async decline(
    caller: { id: string; email: string },
    invitationId: string,
  ): Promise<void> {
    const invitation = await this.invitationRepo.findOne({
      where: { id: invitationId },
    });
    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }
    if (invitation.email.trim().toLowerCase() !== caller.email.trim().toLowerCase()) {
      // Not-yours reads the same as not-found would to a stranger — but the
      // caller genuinely sees this row's id only from their own inbox, so a 403
      // here is honest and not an enumeration oracle.
      throw new ForbiddenException('This invitation is not addressed to you');
    }
    if (invitation.status === InvitationStatus.DECLINED) {
      return; // idempotent
    }
    if (invitation.status !== InvitationStatus.PENDING) {
      throw new ConflictException(
        'This invitation can no longer be declined (status ' + invitation.status + ')',
      );
    }

    invitation.status = InvitationStatus.DECLINED;
    invitation.revokedAt = new Date();
    await this.invitationRepo.save(invitation);

    await this.recordAudit(
      invitation.organizationId,
      caller.id,
      AuditAction.INVITE_DECLINED,
      invitation.id,
      invitation.email,
      { invitedEmail: invitation.email },
    );
    this.logger.log(
      'Invitation ' + invitation.id + ' declined by user ' + caller.id,
    );
  }

  /** Load a pending, unexpired invitation the caller owns, or throw. */
  private async loadOwnedPending(
    caller: { id: string; email: string },
    invitationId: string,
  ): Promise<Invitation> {
    const invitation = await this.invitationRepo.findOne({
      where: { id: invitationId },
    });
    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }
    if (invitation.email.trim().toLowerCase() !== caller.email.trim().toLowerCase()) {
      throw new ForbiddenException('This invitation is not addressed to you');
    }
    if (invitation.status !== InvitationStatus.PENDING) {
      throw new ConflictException(
        'This invitation is no longer pending (status ' + invitation.status + ')',
      );
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      throw new GoneException('This invitation has expired');
    }
    return invitation;
  }

  /**
   * Create the caller's ACTIVE membership in the org, or reactivate an inactive
   * one — race-guarded on `uq_memberships_user_org` exactly like
   * `auth.service.acceptInvite`.
   */
  private async createOrReactivateMembership(
    userId: string,
    organizationId: string,
    role: Membership['role'],
  ): Promise<void> {
    await this.dataSource.transaction(async (tx) => {
      const membershipRepo = tx.getRepository(Membership);
      const existing = await membershipRepo.findOne({
        where: { userId, organizationId },
      });
      if (existing) {
        if (!existing.isActive) {
          existing.isActive = true;
          existing.role = role;
          await membershipRepo.save(existing);
        } else {
          throw new ConflictException(
            'You are already an active member of this organization',
          );
        }
        return;
      }
      try {
        await membershipRepo.save(
          membershipRepo.create({ userId, organizationId, role, isActive: true }),
        );
      } catch (error: unknown) {
        if (
          error instanceof QueryFailedError &&
          error.message.toLowerCase().includes('uq_memberships_user_org')
        ) {
          const raced = await membershipRepo.findOne({
            where: { userId, organizationId },
          });
          if (raced && !raced.isActive) {
            raced.isActive = true;
            raced.role = role;
            await membershipRepo.save(raced);
            return;
          }
          throw new ConflictException(
            'You are already an active member of this organization',
          );
        }
        throw error;
      }
    });
  }

  private async buildOrgList(userId: string): Promise<AuthOrganization[]> {
    const memberships = await this.organizations.listForUser(userId);
    return memberships.map((m) => ({
      id: m.organization.id,
      name: m.organization.name,
      slug: m.organization.slug,
      plan: m.organization.plan,
      role: m.role,
    }));
  }

  private async recordAudit(
    organizationId: string,
    actorUserId: string,
    action: AuditAction,
    invitationId: string,
    targetLabel: string,
    metadata: Record<string, string>,
  ): Promise<void> {
    let actorLabel = actorUserId;
    try {
      const user = await this.userRepo.findOne({ where: { id: actorUserId } });
      if (user) {
        actorLabel = resolveActorLabel({
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
        });
      }
    } catch {
      // best-effort label only
    }
    await this.auditLog.record({
      organizationId,
      actorUserId,
      actorLabel,
      action,
      targetType: 'member',
      targetId: invitationId,
      targetLabel,
      metadata,
    });
  }
}
