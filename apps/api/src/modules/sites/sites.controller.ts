import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { type ApiSuccessResponse, OrgRole } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateSiteDto } from './dto/create-site.dto';
import { SiteResponseDto } from './dto/site-response.dto';
import { UpdateSiteDto } from './dto/update-site.dto';
import { SitesService } from './sites.service';

/**
 * Sites (locations) CRUD — an ORG-level surface (managing the org's sites), so
 * it is org-scoped (`@Org()`) and NOT behind SiteGuard. Site-scoped feature
 * routes (kiosk, screens, …) are what carry `X-Site-Id` + SiteGuard.
 *
 * Sites exist ONLY to scope the interactive-kiosk layer (signage is org-wide),
 * so while kiosk is PARKED for launch (ADR 160) the four MUTATION routes are
 * gated behind `KIOSK_ENABLED` via {@link assertKioskEnabled} (404 when off).
 * `GET /sites` stays live: stale web clients and AddScreenModal read it and
 * must keep degrading gracefully against the default site.
 */
@Controller('sites')
@ApiTags('Sites')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({ name: 'X-Org-Id', required: false })
export class SitesController {
  constructor(
    private readonly sites: SitesService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * Flag gate: throws a 404 unless `KIOSK_ENABLED` is on. Applied to the
   * mutation routes only — see the class doc for why `GET /sites` stays live.
   */
  private assertKioskEnabled(): void {
    if (!this.config.get('KIOSK_ENABLED', { infer: true })) {
      throw new NotFoundException('Not found');
    }
  }

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: "List the active organization's sites (default first)" })
  @ApiResponse({ status: 200, description: 'Sites returned', type: [SiteResponseDto] })
  async list(@Org() orgId: string): Promise<ApiSuccessResponse<SiteResponseDto[]>> {
    const sites = await this.sites.list(orgId);
    return { success: true, data: sites.map((s) => this.sites.toResponse(s)) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Create a new site (OWNER/ADMIN)' })
  @ApiResponse({ status: 201, description: 'Site created', type: SiteResponseDto })
  @ApiResponse({ status: 403, description: 'Caller is not OWNER/ADMIN' })
  async create(
    @Org() orgId: string,
    @Body() dto: CreateSiteDto,
  ): Promise<ApiSuccessResponse<SiteResponseDto>> {
    this.assertKioskEnabled();
    const site = await this.sites.create(orgId, dto);
    return { success: true, data: this.sites.toResponse(site) };
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Update a site (OWNER/ADMIN)' })
  @ApiResponse({ status: 200, description: 'Site updated', type: SiteResponseDto })
  @ApiResponse({ status: 404, description: 'Site not found in this organization' })
  async update(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSiteDto,
  ): Promise<ApiSuccessResponse<SiteResponseDto>> {
    this.assertKioskEnabled();
    const hasName = Object.prototype.hasOwnProperty.call(dto, 'name');
    const hasTimezone = Object.prototype.hasOwnProperty.call(dto, 'timezone');
    const hasMetadata = Object.prototype.hasOwnProperty.call(dto, 'metadata');
    if (!hasName && !hasTimezone && !hasMetadata) {
      throw new BadRequestException(
        'Request body must include at least one of name, timezone, or metadata',
      );
    }
    const site = await this.sites.update(orgId, id, dto);
    return { success: true, data: this.sites.toResponse(site) };
  }

  @Post(':id/make-default')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: "Make this site the organization's default (OWNER/ADMIN)" })
  @ApiResponse({ status: 200, description: 'Default site updated', type: SiteResponseDto })
  @ApiResponse({ status: 404, description: 'Site not found in this organization' })
  async makeDefault(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<SiteResponseDto>> {
    this.assertKioskEnabled();
    const site = await this.sites.setDefault(orgId, id);
    return { success: true, data: this.sites.toResponse(site) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Delete a site (OWNER/ADMIN). Refused for the default site or a site that still owns screens.',
  })
  @ApiResponse({ status: 204, description: 'Site deleted' })
  @ApiResponse({ status: 404, description: 'Site not found in this organization' })
  @ApiResponse({ status: 409, description: 'Site is the default or still owns screens' })
  async remove(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    this.assertKioskEnabled();
    await this.sites.remove(orgId, id);
  }
}
