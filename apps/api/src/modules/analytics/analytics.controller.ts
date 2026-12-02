import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ScreenIdPipe } from '../screens/pipes/screen-id.pipe';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  OrgRole,
  type ApiSuccessResponse,
  type DashboardStats,
  type ScreenActivity,
  type ScreenUptimeSummary,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentScreen } from '../player-api/decorators/current-screen.decorator';
import { ScreenTokenGuard } from '../player-api/guards/screen-token.guard';
import { Screen } from '../screens/entities/screen.entity';
import { AnalyticsService, type PlayEventRow } from './analytics.service';
import { RecordEventsDto } from './dto/record-events.dto';
import { ProofOfPlayQueryDto } from './dto/proof-of-play-query.dto';
import { UptimeQueryDto } from './dto/uptime-query.dto';
import { ActivityQueryDto } from './dto/activity-query.dto';

interface RecordEventsAck {
  accepted: number;
}

interface ProofOfPlayEnvelope {
  items: PlayEventRow[];
  nextCursor: string | null;
}

@Controller('analytics')
@ApiTags('Analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  // ------------------------------------------------------------------
  // Screen-token ingest
  // ------------------------------------------------------------------

  /**
   * Player → server bulk-event ingest. Authenticated by the screen token,
   * NOT a user JWT. The screen is read from the token binding; org context
   * flows from the screen row. Swagger deliberately exposes this endpoint as
   * bearer-auth so the generator doesn't trip over the mixed auth modes.
   */
  @Post('events')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(ScreenTokenGuard)
  @ApiOperation({ summary: 'Bulk-insert play events from an authenticated screen' })
  @ApiResponse({ status: 202, description: 'Events accepted' })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  @ApiResponse({ status: 403, description: 'Event screenId mismatch' })
  async recordEvents(
    @CurrentScreen() screen: Screen,
    @Body() dto: RecordEventsDto,
  ): Promise<ApiSuccessResponse<RecordEventsAck>> {
    const ack = await this.analytics.recordEvents(
      screen.organizationId,
      screen.id,
      dto.events,
    );
    return { success: true, data: ack };
  }

  // ------------------------------------------------------------------
  // Dashboard + uptime + proof-of-play (user-JWT auth)
  // ------------------------------------------------------------------

  @Get('dashboard')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Dashboard roll-up stats (30s Redis-cached)' })
  @ApiResponse({ status: 200, description: 'Dashboard stats' })
  async getDashboard(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<DashboardStats>> {
    const stats = await this.analytics.dashboardStats(orgId);
    return { success: true, data: stats };
  }

  @Get('screens/:id/uptime')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Per-screen uptime over a 24h or 7d window' })
  @ApiResponse({ status: 200, description: 'Uptime summary' })
  @ApiResponse({ status: 404, description: 'Screen not found' })
  async getUptime(
    @Org() orgId: string,
    @Param('id', ScreenIdPipe) id: string,
    @Query() query: UptimeQueryDto,
  ): Promise<ApiSuccessResponse<ScreenUptimeSummary>> {
    const summary = await this.analytics.screenUptime(orgId, id, query.window ?? '24h');
    return { success: true, data: summary };
  }

  @Get('screens/:id/activity')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Per-screen activity timeline (recent2h/hour/day/week buckets)' })
  @ApiResponse({ status: 200, description: 'Activity timeline' })
  @ApiResponse({ status: 404, description: 'Screen not found' })
  async getActivity(
    @Org() orgId: string,
    @Param('id', ScreenIdPipe) id: string,
    @Query() query: ActivityQueryDto,
  ): Promise<ApiSuccessResponse<ScreenActivity>> {
    const activity = await this.analytics.screenActivity(
      orgId,
      id,
      query.granularity ?? 'day',
    );
    return { success: true, data: activity };
  }

  @Get('proof-of-play')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Proof-of-play report. `format=csv` returns a StreamableFile download; otherwise JSON + keyset cursor.',
  })
  @ApiResponse({ status: 200, description: 'Events page or CSV stream' })
  async getProofOfPlay(
    @Org() orgId: string,
    @Query() query: ProofOfPlayQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiSuccessResponse<ProofOfPlayEnvelope> | StreamableFile> {
    const filter = {
      from: query.from,
      to: query.to,
      screenId: query.screenId,
      designId: query.designId,
    };

    if ((query.format ?? 'json') === 'csv') {
      const stream = this.analytics.proofOfPlayCsvStream(orgId, filter);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="proof-of-play.csv"',
      );
      return new StreamableFile(stream);
    }

    const page = await this.analytics.proofOfPlay(
      orgId,
      filter,
      query.cursor,
      query.pageSize ?? 50,
    );
    return {
      success: true,
      data: { items: page.items, nextCursor: page.nextCursor },
    };
  }
}
