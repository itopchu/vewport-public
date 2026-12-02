import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type {
  AdminGrowthFunnel,
  ApiSuccessResponse,
  PlatformAuditLogPage,
} from '@vewport/shared-types';
import { OrgPlan, PlatformAuditAction } from '@vewport/shared-types';
import type { OrganizationLimits } from '../organizations/entities/organization.entity';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CfAccessGuard } from '../admin-auth/guards/cf-access.guard';
import { AdminProxyGuard } from '../admin-auth/guards/admin-proxy.guard';
import { RequireActivatedTotpGuard } from '../admin-auth/guards/require-activated-totp.guard';
import { CurrentAdmin } from '../admin-auth/decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from '../admin-auth/types/authenticated-admin';
import { resolveClientIp } from '../../common/util/client-ip';
import {
  HlsTokenBackfillService,
  type HlsTokenBackfillResult,
} from '../media/services/hls-token-backfill.service';
import { PlatformSettingsService } from './platform-settings.service';
import { PlatformAuditService } from './platform-audit.service';
import { AdminGrowthService } from './admin-growth.service';
import { UpdatePlanLimitsDto } from './dto/update-plan-limits.dto';
import { UpdateRetentionDaysDto } from './dto/update-retention-days.dto';
import { AuditLogQueryDto } from './dto/audit-log-query.dto';
import { HlsTokenBackfillDto } from './dto/hls-token-backfill.dto';

/**
 * Owner admin console API. Gated by the SEPARATE platform-admin identity:
 * CfAccessGuard checks the Cloudflare Zero Trust edge assertion (dark until
 * wired), then AdminAuthGuard requires a valid admin access token (distinct
 * secret + `aud: vewport-admin`) — a tenant token is rejected. Lets the owner
 * tune plan limits at runtime (no deploy); the constants stay the fallback so
 * this can never break enforcement.
 */
@Controller('admin')
@ApiTags('Admin')
@UseGuards(AdminProxyGuard, CfAccessGuard, AdminAuthGuard, RequireActivatedTotpGuard)
export class AdminController {
  constructor(
    private readonly settings: PlatformSettingsService,
    private readonly audit: PlatformAuditService,
    private readonly growth: AdminGrowthService,
    private readonly hlsTokenBackfill: HlsTokenBackfillService,
  ) {}

  @Get('plan-limits')
  @ApiOperation({ summary: 'Effective plan limits (defaults + overrides)' })
  @ApiResponse({ status: 200, description: 'Effective limits per plan' })
  getPlanLimits(): ApiSuccessResponse<Record<OrgPlan, OrganizationLimits>> {
    return { success: true, data: this.settings.getEffectivePlanLimits() };
  }

  @Put('plan-limits/:plan')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Override one plan’s limits (effective immediately)' })
  @ApiResponse({ status: 200, description: 'Updated effective limits per plan' })
  @ApiResponse({ status: 400, description: 'Unknown plan' })
  @ApiResponse({ status: 403, description: 'Not a platform administrator' })
  async updatePlanLimits(
    @Param('plan') plan: string,
    @Body() dto: UpdatePlanLimitsDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<Record<OrgPlan, OrganizationLimits>>> {
    if (!(Object.values(OrgPlan) as string[]).includes(plan)) {
      throw new BadRequestException('Unknown plan: ' + plan);
    }
    const typedPlan = plan as OrgPlan;
    const before = this.settings.getEffectivePlanLimits()[typedPlan];
    const data = await this.settings.updatePlanLimits(typedPlan, dto);
    await this.audit.record({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_PLAN_LIMITS,
      targetType: 'platform',
      targetId: typedPlan,
      metadata: { plan: typedPlan, before, after: data[typedPlan] },
      ip: resolveClientIp(req),
    });
    return { success: true, data };
  }

  @Get('retention-days')
  @ApiOperation({ summary: 'Post-cancellation content-retention window (days)' })
  @ApiResponse({ status: 200, description: 'Effective retention window' })
  getRetentionDays(): ApiSuccessResponse<{ days: number }> {
    return { success: true, data: { days: this.settings.getRetentionDays() } };
  }

  @Put('retention-days')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set the retention window (effective immediately)' })
  @ApiResponse({ status: 200, description: 'Updated retention window' })
  @ApiResponse({ status: 400, description: 'Out of the 1–3650 day range' })
  async updateRetentionDays(
    @Body() dto: UpdateRetentionDaysDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<{ days: number }>> {
    const before = this.settings.getRetentionDays();
    const days = await this.settings.updateRetentionDays(dto.days);
    await this.audit.record({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_RETENTION,
      targetType: 'platform',
      targetId: 'retention-days',
      metadata: { before: { days: before }, after: { days } },
      ip: resolveClientIp(req),
    });
    return { success: true, data: { days } };
  }

  // NOTE: `GET /admin/users` is owned by AdminContentController.listUserAccounts
  // (the keyset-paginated governance roster with ban state). The old flat
  // `listUsers` (system-role list) here was RETIRED — it had no frontend caller
  // and, registered first, silently SHADOWED the paginated route. Removed so
  // `/admin/users` resolves to the real roster.
  //
  // NOTE: the legacy `PUT /admin/users/:id/system-role` grant endpoint was
  // RETIRED with the move to a separate admin identity (admin_users). The
  // tenant `system_role` column no longer governs admin-console access, so
  // granting it would be a dead, misleading lever. Platform-admin accounts are
  // now managed via `POST /v1/admin/auth/accounts` (AdminAuthController).

  @Get('audit-log')
  @ApiOperation({
    summary: 'Read the platform (SUPER_ADMIN) audit log, newest first',
  })
  @ApiResponse({ status: 200, description: 'A keyset-paginated page of entries' })
  @ApiResponse({ status: 400, description: 'Invalid pagination cursor' })
  @ApiResponse({ status: 403, description: 'Not a platform administrator' })
  async listAuditLog(
    @Query() query: AuditLogQueryDto,
  ): Promise<ApiSuccessResponse<PlatformAuditLogPage>> {
    const page = await this.audit.list({
      limit: query.limit,
      cursor: query.cursor,
      action: query.action,
      actorEmail: query.actorEmail,
    });
    return { success: true, data: page };
  }

  @Get('growth/funnel')
  @ApiOperation({
    summary:
      'Cross-org growth funnel: signups by channel, activation rate, weekly-active fleets',
  })
  @ApiResponse({ status: 200, description: 'Growth-funnel snapshot' })
  @ApiResponse({ status: 403, description: 'Not a platform administrator' })
  async getGrowthFunnel(): Promise<ApiSuccessResponse<AdminGrowthFunnel>> {
    const data = await this.growth.getFunnel();
    return { success: true, data };
  }

  @Post('maintenance/hls-token-backfill')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Backfill missing "-token.m3u8" HLS manifest twins for legacy assets (idempotent batch; loop on `remaining`)',
  })
  @ApiResponse({ status: 200, description: 'Run counters (examined/authored/skipped/failed/remaining)' })
  @ApiResponse({ status: 400, description: 'MEDIA_DELIVERY=token not enabled' })
  @ApiResponse({ status: 403, description: 'Not a platform administrator' })
  @ApiResponse({ status: 409, description: 'A backfill run is already in progress' })
  async runHlsTokenBackfill(
    @Body() dto: HlsTokenBackfillDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<HlsTokenBackfillResult>> {
    const data = await this.hlsTokenBackfill.backfill({
      limit: dto.limit,
      dryRun: dto.dryRun,
    });
    await this.audit.record({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: PlatformAuditAction.BACKFILL_HLS_TOKEN_MANIFESTS,
      targetType: 'platform',
      targetId: null,
      // The run counters are the auditable outcome — recorded under `after`
      // (there is no meaningful `before` snapshot for a batch op).
      metadata: { after: data },
      ip: resolveClientIp(req),
    });
    return { success: true, data };
  }
}
