import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  OrgRole,
  type ApiSuccessResponse,
  type KioskApp,
  type KioskCatalog,
  type KioskOrder,
  type QueueBoardRow,
  type QueueTicket,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Org } from '../../common/decorators/org.decorator';
import { Site } from '../../common/decorators/site.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { SiteGuard } from '../../common/guards/site.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { KioskService } from './kiosk.service';
import { CreateKioskAppDto } from './dto/create-kiosk-app.dto';
import { UpdateKioskAppDto } from './dto/update-kiosk-app.dto';
import { CloneToSiteDto } from './dto/clone-to-site.dto';
import { CreateCatalogDto, UpdateCatalogDto } from './dto/upsert-catalog.dto';
import { SubmitOrderDto } from './dto/submit-order.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { ListOrdersQueryDto } from './dto/list-orders-query.dto';
import { UpdateQueueTicketDto } from './dto/update-queue-ticket.dto';
import { QueueQueryDto } from './dto/queue-query.dto';

/**
 * Interactive-kiosk layer — operator/back-of-house surface. Kiosk Apps and
 * catalogs are managed here; the live order feed (KDS/CFD) and the now-serving
 * queue (number terminal) are read and driven here. Customer-side order
 * submission also arrives over the WebSocket `kiosk:event` channel (handled in
 * ScreensGateway), which calls the same service.
 *
 * DARK BY DEFAULT: every handler first calls {@link assertKioskEnabled}, which
 * throws a 404 unless the `KIOSK_ENABLED` env flag is on. So with the flag off
 * (the default — kiosk is PARKED for launch per ADR 160) the entire surface
 * looks absent — the same dark posture the video-wall fork shipped behind
 * (`VIDEOWALL_TILES`, since removed at cutover).
 */
@Controller('kiosk')
@ApiTags('Kiosk')
@UseGuards(JwtAuthGuard, TenantGuard, SiteGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Site-Id',
  required: false,
  description:
    'Active site (location). Defaults to the org’s default site when absent.',
})
export class KioskController {
  constructor(
    private readonly kiosk: KioskService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * Flag gate: throws a 404 unless `KIOSK_ENABLED` is on, so the whole kiosk
   * surface is indistinguishable from "route not found" while the layer is
   * parked. Called at the top of every handler.
   */
  private assertKioskEnabled(): void {
    if (!this.config.get('KIOSK_ENABLED', { infer: true })) {
      throw new NotFoundException('Not found');
    }
  }

  // ---- Kiosk Apps ----

  @Get('apps')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List the org’s Kiosk Apps' })
  @ApiResponse({ status: 200, description: 'Kiosk apps' })
  async listApps(
    @Org() orgId: string,
    @Site() siteId: string,
  ): Promise<ApiSuccessResponse<KioskApp[]>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.listApps(orgId, siteId) };
  }

  @Post('apps')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a Kiosk App' })
  @ApiResponse({ status: 201, description: 'Created' })
  @ApiResponse({ status: 400, description: 'Invalid source-specific shape' })
  async createApp(
    @Org() orgId: string,
    @Site() siteId: string,
    @Body() dto: CreateKioskAppDto,
  ): Promise<ApiSuccessResponse<KioskApp>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.createApp(orgId, siteId, dto) };
  }

  @Get('apps/:id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a Kiosk App' })
  @ApiResponse({ status: 200, description: 'Kiosk app' })
  @ApiResponse({ status: 404, description: 'Not found in this organization' })
  async getApp(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<KioskApp>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.getApp(orgId, siteId, id) };
  }

  @Patch('apps/:id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Update a Kiosk App' })
  @ApiResponse({ status: 200, description: 'Updated' })
  async updateApp(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateKioskAppDto,
  ): Promise<ApiSuccessResponse<KioskApp>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.updateApp(orgId, siteId, id, dto) };
  }

  @Delete('apps/:id')
  @HttpCode(204)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Delete a Kiosk App' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  async removeApp(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    this.assertKioskEnabled();
    await this.kiosk.removeApp(orgId, siteId, id);
  }

  @Post('apps/:id/clone')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Clone a Kiosk App (and its menu) from the active site to another site',
  })
  @ApiResponse({ status: 201, description: 'Cloned app in the target site' })
  @ApiResponse({ status: 400, description: 'Target site not in org / same as source' })
  @ApiResponse({ status: 404, description: 'Source app not found in this site' })
  async cloneApp(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CloneToSiteDto,
  ): Promise<ApiSuccessResponse<KioskApp>> {
    this.assertKioskEnabled();
    return {
      success: true,
      data: await this.kiosk.cloneApp(orgId, siteId, id, dto.targetSiteId),
    };
  }

  // ---- Catalogs ----

  @Get('catalogs')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List the org’s kiosk catalogs (menus)' })
  @ApiResponse({ status: 200, description: 'Catalogs' })
  async listCatalogs(
    @Org() orgId: string,
    @Site() siteId: string,
  ): Promise<ApiSuccessResponse<KioskCatalog[]>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.listCatalogs(orgId, siteId) };
  }

  @Post('catalogs')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a kiosk catalog (menu)' })
  @ApiResponse({ status: 201, description: 'Created' })
  async createCatalog(
    @Org() orgId: string,
    @Site() siteId: string,
    @Body() dto: CreateCatalogDto,
  ): Promise<ApiSuccessResponse<KioskCatalog>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.createCatalog(orgId, siteId, dto) };
  }

  @Get('catalogs/:id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a kiosk catalog' })
  @ApiResponse({ status: 200, description: 'Catalog' })
  @ApiResponse({ status: 404, description: 'Not found in this organization' })
  async getCatalog(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<KioskCatalog>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.getCatalog(orgId, siteId, id) };
  }

  @Patch('catalogs/:id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Update a kiosk catalog' })
  @ApiResponse({ status: 200, description: 'Updated' })
  async updateCatalog(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCatalogDto,
  ): Promise<ApiSuccessResponse<KioskCatalog>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.updateCatalog(orgId, siteId, id, dto) };
  }

  @Delete('catalogs/:id')
  @HttpCode(204)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Delete a kiosk catalog' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  async removeCatalog(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    this.assertKioskEnabled();
    await this.kiosk.removeCatalog(orgId, siteId, id);
  }

  @Post('catalogs/:id/clone')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary: 'Clone a kiosk catalog (menu) from the active site to another site',
  })
  @ApiResponse({ status: 201, description: 'Cloned catalog in the target site' })
  @ApiResponse({ status: 400, description: 'Target site not in org / same as source' })
  @ApiResponse({ status: 404, description: 'Source catalog not found in this site' })
  async cloneCatalog(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CloneToSiteDto,
  ): Promise<ApiSuccessResponse<KioskCatalog>> {
    this.assertKioskEnabled();
    return {
      success: true,
      data: await this.kiosk.cloneCatalog(orgId, siteId, id, dto.targetSiteId),
    };
  }

  // ---- Orders (live feed / KDS / CFD) ----

  @Get('orders')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List orders (live feed), newest first' })
  @ApiResponse({ status: 200, description: 'Orders' })
  async listOrders(
    @Org() orgId: string,
    @Site() siteId: string,
    @Query() query: ListOrdersQueryDto,
  ): Promise<ApiSuccessResponse<KioskOrder[]>> {
    this.assertKioskEnabled();
    return {
      success: true,
      data: await this.kiosk.listOrders(orgId, siteId, {
        status: query.status,
        screenId: query.screenId,
      }),
    };
  }

  @Post('orders')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Submit an order (issues a now-serving number)' })
  @ApiResponse({ status: 201, description: 'Submitted' })
  @ApiResponse({ status: 400, description: 'Unknown/sold-out item or empty order' })
  @ApiResponse({ status: 404, description: 'Screen or catalog not found' })
  async submitOrder(
    @Org() orgId: string,
    @Body() dto: SubmitOrderDto,
  ): Promise<ApiSuccessResponse<KioskOrder>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.submitOrder(orgId, dto) };
  }

  @Get('orders/:id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get an order' })
  @ApiResponse({ status: 200, description: 'Order' })
  @ApiResponse({ status: 404, description: 'Not found in this organization' })
  async getOrder(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<KioskOrder>> {
    this.assertKioskEnabled();
    return { success: true, data: await this.kiosk.getOrder(orgId, siteId, id) };
  }

  @Patch('orders/:id/status')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Advance an order’s back-of-house status' })
  @ApiResponse({ status: 200, description: 'Updated' })
  @ApiResponse({ status: 400, description: 'Illegal status transition' })
  async updateOrderStatus(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateOrderStatusDto,
  ): Promise<ApiSuccessResponse<KioskOrder>> {
    this.assertKioskEnabled();
    return {
      success: true,
      data: await this.kiosk.updateOrderStatus(orgId, siteId, id, dto.status),
    };
  }

  // ---- Queue (number terminal) ----

  @Get('queue')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Now-serving board rows (feeds the queue widget)' })
  @ApiResponse({ status: 200, description: 'Queue board rows' })
  async getQueueBoard(
    @Org() orgId: string,
    @Site() siteId: string,
    @Query() query: QueueQueryDto,
  ): Promise<ApiSuccessResponse<QueueBoardRow[]>> {
    this.assertKioskEnabled();
    return {
      success: true,
      data: await this.kiosk.getQueueBoard(orgId, siteId, query.screenId),
    };
  }

  @Get('queue/tickets')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'Active queue tickets WITH ids (drives the operator KDS panel)',
  })
  @ApiResponse({ status: 200, description: 'Active tickets' })
  async listTickets(
    @Org() orgId: string,
    @Site() siteId: string,
    @Query() query: QueueQueryDto,
  ): Promise<ApiSuccessResponse<QueueTicket[]>> {
    this.assertKioskEnabled();
    return {
      success: true,
      data: await this.kiosk.listTickets(orgId, siteId, query.screenId),
    };
  }

  @Post('queue/call-next')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Call the next waiting ticket' })
  @ApiResponse({ status: 201, description: 'Called' })
  @ApiResponse({ status: 404, description: 'No waiting tickets' })
  async callNext(
    @Org() orgId: string,
    @Site() siteId: string,
    @Query() query: QueueQueryDto,
  ): Promise<ApiSuccessResponse<QueueTicket>> {
    this.assertKioskEnabled();
    return {
      success: true,
      data: await this.kiosk.callNext(orgId, siteId, query.screenId),
    };
  }

  @Patch('queue/:id/status')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Update a queue ticket (called / served / no-show)' })
  @ApiResponse({ status: 200, description: 'Updated' })
  async updateTicket(
    @Org() orgId: string,
    @Site() siteId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateQueueTicketDto,
  ): Promise<ApiSuccessResponse<QueueTicket>> {
    this.assertKioskEnabled();
    return {
      success: true,
      data: await this.kiosk.updateTicketStatus(orgId, siteId, id, dto.status),
    };
  }
}
