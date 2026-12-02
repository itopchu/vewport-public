import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  type CalendarFeedData,
  type DataSourceData,
  type FxRateData,
  OrgRole,
  type RssFeedData,
  type SocialCardData,
  type WeatherData,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DataSourcesService } from '../data-sources/data-sources.service';
import { CalendarQueryDto } from './dto/calendar-query.dto';
import { DataSourceQueryDto } from './dto/data-source-query.dto';
import { FxQueryDto } from './dto/fx-query.dto';
import { RssQueryDto } from './dto/rss-query.dto';
import { SocialQueryDto } from './dto/social-query.dto';
import { WeatherQueryDto } from './dto/weather-query.dto';
import { WidgetsService } from './widgets.service';

@Controller('widgets/data')
@ApiTags('Widgets')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
export class WidgetsController {
  constructor(
    private readonly widgets: WidgetsService,
    private readonly dataSources: DataSourcesService,
  ) {}

  @Get('weather')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Current weather for a lat/lon (proxied + cached)' })
  @ApiResponse({ status: 200, description: 'Weather payload' })
  @ApiResponse({ status: 400, description: 'Invalid query parameters' })
  @ApiResponse({ status: 502, description: 'Upstream weather provider error' })
  async weather(
    @Query() query: WeatherQueryDto,
  ): Promise<ApiSuccessResponse<WeatherData>> {
    const data = await this.widgets.getWeather(
      query.latitude,
      query.longitude,
      query.units,
    );
    return { success: true, data };
  }

  @Get('fx')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'Current FX rate for a currency pair (proxied + cached)',
  })
  @ApiResponse({ status: 200, description: 'Exchange-rate payload' })
  @ApiResponse({ status: 400, description: 'Invalid query parameters' })
  @ApiResponse({ status: 502, description: 'Upstream exchange-rate provider error' })
  async fx(
    @Query() query: FxQueryDto,
  ): Promise<ApiSuccessResponse<FxRateData>> {
    const data = await this.widgets.getFxRate(query.base, query.quote);
    return { success: true, data };
  }

  @Get('rss')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Parsed RSS / Atom feed (proxied + cached + sanitized)' })
  @ApiResponse({ status: 200, description: 'Feed payload' })
  @ApiResponse({ status: 400, description: 'Invalid or private-network URL' })
  @ApiResponse({ status: 502, description: 'Upstream feed could not be retrieved' })
  async rss(
    @Query() query: RssQueryDto,
  ): Promise<ApiSuccessResponse<RssFeedData>> {
    const data = await this.widgets.getRssFeed(query.url);
    return { success: true, data };
  }

  @Get('social')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'OpenGraph / Twitter Card scrape of a public URL (proxied + cached)',
  })
  @ApiResponse({ status: 200, description: 'Social card payload' })
  @ApiResponse({
    status: 400,
    description: 'Invalid URL, private-network URL, or upstream fetch failure',
  })
  async social(
    @Query() query: SocialQueryDto,
  ): Promise<ApiSuccessResponse<SocialCardData>> {
    const data = await this.widgets.getSocialCard(query.url);
    return { success: true, data };
  }

  @Get('calendar')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Parsed iCalendar (.ics) feed, filtered to N upcoming events (or ongoing+upcoming when includeOngoing=true)',
  })
  @ApiResponse({ status: 200, description: 'Upcoming events payload' })
  @ApiResponse({
    status: 400,
    description: 'Invalid URL, private-network URL, or upstream fetch failure',
  })
  async calendar(
    @Query() query: CalendarQueryDto,
  ): Promise<ApiSuccessResponse<CalendarFeedData>> {
    const data = await this.widgets.getCalendarFeed(
      query.url,
      query.count ?? 5,
      query.includeOngoing ?? false,
    );
    return { success: true, data };
  }

  @Get('data-source')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Live data source → normalized table grid (Google Sheets published CSV / public CSV / public JSON; proxied + SSRF-guarded + cached)',
  })
  @ApiResponse({ status: 200, description: 'Normalized { columns, rows } grid' })
  @ApiResponse({
    status: 400,
    description: 'Malformed spec, private-network URL, or unparseable source shape',
  })
  @ApiResponse({ status: 502, description: 'Upstream data source could not be retrieved' })
  async dataSource(
    @Org() orgId: string,
    @Query() query: DataSourceQueryDto,
  ): Promise<ApiSuccessResponse<DataSourceData>> {
    if (query.dataSourceId) {
      // SAVED source — resolve server-side (injects the decrypted auth header).
      const resolved = await this.dataSources.resolve(orgId, query.dataSourceId);
      const data = await this.widgets.getDataSource({
        config: resolved.config,
        authHeader: resolved.authHeader,
        cacheKey: 'ds:' + query.dataSourceId,
      });
      return { success: true, data };
    }
    if (query.spec) {
      const data = await this.widgets.getDataSource(
        this.widgets.buildSpecRequest(query.spec),
      );
      return { success: true, data };
    }
    throw new BadRequestException('Provide either spec or dataSourceId');
  }
}
