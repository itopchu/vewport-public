import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  OrgRole,
  type PaginatedResult,
  SystemRole,
} from '@vewport/shared-types';
import { MembersQueryDto } from './dto/members-query.dto';
import { Org } from '../../common/decorators/org.decorator';
import { CurrentMembership } from '../../common/decorators/current-membership.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { InviteMemberDto } from './dto/invite-member.dto';
import { InviteMemberResponseDto } from './dto/invite-member-response.dto';
import { InvitationsQueryDto } from './dto/invitations-query.dto';
import { MemberListItemDto } from './dto/member-list-item.dto';
import { PendingInvitationListItemDto } from './dto/pending-invitation-list-item.dto';
import { ResendInvitationResponseDto } from './dto/resend-invitation-response.dto';
import { TransferOwnershipDto } from './dto/transfer-ownership.dto';
import { TransferOwnershipResponseDto } from './dto/transfer-ownership-response.dto';
import { UpdateMemberRoleDto } from './dto/update-member-role.dto';
import type { Membership } from './entities/membership.entity';
import type { MemberActor } from './members.service';
import { MembersService } from './members.service';
import { OrganizationsService } from './organizations.service';
import { UsersService } from '../users/users.service';
import { resolveActorLabel } from '../../common/audit/actor-label';

@Controller('organizations/me/members')
@ApiTags('Members')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly organizations: OrganizationsService,
    private readonly users: UsersService,
  ) {}

  /**
   * Resolves the acting member into a {@link MemberActor} carrying a
   * denormalised display label for the audit log. The user lookup is a
   * single indexed read; on the (unexpected) miss the label falls back
   * to the membership id so an audit entry is still recorded.
   */
  private async resolveMemberActor(
    membership: Membership,
  ): Promise<MemberActor> {
    try {
      const user = await this.users.findById(membership.userId);
      return {
        id: membership.userId,
        role: membership.role,
        label: resolveActorLabel({
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
        }),
      };
    } catch {
      return {
        id: membership.userId,
        role: membership.role,
        label: membership.userId,
      };
    }
  }

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List members of the active organization' })
  @ApiResponse({ status: 200, description: 'Members returned', type: [MemberListItemDto] })
  async list(
    @Org() orgId: string,
    @Query() query: MembersQueryDto,
  ): Promise<ApiSuccessResponse<MemberListItemDto[]> & { meta: PaginatedResult<MemberListItemDto>['meta'] }> {
    const result = await this.members.list(orgId, query, {
      includeInactive: query.includeInactive,
    });
    return { success: true, data: result.data, meta: result.meta };
  }

  // Team membership is UNLIMITED on every plan (ADR-174) — no LimitsGuard /
  // @CheckLimit on the invite endpoint any more.
  @Post('invite')
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Invite a new member by email' })
  @ApiResponse({ status: 201, description: 'Invitation issued or existing user added', type: InviteMemberResponseDto })
  @ApiResponse({ status: 409, description: 'User already active in this organization' })
  @ApiResponse({
    status: 403,
    description:
      'Caller lacks the required role, or the invitee is refused by the ' +
      "organization's domain access policy (code DOMAIN_POLICY_BLOCKED)",
  })
  async invite(
    @Org() orgId: string,
    @CurrentUser() current: AuthenticatedUser,
    @Body() dto: InviteMemberDto,
  ): Promise<ApiSuccessResponse<InviteMemberResponseDto>> {
    const [organization, inviter] = await Promise.all([
      this.organizations.findById(orgId),
      this.users.findById(current.id),
    ]);
    const result = await this.members.invite(
      orgId,
      {
        id: inviter.id,
        firstName: inviter.firstName,
        lastName: inviter.lastName,
        email: inviter.email,
      },
      { email: dto.email, role: dto.role },
      organization,
      // Domain access policy (ADR 176): OWNER/ADMIN are subject to it; only a
      // platform SUPER_ADMIN bypasses — same pattern as the pairing lock (I-33).
      { isSuperAdmin: current.systemRole === SystemRole.SUPER_ADMIN },
    );
    return {
      success: true,
      data: {
        invitation: result.invitation,
        acceptUrl: result.acceptUrl,
      },
    };
  }

  @Get('invitations')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'List invitations issued for the active organization',
    description:
      'Default filter is "pending" — currently-valid invitations only. Pass status=expired to surface invites whose tokens have aged out, or status=all for full audit history (everything except already-accepted).',
  })
  @ApiResponse({ status: 200, description: 'Invitations returned', type: [PendingInvitationListItemDto] })
  async listInvitations(
    @Org() orgId: string,
    @Query() query: InvitationsQueryDto,
  ): Promise<ApiSuccessResponse<PendingInvitationListItemDto[]>> {
    const data = await this.members.listInvitations(orgId, query.status ?? 'pending');
    return { success: true, data };
  }

  @Post('invitations/:invitationId/resend')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'Resend a pending invitation',
    description:
      'Rotates the invitation token (the previous accept-link is invalidated), bumps the expiry 7 days into the future, and re-emails the invitee through the configured mail transport.',
  })
  @ApiResponse({ status: 200, description: 'Invitation resent', type: ResendInvitationResponseDto })
  @ApiResponse({ status: 403, description: 'Caller lacks the required role' })
  @ApiResponse({ status: 404, description: 'Invitation not found in this organization' })
  @ApiResponse({ status: 409, description: 'Invitation has already been accepted' })
  async resendInvitation(
    @Org() orgId: string,
    @CurrentUser() current: AuthenticatedUser,
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
  ): Promise<ApiSuccessResponse<ResendInvitationResponseDto>> {
    const [organization, inviter] = await Promise.all([
      this.organizations.findById(orgId),
      this.users.findById(current.id),
    ]);
    const result = await this.members.resendInvitation(
      orgId,
      invitationId,
      organization,
      { id: inviter.id, firstName: inviter.firstName, lastName: inviter.lastName },
    );
    return { success: true, data: result };
  }

  @Delete('invitations/:invitationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'Cancel (revoke) a pending invitation',
    description:
      "Soft-delete: the invitation row is preserved with status='revoked' for audit purposes. Distinct from removing a membership — this endpoint operates on invitation rows directly so a never-accepted invite can be torn down without first creating + then removing a stub membership.",
  })
  @ApiResponse({ status: 204, description: 'Invitation cancelled' })
  @ApiResponse({ status: 403, description: 'Caller lacks the required role' })
  @ApiResponse({ status: 404, description: 'Invitation not found in this organization' })
  @ApiResponse({ status: 409, description: 'Invitation has already been accepted' })
  async cancelInvitation(
    @Org() orgId: string,
    @CurrentUser() current: AuthenticatedUser,
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
  ): Promise<void> {
    await this.members.cancelInvitation(orgId, invitationId, current.id);
  }

  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'Leave the active organization (current user)',
    description:
      "Self-leave. Forbidden for the current OWNER (must transfer ownership first). Forbidden when this is the user's only organization (returns 409 with code LAST_ORG_MEMBERSHIP so the UI can route to org-creation rather than an empty-state brick).",
  })
  @ApiResponse({ status: 204, description: 'Left the organization' })
  @ApiResponse({ status: 404, description: 'You are not an active member of this organization' })
  @ApiResponse({
    status: 409,
    description:
      'OWNER_CANNOT_LEAVE — owners must transfer ownership first; or LAST_ORG_MEMBERSHIP — cannot leave your only organization',
  })
  async leaveOrg(
    @Org() orgId: string,
    @CurrentUser() current: AuthenticatedUser,
  ): Promise<void> {
    await this.members.leaveOrg(orgId, current.id);
  }

  @Post(':membershipId/transfer-ownership')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER)
  @ApiOperation({
    summary: 'Transfer ownership of the organization to another active member',
    description:
      'Atomic — promotes the target membership to OWNER and demotes the current OWNER to ADMIN in a single transaction. Body must include confirmEmail matching the target member email (case insensitive) as a UX safety guard.',
  })
  @ApiResponse({
    status: 200,
    description: 'Ownership transferred — both affected rows returned',
    type: TransferOwnershipResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Cannot transfer to self, to an inactive membership, or confirmEmail did not match the target',
  })
  @ApiResponse({ status: 403, description: 'Only the current OWNER can transfer ownership' })
  @ApiResponse({ status: 404, description: 'Target membership not found in this organization' })
  async transferOwnership(
    @Org() orgId: string,
    @CurrentMembership() membership: Membership,
    @Param('membershipId', new ParseUUIDPipe()) membershipId: string,
    @Body() dto: TransferOwnershipDto,
  ): Promise<ApiSuccessResponse<TransferOwnershipResponseDto>> {
    const actor = await this.resolveMemberActor(membership);
    const result = await this.members.transferOwnership(
      orgId,
      actor,
      membershipId,
      dto.confirmEmail,
    );
    return { success: true, data: result };
  }

  @Patch(':membershipId')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Update a member role' })
  @ApiResponse({ status: 200, description: 'Role updated', type: MemberListItemDto })
  @ApiResponse({ status: 400, description: 'Cannot modify your own membership' })
  @ApiResponse({ status: 403, description: 'Caller cannot act on the target role' })
  @ApiResponse({ status: 404, description: 'Membership not found in this organization' })
  async updateRole(
    @Org() orgId: string,
    @CurrentMembership() membership: Membership,
    @Param('membershipId', new ParseUUIDPipe()) membershipId: string,
    @Body() dto: UpdateMemberRoleDto,
  ): Promise<ApiSuccessResponse<MemberListItemDto>> {
    const actor = await this.resolveMemberActor(membership);
    const updated = await this.members.updateRole(
      orgId,
      actor,
      membershipId,
      dto.role,
    );
    return { success: true, data: updated };
  }

  @Delete(':membershipId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Remove a member (soft-delete via isActive=false)' })
  @ApiResponse({ status: 204, description: 'Member removed' })
  @ApiResponse({ status: 400, description: 'Cannot remove yourself' })
  @ApiResponse({ status: 403, description: 'Caller cannot act on the target role' })
  @ApiResponse({ status: 404, description: 'Membership not found in this organization' })
  @ApiResponse({ status: 409, description: 'Cannot remove the last active owner' })
  async remove(
    @Org() orgId: string,
    @CurrentMembership() membership: Membership,
    @Param('membershipId', new ParseUUIDPipe()) membershipId: string,
  ): Promise<void> {
    const actor = await this.resolveMemberActor(membership);
    await this.members.remove(orgId, actor, membershipId);
  }
}
