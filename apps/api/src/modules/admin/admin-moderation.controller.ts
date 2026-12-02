import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type {
  AdminScreenCurrentContent,
  ApiSuccessResponse,
  ModerationStateResponse,
  ProofOfPlayPage,
} from '@vewport/shared-types';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CfAccessGuard } from '../admin-auth/guards/cf-access.guard';
import { AdminProxyGuard } from '../admin-auth/guards/admin-proxy.guard';
import { RequireActivatedTotpGuard } from '../admin-auth/guards/require-activated-totp.guard';
import { CurrentAdmin } from '../admin-auth/decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from '../admin-auth/types/authenticated-admin';
import { resolveClientIp } from '../../common/util/client-ip';
import {
  AdminModerationService,
  type ModerationActor,
} from './admin-moderation.service';
import {
  AdminProofOfPlayQueryDto,
  ModerationActionDto,
  ModerationLiftDto,
} from './dto/moderation-action.dto';
import { SetOrgFreePeriodDto } from './dto/set-org-free-period.dto';
import type { AdminOrgSummary } from './types/admin-content-rows';

/**
 * Platform-admin moderation endpoints (Workstream E): inspect a screen's
 * resolved now-playing stack, and take down / restore content (media,
 * designs, screens) or suspend / un-suspend whole organizations. Lives
 * under the same `/admin` prefix and `CfAccessGuard + AdminAuthGuard`
 * gate as the rest of the owner admin console — gated behind the SEPARATE
 * platform-admin identity (CF edge assertion + admin access token).
 *
 * Every mutation is recorded in the platform audit log with the
 * actor, source IP, reason, and before/after state.
 */
@Controller('admin')
@ApiTags('Admin')
@UseGuards(AdminProxyGuard, CfAccessGuard, AdminAuthGuard, RequireActivatedTotpGuard)
export class AdminModerationController {
  constructor(private readonly moderation: AdminModerationService) {}

  // ---- Media ----

  @Post('media/:id/disable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Disable (take down) a media asset in any org' })
  @ApiResponse({ status: 200, description: 'Current moderation state' })
  @ApiResponse({ status: 403, description: 'Not a platform administrator' })
  @ApiResponse({ status: 404, description: 'Media asset not found' })
  async disableMedia(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationActionDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setMediaDisabled(
      id,
      true,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('media/:id/enable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-enable a previously disabled media asset' })
  @ApiResponse({ status: 200, description: 'Current moderation state' })
  @ApiResponse({ status: 404, description: 'Media asset not found' })
  async enableMedia(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationLiftDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setMediaDisabled(
      id,
      false,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  // ---- Designs ----

  @Post('designs/:id/disable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Disable (take down) a design in any org' })
  @ApiResponse({ status: 200, description: 'Current moderation state' })
  @ApiResponse({ status: 404, description: 'Design not found' })
  async disableDesign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationActionDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setDesignDisabled(
      id,
      true,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('designs/:id/enable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-enable a previously disabled design' })
  @ApiResponse({ status: 200, description: 'Current moderation state' })
  @ApiResponse({ status: 404, description: 'Design not found' })
  async enableDesign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationLiftDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setDesignDisabled(
      id,
      false,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  // ---- Screens ----

  @Post('screens/:id/disable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Moderation-disable (black out) a screen in any org' })
  @ApiResponse({ status: 200, description: 'Current moderation state' })
  @ApiResponse({ status: 404, description: 'Screen not found' })
  async disableScreen(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationActionDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setScreenDisabled(
      id,
      true,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('screens/:id/enable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lift the moderation blackout on a screen' })
  @ApiResponse({ status: 200, description: 'Current moderation state' })
  @ApiResponse({ status: 404, description: 'Screen not found' })
  async enableScreen(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationLiftDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setScreenDisabled(
      id,
      false,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  // ---- Organizations ----

  @Post('orgs/:id/suspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Suspend an organization — blocks every org-scoped request and blacks out its screens',
  })
  @ApiResponse({ status: 200, description: 'Current suspension state' })
  @ApiResponse({ status: 404, description: 'Organization not found' })
  async suspendOrg(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationActionDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setOrgSuspended(
      id,
      true,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('orgs/:id/unsuspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lift an organization suspension' })
  @ApiResponse({ status: 200, description: 'Current suspension state' })
  @ApiResponse({ status: 404, description: 'Organization not found' })
  async unsuspendOrg(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationLiftDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setOrgSuspended(
      id,
      false,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('orgs/:id/downgrade')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Force-downgrade an organization to the FREE plan (platform "cancel subscription")',
  })
  @ApiResponse({ status: 200, description: 'Downgrade state' })
  @ApiResponse({ status: 404, description: 'Organization not found' })
  async downgradeOrg(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationActionDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.downgradeOrgPlan(
      id,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Patch('orgs/:id/free-period')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Set, extend, or clear an organization's FREE-period expiry (null = lazy default)",
  })
  @ApiResponse({ status: 200, description: 'Updated org summary' })
  @ApiResponse({ status: 400, description: 'freeExpiresAt is not a valid ISO-8601 date or null' })
  @ApiResponse({ status: 404, description: 'Organization not found' })
  async setOrgFreePeriod(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetOrgFreePeriodDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminOrgSummary>> {
    const data = await this.moderation.setOrgFreePeriod(
      id,
      dto.freeExpiresAt,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  // ---- Users (global ban) ----

  @Post('users/:id/disable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Globally disable (ban) a user across every org and revoke their sessions',
  })
  @ApiResponse({ status: 200, description: 'Current ban state' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async disableUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationActionDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setUserDisabled(
      id,
      true,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('users/:id/enable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reinstate a previously banned user' })
  @ApiResponse({ status: 200, description: 'Current ban state' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async enableUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerationLiftDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<ModerationStateResponse>> {
    const data = await this.moderation.setUserDisabled(
      id,
      false,
      dto.reason,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  // ---- Screen inspector (read-only) ----

  @Get('screens/:id/current-content')
  @ApiOperation({
    summary:
      "Resolved now-playing stack for a screen (which arm won + content labels)",
  })
  @ApiResponse({ status: 200, description: 'Resolved now-playing snapshot' })
  @ApiResponse({ status: 404, description: 'Screen not found' })
  async getScreenCurrentContent(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminScreenCurrentContent>> {
    const data = await this.moderation.getScreenCurrentContent(id);
    return { success: true, data };
  }

  @Get('screens/:id/proof-of-play')
  @ApiOperation({
    summary: 'Recent proof-of-play events for a screen (newest first, max 100)',
  })
  @ApiResponse({ status: 200, description: 'Proof-of-play page' })
  @ApiResponse({ status: 404, description: 'Screen not found' })
  async getScreenProofOfPlay(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AdminProofOfPlayQueryDto,
  ): Promise<ApiSuccessResponse<ProofOfPlayPage>> {
    const data = await this.moderation.getScreenProofOfPlay(id, query);
    return { success: true, data };
  }

  // ---- Helpers ----

  private toActor(actor: AuthenticatedAdmin, req: Request): ModerationActor {
    return {
      userId: actor.id,
      email: actor.email,
      ip: resolveClientIp(req),
    };
  }
}
