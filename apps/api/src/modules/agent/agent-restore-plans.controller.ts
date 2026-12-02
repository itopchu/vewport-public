import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrgRole, type AgentOperationSnapshot, type AgentPublicationDecisionState, type AgentRestorePlanSnapshot, type ApiSuccessResponse } from '@vewport/shared-types';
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
import { AgentPublicationRestoresService } from './agent-publication-restores.service';
import { AgentPublicationDecisionsService } from './agent-publication-decisions.service';
import { PrepareAgentRestoreDto } from './dto/prepare-agent-restore.dto';
import { ExecuteAgentPublicationDto } from './dto/execute-agent-publication.dto';

@Controller('agent/restore-plans')
@ApiTags('Agent guarded restore')
@ApiBearerAuth('bearer')
@ApiSecurity('apiKey')
@UseGuards(DualAuthGuard, TenantGuard, RolesGuard, ScopesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
@RequireScopes('screens:publish')
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class AgentRestorePlansController {
  constructor(private readonly restores: AgentPublicationRestoresService, private readonly decisions: AgentPublicationDecisionsService) {}

  @Post(':id')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Prepare a separately reserved restore from the retained original publication. Does not approve or assign.' })
  async prepare(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: PrepareAgentRestoreDto): Promise<ApiSuccessResponse<AgentRestorePlanSnapshot>> {
    return { success: true, data: await this.restores.prepare(this.principal(orgId, user, request), id, input) };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Read the original restore review after fresh original-key, authority, revision and expiry checks.' })
  async read(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentRestorePlanSnapshot>> {
    return { success: true, data: await this.restores.read(this.principal(orgId, user, request), id) };
  }

  @Get(':id/decision')
  @ApiOperation({ summary: 'Read current human restore consent; API keys cannot approve.' })
  async current(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentPublicationDecisionState>> {
    const principal = this.principal(orgId, user, request);
    await this.restores.read(principal, id);
    return { success: true, data: await this.decisions.readForKey(principal, id) };
  }

  @Post(':id/execute')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Restore the unchanged committed assignment once using exact fresh human approval; recover original receipts on exact retry.' })
  async execute(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: ExecuteAgentPublicationDto): Promise<ApiSuccessResponse<AgentOperationSnapshot>> {
    return { success: true, data: await this.restores.execute(this.principal(orgId, user, request), id, input) };
  }

  private principal(orgId: string, user: AuthenticatedUser, request: Request): AgentOperationPrincipal {
    if (!request.apiKeyId) throw new UnauthorizedException('Restore preparation and execution require the original API key; human review uses a separate session route.');
    return { orgId, userId: user.id, apiKeyId: request.apiKeyId };
  }
}
