import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrgRole, type AgentRestorePlanReview, type AgentPublicationDecisionReceipt, type AgentPublicationDecisionState, type ApiSuccessResponse } from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { AgentPublicationRestoresService } from './agent-publication-restores.service';
import { AgentPublicationDecisionsService } from './agent-publication-decisions.service';
import { DecideAgentPublicationDto } from './dto/decide-agent-publication.dto';

/** Restore consent is a distinct normal dashboard review; old publication consent is insufficient. */
@Controller('agent/restore-reviews')
@ApiTags('Agent guarded restore')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class AgentRestoreReviewsController {
  constructor(private readonly restores: AgentPublicationRestoresService, private readonly decisions: AgentPublicationDecisionsService) {}

  @Get(':id')
  @ApiOperation({ summary: 'Review the exact previous playlist or inheritance mode; no approval or assignment.' })
  async read(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentRestorePlanReview>> {
    return { success: true, data: await this.restores.review(orgId, user.id, id) };
  }

  @Get(':id/decision')
  @ApiOperation({ summary: 'Read the current separately recorded restore consent.' })
  async current(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentPublicationDecisionState>> {
    await this.restores.review(orgId, user.id, id);
    return { success: true, data: await this.decisions.readForReviewer(orgId, user.id, id) };
  }

  @Post(':id/decision')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Record exact human restore approval or withdrawal under the existing append-only nonce/CAS history.' })
  async decide(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: DecideAgentPublicationDto): Promise<ApiSuccessResponse<AgentPublicationDecisionReceipt>> {
    await this.restores.review(orgId, user.id, id);
    return { success: true, data: await this.decisions.decide(orgId, user.id, id, input) };
  }
}
