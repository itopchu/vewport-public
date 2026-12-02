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
import {
  type ActiveAlertsResponse,
  type AlertBroadcastSummary,
  type AlertsHistoryPage,
  type ApiSuccessResponse,
  OrgRole,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { AlertsService } from './alerts.service';
import { BroadcastAlertDto } from './dto/broadcast-alert.dto';

/**
 * P2 — Emergency Alert.
 *
 * Org-level emergency broadcasts: take over every targeted screen with a
 * full-bleed alert (template / message / URL) at resolver priority 0, fanned
 * out over the same REALTIME path the single-screen override uses, and
 * auto-restored after a duration. Available on EVERY plan tier — never
 * plan-gated (it is the procurement filter that unlocks edu / health / gov).
 *
 * The global `v1` prefix makes these `/v1/alerts/*`.
 */
@Controller('alerts')
@ApiTags('Alerts')
@UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Post('broadcast')
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Broadcast an emergency alert to all / a group of / specific screens (priority-0 takeover + auto-restore)',
  })
  @ApiResponse({ status: 201, description: 'Alert broadcast' })
  @ApiResponse({ status: 400, description: 'No screens matched, bad content, or URL failed the SSRF guard' })
  async broadcast(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BroadcastAlertDto,
  ): Promise<ApiSuccessResponse<AlertBroadcastSummary>> {
    const data = await this.alerts.broadcast(orgId, dto, {
      userId: user.id,
      label: user.email,
    });
    return { success: true, data };
  }

  @Get('active')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List the org’s currently-active emergency alerts' })
  @ApiResponse({ status: 200, description: 'Active alerts' })
  async listActive(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<ActiveAlertsResponse>> {
    const data = await this.alerts.listActive(orgId);
    return { success: true, data };
  }

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Paginated emergency-alert broadcast history (newest first)' })
  @ApiResponse({ status: 200, description: 'Alert history' })
  async history(
    @Org() orgId: string,
    @Query() query: PaginationDto,
  ): Promise<ApiSuccessResponse<AlertsHistoryPage>> {
    const page = await this.alerts.history(orgId, query);
    return { success: true, data: page, meta: page.meta };
  }

  @Post('clear')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Clear ALL active alerts and restore prior content on every screen' })
  @ApiResponse({ status: 200, description: 'Alerts cleared' })
  async clearAll(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<{ cleared: number }>> {
    const data = await this.alerts.clearAllActive(orgId, {
      userId: user.id,
      label: user.email,
    });
    return { success: true, data };
  }

  @Post(':id/clear')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Clear one alert and restore prior content on the screens it holds' })
  @ApiResponse({ status: 200, description: 'Alert cleared' })
  @ApiResponse({ status: 404, description: 'Alert not found in this organization' })
  async clearOne(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<AlertBroadcastSummary>> {
    const data = await this.alerts.clear(orgId, id, {
      userId: user.id,
      label: user.email,
    });
    return { success: true, data };
  }
}
