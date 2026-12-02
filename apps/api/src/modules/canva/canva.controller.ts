import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  OrgRole,
  type ApiSuccessResponse,
  type CanvaConnectionStatus,
  type CanvaDesignSummary,
  type CanvaImportResult,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CanvaService } from './canva.service';
import { ImportCanvaDesignDto } from './dto/import-canva-design.dto';

/**
 * P1a — Canva Connect bridge. The OAuth `connect` returns the authorize URL as
 * JSON (the browser redirects to it) and the `callback` is PUBLIC (Canva GETs
 * it with `code`+`state`; the state — not a bearer token — authenticates the
 * exchange). Every other route is tenant + role guarded. The whole module is
 * dark when Canva credentials are unset: `status.enabled` is false and the
 * write paths return a clean "not configured" 400.
 */
@Controller('canva')
@ApiTags('Canva')
export class CanvaController {
  constructor(
    private readonly canva: CanvaService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  @Get('status')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Canva integration + connection status for this org' })
  @ApiResponse({ status: 200, description: 'Connection status' })
  async status(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<CanvaConnectionStatus>> {
    return { success: true, data: await this.canva.getStatus(orgId) };
  }

  @Post('connect')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'Begin the Canva OAuth connect — returns the authorize URL to redirect to',
  })
  @ApiResponse({ status: 201, description: 'Authorize URL' })
  @ApiResponse({ status: 400, description: 'Canva not configured on this server' })
  async connect(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<{ authorizeUrl: string }>> {
    const authorizeUrl = await this.canva.buildAuthorizeUrl(orgId, user.id);
    return { success: true, data: { authorizeUrl } };
  }

  // PUBLIC — Canva redirects the browser here with code+state. The state
  // (stored in Redis at connect time) authenticates the exchange; no bearer
  // token rides a top-level browser redirect.
  @Get('callback')
  @ApiOperation({ summary: 'Canva OAuth callback (public; validated by state)' })
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const appUrl = this.config
      .get('APP_URL', { infer: true })
      .replace(/\/+$/, '');
    if (error || !code || !state) {
      res.redirect(appUrl + '/media?canva=error');
      return;
    }
    try {
      await this.canva.handleCallback(code, state);
      res.redirect(appUrl + '/media?canva=connected');
    } catch {
      res.redirect(appUrl + '/media?canva=error');
    }
  }

  @Get('designs')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: "List the connected Canva account's designs" })
  @ApiResponse({ status: 200, description: 'Designs' })
  @ApiResponse({ status: 409, description: 'Canva not connected for this org' })
  async designs(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<CanvaDesignSummary[]>> {
    return { success: true, data: await this.canva.listDesigns(orgId) };
  }

  @Post('designs/:designId/import')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary: 'Import (or re-import) a Canva design into the media library as an image',
  })
  @ApiResponse({ status: 201, description: 'Imported; re-import updates in place' })
  @ApiResponse({ status: 409, description: 'Canva not connected for this org' })
  async importDesign(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('designId') designId: string,
    @Body() dto: ImportCanvaDesignDto,
  ): Promise<ApiSuccessResponse<CanvaImportResult>> {
    const result = await this.canva.importDesign(
      orgId,
      user.id,
      designId,
      dto.name,
    );
    return { success: true, data: result };
  }
}
