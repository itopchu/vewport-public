import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  type CalendarFeedData,
  type DataSourceData,
  type FxRateData,
  type RssFeedData,
  type SocialCardData,
  type WeatherData,
} from '@vewport/shared-types';
import { DataSourcesService } from '../data-sources/data-sources.service';
import { CalendarQueryDto } from '../widgets/dto/calendar-query.dto';
import { DataSourceQueryDto } from '../widgets/dto/data-source-query.dto';
import { FxQueryDto } from '../widgets/dto/fx-query.dto';
import { RssQueryDto } from '../widgets/dto/rss-query.dto';
import { SocialQueryDto } from '../widgets/dto/social-query.dto';
import { WeatherQueryDto } from '../widgets/dto/weather-query.dto';
import { WidgetsService } from '../widgets/widgets.service';
import { Screen } from '../screens/entities/screen.entity';
import { AllowRecorderGrant } from './decorators/allow-recorder-grant.decorator';
import { CurrentScreen } from './decorators/current-screen.decorator';
import { ScreenTokenGuard } from './guards/screen-token.guard';

/**
 * Player-scoped widget-data proxy (SECURITY.md I-35). Mirrors the six routes on
 * the user-JWT `WidgetsController` (`/v1/widgets/data/*`) but authenticates with
 * a SCREEN token (`ScreenTokenGuard`), so a physical player — which carries only
 * its opaque device token, never a user JWT — can fetch weather / FX / RSS /
 * social / calendar / data-source content. Without this route those widgets 401
 * on real screens (passport-jwt rejects the opaque token before the handler
 * runs); the dashboard preview keeps using the user route.
 *
 * The six methods DELEGATE to the SAME {@link WidgetsService} the user route
 * uses (no duplicated widget/SSRF logic). The five feed widgets are
 * org-agnostic (globally cached upstream proxies); ONLY `data-source` needs org
 * context, which is taken from the guard-bound {@link Screen} (`request.screen`,
 * tenant isolation) — never from a header or query param.
 *
 * `@AllowRecorderGrant()` (class level) lets the headless screen-capture
 * recorder's read-only `recv1.` grant reach these read-only content routes too,
 * so recordings render widgets. The recorder grant carries the same org-bound
 * `request.screen`, so the data-source org resolution is identical.
 */
@Controller('player/widgets/data')
@ApiTags('Player')
@UseGuards(ScreenTokenGuard)
@AllowRecorderGrant()
export class PlayerWidgetsController {
  constructor(
    private readonly widgets: WidgetsService,
    private readonly dataSources: DataSourcesService,
  ) {}

  @Get('weather')
  @ApiOperation({
    summary:
      'Current weather for a lat/lon (proxied + cached) — screen-token scoped',
  })
  @ApiResponse({ status: 200, description: 'Weather payload' })
  @ApiResponse({ status: 400, description: 'Invalid query parameters' })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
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
  @ApiOperation({
    summary:
      'Current FX rate for a currency pair (proxied + cached) — screen-token scoped',
  })
  @ApiResponse({ status: 200, description: 'Exchange-rate payload' })
  @ApiResponse({ status: 400, description: 'Invalid query parameters' })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  @ApiResponse({ status: 502, description: 'Upstream exchange-rate provider error' })
  async fx(@Query() query: FxQueryDto): Promise<ApiSuccessResponse<FxRateData>> {
    const data = await this.widgets.getFxRate(query.base, query.quote);
    return { success: true, data };
  }

  @Get('rss')
  @ApiOperation({
    summary:
      'Parsed RSS / Atom feed (proxied + cached + sanitized) — screen-token scoped',
  })
  @ApiResponse({ status: 200, description: 'Feed payload' })
  @ApiResponse({ status: 400, description: 'Invalid or private-network URL' })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  @ApiResponse({ status: 502, description: 'Upstream feed could not be retrieved' })
  async rss(
    @Query() query: RssQueryDto,
  ): Promise<ApiSuccessResponse<RssFeedData>> {
    const data = await this.widgets.getRssFeed(query.url);
    return { success: true, data };
  }

  @Get('social')
  @ApiOperation({
    summary:
      'OpenGraph / Twitter Card scrape of a public URL (proxied + cached) — screen-token scoped',
  })
  @ApiResponse({ status: 200, description: 'Social card payload' })
  @ApiResponse({
    status: 400,
    description: 'Invalid URL, private-network URL, or upstream fetch failure',
  })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  async social(
    @Query() query: SocialQueryDto,
  ): Promise<ApiSuccessResponse<SocialCardData>> {
    const data = await this.widgets.getSocialCard(query.url);
    return { success: true, data };
  }

  @Get('calendar')
  @ApiOperation({
    summary:
      'Parsed iCalendar (.ics) feed, filtered to N upcoming events — screen-token scoped',
  })
  @ApiResponse({ status: 200, description: 'Upcoming events payload' })
  @ApiResponse({
    status: 400,
    description: 'Invalid URL, private-network URL, or upstream fetch failure',
  })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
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
  @ApiOperation({
    summary:
      'Live data source → normalized table grid (SSRF-guarded + cached) — screen-token scoped, org from request.screen',
  })
  @ApiResponse({ status: 200, description: 'Normalized { columns, rows } grid' })
  @ApiResponse({
    status: 400,
    description: 'Malformed spec, private-network URL, or unparseable source shape',
  })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  @ApiResponse({ status: 502, description: 'Upstream data source could not be retrieved' })
  async dataSource(
    @CurrentScreen() screen: Screen,
    @Query() query: DataSourceQueryDto,
  ): Promise<ApiSuccessResponse<DataSourceData>> {
    if (query.dataSourceId) {
      // SAVED source — resolve server-side against the SCREEN's org (tenant
      // isolation), which injects the decrypted auth header. The SSRF guard
      // (isPublicUrl + per-hop DNS revalidation) lives inside getDataSource.
      const resolved = await this.dataSources.resolve(
        screen.organizationId,
        query.dataSourceId,
      );
      const data = await this.widgets.getDataSource({
        config: resolved.config,
        authHeader: resolved.authHeader,
        cacheKey: 'ds:' + query.dataSourceId,
      });
      return { success: true, data };
    }
    if (query.spec) {
      // PUBLIC inline spec — no credential, no org context needed; the same
      // SSRF-guarded fetch path as the user route (buildSpecRequest validates
      // and bounds the decoded config before getDataSource fetches it).
      const data = await this.widgets.getDataSource(
        this.widgets.buildSpecRequest(query.spec),
      );
      return { success: true, data };
    }
    throw new BadRequestException('Provide either spec or dataSourceId');
  }
}
