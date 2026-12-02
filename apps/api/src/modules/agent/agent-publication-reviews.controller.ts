import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrgRole, type AgentPublicationPlanReview, type ApiSuccessResponse, type AgentPublicationDecisionReceipt, type AgentPublicationDecisionState } from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { AgentPublicationPlansService } from './agent-publication-plans.service';
import { AgentPublicationDecisionsService } from './agent-publication-decisions.service';
import { DecideAgentPublicationDto } from './dto/decide-agent-publication.dto';

/** Separate JWT-only read surface. An API key cannot approve or impersonate a reviewer. */
@Controller('agent/publication-reviews')
@ApiTags('Agent publication review')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class AgentPublicationReviewsController {
  constructor(private readonly plans: AgentPublicationPlansService, private readonly decisions: AgentPublicationDecisionsService) {}

  @Get(':id/decision')
  @ApiOperation({ summary: 'Read current consent after fresh plan and reviewer checks; no publication.' })
  async current(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentPublicationDecisionState>> {
    return { success: true, data: await this.decisions.readForReviewer(orgId, user.id, id) };
  }

  @Post(':id/decision')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Record this exact human approve/reject decision. Original nonce retry cannot supersede a later withdrawal.' })
  async decide(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: DecideAgentPublicationDto): Promise<ApiSuccessResponse<AgentPublicationDecisionReceipt>> {
    return { success: true, data: await this.decisions.decide(orgId, user.id, id, input) };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Read immutable content for review with a normal dashboard session. Does not record approval or publish.' })
  async read(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ApiSuccessResponse<AgentPublicationPlanReview>> {
    return { success: true, data: await this.plans.review(orgId, user.id, id) };
  }
}
