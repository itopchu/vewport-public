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
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { type ApiSuccessResponse, OrgRole, type OrgFont } from '@vewport/shared-types';
import { CheckLimit } from '../../common/decorators/check-limit.decorator';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { LimitsGuard } from '../../common/guards/limits.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { AddFontDto } from './dto/add-font.dto';
import { OrgFontResponseDto } from './dto/org-font-response.dto';
import { FontsService } from './services/fonts.service';

const MAX_FONT_BYTES = 20 * 1024 * 1024;

/**
 * Org brand fonts (ADR 179). Fonts are FONT-type media, but they get their OWN
 * settings surface (not the media library) — this controller is that surface.
 *
 *  - GET    /v1/fonts      → the org's fonts as OrgFont[] (READY only)
 *  - POST   /v1/fonts      → add a font (multipart: file + family), EDITOR+
 *  - DELETE /v1/fonts/:id  → remove a font, EDITOR+
 *
 * Class-level guards mirror MediaController (JWT + tenant + roles). Every method
 * is org-scoped via the `@Org()` decorator; the service adds no per-uploader
 * filter (brand fonts are shared org assets).
 */
@Controller('fonts')
@ApiTags('Fonts')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class FontsController {
  constructor(private readonly fonts: FontsService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      "List the active organization's brand fonts (READY only) as OrgFont[].",
  })
  @ApiResponse({ status: 200, description: 'Fonts returned', type: [OrgFontResponseDto] })
  async list(@Org() orgId: string): Promise<ApiSuccessResponse<OrgFont[]>> {
    const data = await this.fonts.listOrgFonts(orgId);
    return { success: true, data };
  }

  @Post()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseGuards(LimitsGuard)
  @CheckLimit('storageBytes', { incomingSizeHeader: 'content-length' })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FONT_BYTES } }),
  )
  @ApiOperation({ summary: 'Add a brand font (woff2/woff/ttf/otf)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'family'],
      properties: {
        file: { type: 'string', format: 'binary' },
        family: { type: 'string', description: 'CSS/display family name' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Font added' })
  @ApiResponse({ status: 400, description: 'MEDIA_INVALID_FONT or invalid family' })
  @ApiResponse({ status: 403, description: 'STORAGE_QUOTA_EXCEEDED' })
  async add(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: AddFontDto,
  ): Promise<ApiSuccessResponse<OrgFont>> {
    const data = await this.fonts.addFont(orgId, user.id, file, dto.family);
    return { success: true, data };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Delete a brand font' })
  @ApiResponse({ status: 204, description: 'Font deleted' })
  @ApiResponse({ status: 400, description: 'Asset is not a font' })
  @ApiResponse({ status: 404, description: 'Font not found in this organization' })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.fonts.deleteFont(orgId, id);
  }
}
