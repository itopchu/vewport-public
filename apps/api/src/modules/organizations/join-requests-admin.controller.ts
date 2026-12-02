import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
import { type ApiSuccessResponse, OrgRole } from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { resolveActorLabel } from '../../common/audit/actor-label';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { UsersService } from '../users/users.service';
import { ApproveJoinRequestDto } from './dto/approve-join-request.dto';
import { JoinRequestListItemDto } from './dto/join-request-list-item.dto';
import { JoinRequestsQueryDto } from './dto/join-requests-query.dto';
import { JoinRequestsService } from './join-requests.service';

/**
 * ADR 182 (GitHub-model membership) — OWNER/ADMIN review of pending join
 * requests for the ACTIVE org. Tenant-scoped (`TenantGuard` + `@Org()`), same
 * tier as domain / access-policy management. Mounted under `/me/join-requests`
 * (org resolved from the `X-Org-Id` header) rather than `/:orgId/...`, matching
 * the established `/organizations/me/*` admin convention — every query is
 * org-scoped and approve/deny load by `(reqId AND orgId)` (Rule 6).
 */
@Controller('organizations/me/join-requests')
@ApiTags('Join Requests')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN)
@ApiBearerAuth('bearer')
@ApiHeader({ name: 'X-Org-Id', required: false })
export class JoinRequestsAdminController {
  constructor(
    private readonly joinRequests: JoinRequestsService,
    private readonly users: UsersService,
  ) {}

  private async resolveActorLabel(userId: string): Promise<string> {
    try {
      const user = await this.users.findById(userId);
      return resolveActorLabel({
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
      });
    } catch {
      return userId;
    }
  }

  @Get()
  @ApiOperation({ summary: 'List pending join requests for the active organization' })
  @ApiResponse({ status: 200, type: [JoinRequestListItemDto] })
  async list(
    @Org() orgId: string,
    @Query() _query: JoinRequestsQueryDto,
  ): Promise<ApiSuccessResponse<JoinRequestListItemDto[]>> {
    const data = await this.joinRequests.listPending(orgId);
    return { success: true, data };
  }

  @Post(':reqId/approve')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Approve a pending join request (creates an active membership)',
    description: 'Role defaults to viewer. OWNER is never grantable here.',
  })
  @ApiResponse({ status: 204, description: 'Approved — membership created' })
  @ApiResponse({ status: 400, description: 'Invalid role' })
  @ApiResponse({ status: 404, description: 'Pending request not found in this organization' })
  async approve(
    @Org() orgId: string,
    @CurrentUser() current: AuthenticatedUser,
    @Param('reqId', new ParseUUIDPipe()) reqId: string,
    @Body() dto: ApproveJoinRequestDto,
  ): Promise<void> {
    const actorLabel = await this.resolveActorLabel(current.id);
    await this.joinRequests.approve(
      orgId,
      reqId,
      current.id,
      actorLabel,
      dto.role ?? OrgRole.VIEWER,
    );
  }

  @Post(':reqId/deny')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Deny a pending join request' })
  @ApiResponse({ status: 204, description: 'Denied' })
  @ApiResponse({ status: 404, description: 'Pending request not found in this organization' })
  async deny(
    @Org() orgId: string,
    @CurrentUser() current: AuthenticatedUser,
    @Param('reqId', new ParseUUIDPipe()) reqId: string,
  ): Promise<void> {
    const actorLabel = await this.resolveActorLabel(current.id);
    await this.joinRequests.deny(orgId, reqId, current.id, actorLabel);
  }
}
