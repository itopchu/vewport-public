import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrgRole, SystemRole, type ApiSuccessResponse } from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CurrentScreen } from '../player-api/decorators/current-screen.decorator';
import { ScreenTokenGuard } from '../player-api/guards/screen-token.guard';
import { Screen } from '../screens/entities/screen.entity';
import { ScreensService } from '../screens/screens.service';
import { CreateScreenDiagnosticDto } from './dto/create-screen-diagnostic.dto';
import { ScreenDiagnosticResponseDto } from './dto/screen-diagnostic-response.dto';
import { ScreenDiagnosticsService } from './screen-diagnostics.service';

interface DiagnosticAck {
  accepted: true;
}

/**
 * Player crash-diagnostics surface, mounted under `/v1/screens`.
 *
 * Two endpoints with deliberately different auth, mirroring the analytics
 * module's mixed-auth controller:
 *
 *   - `POST :id/diagnostics` — written by the PLAYER. Authenticated by the
 *     opaque screen token via {@link ScreenTokenGuard}; the org + screen
 *     come from the token binding, not the URL/body.
 *   - `GET  :id/diagnostics` — read by the DASHBOARD. Authenticated by a
 *     user JWT + tenant guard, exactly like the other dashboard screen
 *     read endpoints.
 *
 * The `:id` path param on the POST is accepted for routing/clarity but is
 * NOT trusted: the persisted screen is always the token-bound one. A
 * mismatch is rejected so a compromised player can't write to another
 * screen's trail.
 */
@Controller('screens')
@ApiTags('Screen Diagnostics')
export class ScreenDiagnosticsController {
  constructor(
    private readonly diagnostics: ScreenDiagnosticsService,
    private readonly screens: ScreensService,
  ) {}

  @Post(':id/diagnostics')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(ScreenTokenGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Report a structured player crash/recovery diagnostic. Authenticated by the screen token.',
  })
  @ApiResponse({ status: 202, description: 'Diagnostic accepted' })
  @ApiResponse({ status: 400, description: 'Diagnostic screen id mismatch' })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  async report(
    @CurrentScreen() screen: Screen,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateScreenDiagnosticDto,
  ): Promise<ApiSuccessResponse<DiagnosticAck>> {
    if (id !== screen.id) {
      // The URL targets a different screen than the token authenticates.
      throw new BadRequestException(
        'Diagnostic screen id does not match the authenticated screen',
      );
    }
    await this.diagnostics.record(screen.organizationId, screen.id, dto);
    return { success: true, data: { accepted: true } };
  }

  @Get(':id/diagnostics')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'List the most recent diagnostics for a screen (newest first).',
  })
  @ApiResponse({
    status: 200,
    description: 'Diagnostics returned',
    type: [ScreenDiagnosticResponseDto],
  })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async list(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<ScreenDiagnosticResponseDto[]>> {
    // Verify the screen exists in this org before touching the diagnostics
    // table — throws NotFoundException for a cross-tenant / missing id. Pass the
    // per-client ownership scope (as every sibling screen read does) so the
    // diagnostics read honours claim ownership, not just org membership.
    await this.screens.findOne(orgId, id, {
      userId: user.id,
      isSuperAdmin: user.systemRole === SystemRole.SUPER_ADMIN,
    });
    const rows = await this.diagnostics.listForScreen(orgId, id);
    return {
      success: true,
      data: rows.map((row) => ScreenDiagnosticResponseDto.from(row)),
    };
  }
}
