import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not, QueryFailedError, Repository } from 'typeorm';
import {
  AuditAction,
  DOMAIN_POLICY_BLOCKED_CODE,
  type DiscoverableOrganization,
  type DomainPolicyBlockedError,
  InvitationStatus,
  type JoinRequestListItem,
  JoinRequestStatus,
  OrgRole,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { AuthPairCacheService } from '../../common/auth-pair/auth-pair-cache.service';
import { MailService } from '../../mail/mail.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { Invitation } from './entities/invitation.entity';
import { Membership } from './entities/membership.entity';
import { Organization } from './entities/organization.entity';
import { OrganizationDomain } from './entities/organization-domain.entity';
import { OrganizationJoinRequest } from './entities/organization-join-request.entity';
import { OrganizationAccessPolicyService } from './organization-access-policy.service';
import { OrganizationDomainsService } from './organization-domains.service';

/** The caller identity a join-request self-service action needs. */
export interface JoinRequestActor {
  id: string;
  email: string;
  emailVerified: boolean;
}

/** Roles an approval may grant — never OWNER (handoff is a separate flow). */
const APPROVABLE_ROLES: readonly OrgRole[] = [
  OrgRole.ADMIN,
  OrgRole.EDITOR,
  OrgRole.VIEWER,
];

/**
 * ADR 182 (GitHub-model membership) — domain request-to-join. A user whose
 * VERIFIED email domain matches an org's VERIFIED domain can DISCOVER the org
 * and request to join; an OWNER/ADMIN approves (→ active membership) or denies.
 * No membership exists until approval.
 *
 * Tenant isolation (Rule 6): every admin query is scoped by `organizationId`;
 * approve/deny load by `(reqId AND organizationId)`.
 */
@Injectable()
export class JoinRequestsService {
  private readonly logger = new Logger(JoinRequestsService.name);
  private readonly appUrl: string;

  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly dataSource: DataSource,
    @InjectRepository(OrganizationJoinRequest)
    private readonly requestRepo: Repository<OrganizationJoinRequest>,
    @InjectRepository(OrganizationDomain)
    private readonly domainRepo: Repository<OrganizationDomain>,
    @InjectRepository(Membership)
    private readonly membershipRepo: Repository<Membership>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(Invitation)
    private readonly invitationRepo: Repository<Invitation>,
    private readonly domains: OrganizationDomainsService,
    private readonly accessPolicy: OrganizationAccessPolicyService,
    private readonly mail: MailService,
    private readonly auditLog: AuditLogService,
    @Optional()
    private readonly authPairCache?: AuthPairCacheService,
  ) {
    this.appUrl = config.get('APP_URL', { infer: true });
  }

  /**
   * Orgs the caller could request to join. Requires a VERIFIED email — an
   * unverified caller gets an empty list (the domain match is meaningless
   * without proof of the mailbox). Filters out orgs the caller already belongs
   * to, or already has a pending invite / request for, and orgs whose access
   * policy would refuse them.
   */
  async listDiscoverable(actor: JoinRequestActor): Promise<DiscoverableOrganization[]> {
    if (!actor.emailVerified) return [];
    const email = actor.email.trim().toLowerCase();
    const at = email.lastIndexOf('@');
    const domain = at === -1 ? '' : email.slice(at + 1);
    if (!domain) return [];

    // Global-unique verified domains → at most one org per domain, but query as
    // a set for forward-safety.
    const domainRows = await this.domainRepo.find({
      where: { domain, verifiedAt: Not(IsNull()) },
    });
    if (domainRows.length === 0) return [];

    const out: DiscoverableOrganization[] = [];
    for (const dr of domainRows) {
      const orgId = dr.organizationId;

      const activeMembership = await this.membershipRepo.findOne({
        where: { userId: actor.id, organizationId: orgId, isActive: true },
      });
      if (activeMembership) continue;

      const pendingInvite = await this.invitationRepo
        .createQueryBuilder('inv')
        .where('inv.organizationId = :orgId', { orgId })
        .andWhere('LOWER(inv.email) = :email', { email })
        .andWhere('inv.status = :pending', { pending: InvitationStatus.PENDING })
        .getExists();
      if (pendingInvite) continue;

      const pendingRequest = await this.requestRepo.findOne({
        where: {
          organizationId: orgId,
          userId: actor.id,
          status: JoinRequestStatus.PENDING,
        },
      });
      if (pendingRequest) continue;

      const allowed = await this.accessPolicy.isEmailAllowed(orgId, email);
      if (!allowed) continue;

      const org = await this.orgRepo.findOne({ where: { id: orgId } });
      if (!org) continue;

      const memberCount = await this.membershipRepo.count({
        where: { organizationId: orgId, isActive: true },
      });
      out.push({
        id: org.id,
        name: org.name,
        logoUrl: org.branding?.logoUrl ?? null,
        memberCount,
      });
    }
    return out;
  }

  /**
   * Record a pending join request for the caller. Requires a verified email,
   * a verified-domain match with the target org, and that the org's access
   * policy admits the caller. 409 if already a member or already pending.
   */
  async createRequest(actor: JoinRequestActor, orgId: string): Promise<void> {
    if (!actor.emailVerified) {
      throw new ForbiddenException({
        code: 'EMAIL_UNVERIFIED',
        message: 'Verify your email address before requesting to join an organization.',
      });
    }
    const email = actor.email.trim().toLowerCase();

    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    // Discoverability gate: the org must have PROVEN it owns the caller's email
    // domain. This is what keeps request-to-join from being an org enumeration /
    // spam vector against arbitrary orgs.
    const domainVerified = await this.domains.isDomainVerifiedForOrg(orgId, email);
    if (!domainVerified) {
      throw new ForbiddenException(
        'This organization is not open to requests from your email domain.',
      );
    }

    const allowed = await this.accessPolicy.isEmailAllowed(orgId, email);
    if (!allowed) {
      const payload: DomainPolicyBlockedError = {
        code: DOMAIN_POLICY_BLOCKED_CODE,
        message:
          "This email address is not permitted by the organization's access policy.",
      };
      throw new ForbiddenException(payload);
    }

    const activeMembership = await this.membershipRepo.findOne({
      where: { userId: actor.id, organizationId: orgId, isActive: true },
    });
    if (activeMembership) {
      throw new ConflictException('You are already a member of this organization');
    }

    try {
      await this.requestRepo.save(
        this.requestRepo.create({
          organizationId: orgId,
          userId: actor.id,
          email,
          status: JoinRequestStatus.PENDING,
        }),
      );
    } catch (error: unknown) {
      if (
        error instanceof QueryFailedError &&
        error.message
          .toLowerCase()
          .includes('uq_organization_join_requests_org_user_pending')
      ) {
        throw new ConflictException(
          'You already have a pending request to join this organization',
        );
      }
      throw error;
    }

    this.logger.log(
      'Join request created for user ' + actor.id + ' to org ' + orgId,
    );

    // Best-effort notify admins — never blocks the request.
    void this.notifyAdmins(org, email);
  }

  /** Pending join requests for an org (OWNER/ADMIN view). Org-scoped. */
  async listPending(orgId: string): Promise<JoinRequestListItem[]> {
    const rows = await this.requestRepo.find({
      where: { organizationId: orgId, status: JoinRequestStatus.PENDING },
      relations: { user: true },
      order: { createdAt: 'ASC' },
    });
    return rows.map((r) => this.toListItem(r));
  }

  /**
   * Approve a pending request → create an active membership with the chosen
   * role (default VIEWER — least privilege; there is no "MEMBER" org role).
   */
  async approve(
    orgId: string,
    reqId: string,
    actorUserId: string,
    actorLabel: string,
    role: OrgRole,
  ): Promise<void> {
    if (!APPROVABLE_ROLES.includes(role)) {
      throw new BadRequestException(
        'role must be one of: admin, editor, viewer',
      );
    }
    const request = await this.loadPending(orgId, reqId);

    await this.createOrReactivateMembership(request.userId, orgId, role);
    request.status = JoinRequestStatus.APPROVED;
    request.decidedAt = new Date();
    request.decidedByUserId = actorUserId;
    await this.requestRepo.save(request);
    // I-32: the new membership must resolve on the requester's next request.
    this.authPairCache?.invalidatePair(request.userId, orgId);

    await this.auditLog.record({
      organizationId: orgId,
      actorUserId,
      actorLabel,
      action: AuditAction.JOIN_REQUEST_APPROVED,
      targetType: 'join_request',
      targetId: request.id,
      targetLabel: request.email,
      metadata: { invitedEmail: request.email, invitedRole: role },
    });
    this.logger.log(
      'Join request ' + request.id + ' approved by ' + actorUserId +
        ' in org ' + orgId + ' as ' + role,
    );

    // Best-effort notify the requester.
    void this.notifyRequesterApproved(orgId, request.email);
  }

  /** Deny a pending request. No membership is created. */
  async deny(
    orgId: string,
    reqId: string,
    actorUserId: string,
    actorLabel: string,
  ): Promise<void> {
    const request = await this.loadPending(orgId, reqId);
    request.status = JoinRequestStatus.DENIED;
    request.decidedAt = new Date();
    request.decidedByUserId = actorUserId;
    await this.requestRepo.save(request);

    await this.auditLog.record({
      organizationId: orgId,
      actorUserId,
      actorLabel,
      action: AuditAction.JOIN_REQUEST_DENIED,
      targetType: 'join_request',
      targetId: request.id,
      targetLabel: request.email,
      metadata: { invitedEmail: request.email },
    });
    this.logger.log(
      'Join request ' + request.id + ' denied by ' + actorUserId + ' in org ' + orgId,
    );
  }

  /** Load a pending request scoped to the org, or 404. */
  private async loadPending(
    orgId: string,
    reqId: string,
  ): Promise<OrganizationJoinRequest> {
    const request = await this.requestRepo.findOne({
      where: { id: reqId, organizationId: orgId, status: JoinRequestStatus.PENDING },
    });
    if (!request) {
      throw new NotFoundException('Pending join request not found in this organization');
    }
    return request;
  }

  private toListItem(r: OrganizationJoinRequest): JoinRequestListItem {
    const trimmedName = (r.user.firstName + ' ' + r.user.lastName).trim();
    return {
      id: r.id,
      organizationId: r.organizationId,
      userId: r.userId,
      email: r.email,
      requesterName: trimmedName.length > 0 ? trimmedName : r.user.email,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
    };
  }

  private async createOrReactivateMembership(
    userId: string,
    organizationId: string,
    role: OrgRole,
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
        }
        // An already-active member being approved is a no-op, not an error —
        // the request is being cleared to APPROVED regardless.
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
          return;
        }
        throw error;
      }
    });
  }

  private async notifyAdmins(org: Organization, requesterEmail: string): Promise<void> {
    try {
      const admins = await this.membershipRepo.find({
        where: {
          organizationId: org.id,
          role: In([OrgRole.OWNER, OrgRole.ADMIN]),
          isActive: true,
        },
        relations: { user: true },
      });
      const reviewUrl = this.buildUrl('/settings/team');
      await Promise.all(
        admins.map((m) =>
          this.mail.sendJoinRequestNotification(m.user.email, {
            orgName: org.name,
            requesterEmail,
            reviewUrl,
          }),
        ),
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Best-effort join-request admin notification failed for org ' +
          org.id + ': ' + err.message,
      );
    }
  }

  private async notifyRequesterApproved(orgId: string, requesterEmail: string): Promise<void> {
    try {
      const org = await this.orgRepo.findOne({ where: { id: orgId } });
      if (!org) return;
      await this.mail.sendJoinRequestApproved(requesterEmail, {
        orgName: org.name,
        loginUrl: this.buildUrl('/login'),
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Best-effort join-request approval notification failed: ' + err.message,
      );
    }
  }

  private buildUrl(path: string): string {
    const base = this.appUrl.replace(/\/$/, '');
    return base + (path.startsWith('/') ? path : '/' + path);
  }
}
