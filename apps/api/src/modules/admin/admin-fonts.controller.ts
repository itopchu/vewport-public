import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type { ApiSuccessResponse } from '@vewport/shared-types';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CfAccessGuard } from '../admin-auth/guards/cf-access.guard';
import { AdminProxyGuard } from '../admin-auth/guards/admin-proxy.guard';
import { RequireActivatedTotpGuard } from '../admin-auth/guards/require-activated-totp.guard';
import { CurrentAdmin } from '../admin-auth/decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from '../admin-auth/types/authenticated-admin';
import { resolveClientIp } from '../../common/util/client-ip';
import { AdminFontsService, type AdminFontsActor } from './admin-fonts.service';
import type { AdminGlobalFontRow } from './types/admin-content-rows';
import { PromoteFontDto } from './dto/promote-font.dto';

/**
 * Platform-admin GLOBAL FONTS (ADR 185). A SUPER_ADMIN promotes an org's
 * uploaded font to global (available to every org's designer + player) and
 * demotes it back. Same admin guard stack + activated-TOTP requirement as the
 * other privileged content controllers; every mutation is platform-audited by
 * {@link AdminFontsService}. Writing `is_global` is reachable ONLY here — no org
 * endpoint can promote/demote (SECURITY.md I-37).
 */
@Controller('admin')
@ApiTags('Admin')
@UseGuards(AdminProxyGuard, CfAccessGuard, AdminAuthGuard, RequireActivatedTotpGuard)
export class AdminFontsController {
  constructor(private readonly fonts: AdminFontsService) {}

  private toActor(actor: AuthenticatedAdmin, req: Request): AdminFontsActor {
    return { userId: actor.id, email: actor.email, ip: resolveClientIp(req) };
  }

  @Get('fonts/global')
  @ApiBearerAuth('admin')
  @ApiOperation({ summary: 'List every global (platform-promoted) font' })
  @ApiResponse({ status: 200, description: 'Global fonts, newest first' })
  async listGlobal(): Promise<ApiSuccessResponse<AdminGlobalFontRow[]>> {
    return { success: true, data: await this.fonts.listGlobal() };
  }

  @Post('fonts/promote')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('admin')
  @ApiOperation({
    summary:
      "Promote an org's uploaded font to global — it becomes available to every org's designer and player",
  })
  @ApiResponse({ status: 200, description: 'The promoted global font' })
  async promote(
    @Body() dto: PromoteFontDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminGlobalFontRow>> {
    const row = await this.fonts.promote(dto.assetId, this.toActor(actor, req));
    return { success: true, data: row };
  }

  @Delete('fonts/:id/global')
  @ApiBearerAuth('admin')
  @ApiOperation({
    summary: 'Demote a global font back to its source org (removes it from every other org)',
  })
  @ApiResponse({ status: 200, description: 'Demoted — the refreshed global-font list' })
  async demote(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminGlobalFontRow[]>> {
    // Return the refreshed list (200 with a body) rather than 204 — the admin
    // gateway + `apiDelete` parse every response as JSON, so a No-Content reply
    // would surface as a client-side 500 (there is no other 204 admin route).
    await this.fonts.demote(id, this.toActor(actor, req));
    return { success: true, data: await this.fonts.listGlobal() };
  }
}
