import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { ApiSuccessResponse } from '@vewport/shared-types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { UsersService } from '../users/users.service';
import { DiscoverableOrganizationDto } from './dto/discoverable-organization.dto';
import { SetActiveOrgDto } from './dto/set-active-org.dto';
import { JoinRequestsService } from './join-requests.service';
import { OrganizationsService } from './organizations.service';

/**
 * ADR 182 (GitHub-model membership) — SELF-SERVICE org discovery + request-to-join,
 * plus the last-active-org pointer. NOT tenant-scoped (`JwtAuthGuard` only):
 * the caller is by definition NOT yet a member of the orgs they discover or
 * request, so `TenantGuard` cannot run. The target org is a path param and the
 * service enforces the verified-domain + access-policy gates.
 */
@Controller('organizations')
@ApiTags('Join Requests')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('bearer')
export class JoinRequestsController {
  constructor(
    private readonly joinRequests: JoinRequestsService,
    private readonly users: UsersService,
    private readonly organizations: OrganizationsService,
  ) {}

  @Get('discoverable')
  @ApiOperation({
    summary: 'Organizations the caller could request to join',
    description:
      'Orgs whose VERIFIED domain matches the caller\'s VERIFIED email domain, whose access policy admits them, ' +
      'and which they are not already a member of / have no pending invite or request for. Empty for an unverified caller.',
  })
  @ApiResponse({ status: 200, type: [DiscoverableOrganizationDto] })
  async discoverable(
    @CurrentUser() current: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<DiscoverableOrganizationDto[]>> {
    const user = await this.users.findById(current.id);
    const data = await this.joinRequests.listDiscoverable({
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
    });
    return { success: true, data };
  }

  @Post(':orgId/join-requests')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Request to join a discoverable organization',
    description:
      'Requires a verified email (else 403 EMAIL_UNVERIFIED) and a verified-domain match with the org. ' +
      'Creates a pending request; org owners/admins are notified best-effort.',
  })
  @ApiResponse({ status: 201, description: 'Join request created' })
  @ApiResponse({ status: 403, description: 'Email unverified, domain mismatch, or refused by access policy' })
  @ApiResponse({ status: 404, description: 'Organization not found' })
  @ApiResponse({ status: 409, description: 'Already a member, or a request is already pending' })
  async createRequest(
    @CurrentUser() current: AuthenticatedUser,
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
  ): Promise<ApiSuccessResponse<{ status: 'pending' }>> {
    const user = await this.users.findById(current.id);
    await this.joinRequests.createRequest(
      { id: user.id, email: user.email, emailVerified: user.emailVerified },
      orgId,
    );
    return { success: true, data: { status: 'pending' } };
  }

  @Patch('me/active')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Record the caller\'s last-active organization',
    description:
      'Persists users.last_active_org_id so the multi-workspace chooser can default to it. ' +
      'The caller must have an ACTIVE membership in the org (else 403). A UI hint only — confers no access.',
  })
  @ApiResponse({ status: 204, description: 'Recorded' })
  @ApiResponse({ status: 403, description: 'Caller is not an active member of that organization' })
  async setActive(
    @CurrentUser() current: AuthenticatedUser,
    @Body() dto: SetActiveOrgDto,
  ): Promise<void> {
    const membership = await this.organizations.findMembership(
      current.id,
      dto.organizationId,
    );
    if (!membership) {
      throw new ForbiddenException(
        'You are not an active member of that organization',
      );
    }
    await this.users.setLastActiveOrg(current.id, dto.organizationId);
  }
}
