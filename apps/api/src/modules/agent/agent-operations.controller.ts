import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrgRole, type AgentOperationSnapshot, type ApiSuccessResponse } from '@vewport/shared-types';
import type { Request } from 'express';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RequireScopes } from '../../common/decorators/require-scopes.decorator';
import { ScopesGuard } from '../../common/guards/scopes.guard';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { AgentOperationsService, type AgentOperationPrincipal } from './agent-operations.service';
import { ReserveAgentOperationDto } from './dto/reserve-agent-operation.dto';
import { DesignSpecDto } from '../designs/dto/design-spec.dto';
import { ImportAgentMediaDto } from './dto/import-agent-media.dto';

@Controller('agent/operations')
@ApiTags('Agent operations')
@ApiBearerAuth('bearer')
@ApiSecurity('apiKey')
@UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class AgentOperationsController {
  constructor(private readonly operations: AgentOperationsService) {}

  private principal(orgId: string, user: AuthenticatedUser, request: Request): AgentOperationPrincipal {
    if (!request.apiKeyId) throw new UnauthorizedException('Operation identities require the creating API key; dashboard review uses a separate session route.');
    return { orgId, userId: user.id, apiKeyId: request.apiKeyId };
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Reserve metadata identity only; does not create content, approve or publish. Current action scope is enforced by the service.' })
  @ApiResponse({ status: 201, description: 'Reserved, or original state/result on exact nonce replay within server retention' })
  @ApiResponse({ status: 409, description: 'Nonce identifies a different action/request' })
  @ApiResponse({ status: 410, description: 'Reserved operation expired' })
  async reserve(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Body() input: ReserveAgentOperationDto): Promise<ApiSuccessResponse<AgentOperationSnapshot>> {
    return { success: true, data: await this.operations.reserve(this.principal(orgId, user, request), input) };
  }

  @Get('by-nonce/:nonce')
  @ApiOperation({ summary: 'Recover a lost reservation acknowledgement by nonce; never creates an identity.' })
  async recover(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('nonce', new ParseUUIDPipe({ version: '4' })) nonce: string): Promise<ApiSuccessResponse<AgentOperationSnapshot>> {
    return { success: true, data: await this.operations.read(this.principal(orgId, user, request), { clientNonce: nonce }) };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Read operation metadata using its original org, actor and key; never executes or approves.' })
  async read(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentOperationSnapshot>> {
    return { success: true, data: await this.operations.read(this.principal(orgId, user, request), { id }) };
  }

  @Post(':id/cancel')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Cancel an unfinished operation using its creating key and current action scope. Does not delete library content or promise immediate storage deletion.' })
  @ApiResponse({ status: 201, description: 'Original cancelled identity with current unfinished-import ownership/readback hint; exact retry is safe' })
  @ApiResponse({ status: 403, description: 'Current role, action scope or workspace authority refused' })
  @ApiResponse({ status: 404, description: 'Unknown operation or another org/creator/key' })
  @ApiResponse({ status: 409, description: 'Creation already completed; receipt and library content preserved' })
  @ApiResponse({ status: 410, description: 'Recovery retention expired; no replacement created' })
  async cancel(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentOperationSnapshot>> {
    return { success: true, data: await this.operations.cancel(this.principal(orgId, user, request), id) };
  }

  @Post(':id/design')
  @UseGuards(ScopesGuard)
  @RequireScopes('designs:write')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Create a design and its durable result together using an existing matching operation. Exact retry returns the original result.' })
  @ApiResponse({ status: 201, description: 'Completed original design creation result; no screen publication' })
  @ApiResponse({ status: 409, description: 'Wrong action or normalized request fingerprint' })
  @ApiResponse({ status: 410, description: 'Unexecuted operation expired' })
  async materializeDesign(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: DesignSpecDto): Promise<ApiSuccessResponse<AgentOperationSnapshot>> {
    return { success: true, data: await this.operations.materializeDesign(this.principal(orgId, user, request), id, input) };
  }

  @Post(':id/media')
  @UseGuards(ScopesGuard)
  @RequireScopes('media:write')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Create a fresh immutable image using a matching reserved operation; exact replay returns the original media receipt. No screen publication.' })
  @ApiResponse({ status: 201, description: 'Original media result, or bounded in-progress status for the same attempt' })
  @ApiResponse({ status: 400, description: 'Unsupported/invalid image or byte/pixel/decode budget refusal' })
  @ApiResponse({ status: 403, description: 'Current authority or storage admission refused' })
  @ApiResponse({ status: 409, description: 'Request/revision conflict or uncertain storage; recover this operation' })
  @ApiResponse({ status: 410, description: 'Operation expired' })
  @ApiResponse({ status: 429, description: 'API process or workspace import capacity reached' })
  async materializeMedia(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Req() request: Request,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: ImportAgentMediaDto): Promise<ApiSuccessResponse<AgentOperationSnapshot>> {
    return { success: true, data: await this.operations.materializeMedia(this.principal(orgId, user, request), id, input) };
  }
}
