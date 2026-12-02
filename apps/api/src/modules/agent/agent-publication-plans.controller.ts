import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrgRole, type AgentPublicationPlanSnapshot, type ApiSuccessResponse } from '@vewport/shared-types';
import type { Request } from 'express';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RequireScopes } from '../../common/decorators/require-scopes.decorator';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ScopesGuard } from '../../common/guards/scopes.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import type { AgentOperationPrincipal } from './agent-operations.service';
import { AgentPublicationPlansService } from './agent-publication-plans.service';
import { PrepareAgentPublicationDto } from './dto/prepare-agent-publication.dto';
import { AgentPublicationDecisionsService } from './agent-publication-decisions.service';
import type { AgentPublicationDecisionState } from '@vewport/shared-types';
import type { AgentOperationSnapshot } from '@vewport/shared-types';
import { AgentPublicationExecutionsService } from './agent-publication-executions.service';
import { ExecuteAgentPublicationDto } from './dto/execute-agent-publication.dto';

@Controller('agent/publication-plans')
@ApiTags('Agent publication review')
@ApiBearerAuth('bearer')
@ApiSecurity('apiKey')
@UseGuards(DualAuthGuard, TenantGuard, RolesGuard, ScopesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
@RequireScopes('screens:publish')
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class AgentPublicationPlansController {
  constructor(private readonly plans: AgentPublicationPlansService, private readonly decisions: AgentPublicationDecisionsService, private readonly executions: AgentPublicationExecutionsService) {}

  @Post(':id/execute')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Commit the exact current approval once. Original replay returns its receipt; notification and player observation are separate.' })
  async execute(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: ExecuteAgentPublicationDto): Promise<ApiSuccessResponse<AgentOperationSnapshot>> {
    return { success: true, data: await this.executions.execute(this.principal(orgId, user, request), id, input) };
  }

  @Get(':id/decision')
  @ApiOperation({ summary: 'Original key readback of current human consent; cannot record or change consent.' })
  async decision(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentPublicationDecisionState>> {
    return { success: true, data: await this.decisions.readForKey(this.principal(orgId, user, request), id) };
  }

  private principal(orgId: string, user: AuthenticatedUser, request: Request): AgentOperationPrincipal {
    if (!request.apiKeyId) throw new UnauthorizedException('Plan preparation/read requires its original API key; dashboard review uses a separate session route.');
    return { orgId, userId: user.id, apiKeyId: request.apiKeyId };
  }

  @Post(':id')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Prepare one immutable review plan using an existing publish operation. Does not approve or publish.' })
  @ApiResponse({ status: 201, description: 'Prepared metadata, or the unchanged original plan on exact retry' })
  @ApiResponse({ status: 409, description: 'Changed resources, mismatched request or unsupported target context' })
  @ApiResponse({ status: 410, description: 'Operation or immutable draft expired' })
  async prepare(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: PrepareAgentPublicationDto): Promise<ApiSuccessResponse<AgentPublicationPlanSnapshot>> {
    return { success: true, data: await this.plans.prepare(this.principal(orgId, user, request), id, input) };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Read the original prepared request after fresh key, authority, resource and expiry checks.' })
  async read(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentPublicationPlanSnapshot>> {
    return { success: true, data: await this.plans.read(this.principal(orgId, user, request), id) };
  }
}
