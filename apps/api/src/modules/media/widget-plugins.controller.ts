import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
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
import {
  OrgRole,
  type ApiSuccessResponse,
  type WidgetPlugin,
  type WidgetPluginManifest,
} from '@vewport/shared-types';
import { CheckLimit } from '../../common/decorators/check-limit.decorator';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { LimitsGuard } from '../../common/guards/limits.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { UpdateWidgetPluginDto } from './dto/update-widget-plugin.dto';
import { WidgetPluginResponseDto } from './dto/widget-plugin-response.dto';
import { WidgetPluginsService } from './services/widget-plugins.service';

const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;

/**
 * Third-party widget plugins (ADR 183). Org-PRIVATE installed plugins, ADMIN+
 * to install/change/delete (higher trust than media — a plugin ships code to
 * every screen, even though the iframe sandbox is the real containment; see
 * SECURITY.md I-36). Bundles are ingested here, NOT via the media library.
 *
 *  - GET    /v1/widget-plugins            → org plugins as WidgetPlugin[] (any role)
 *  - GET    /v1/widget-plugins/:id/manifest → the manifest (any role)
 *  - POST   /v1/widget-plugins            → install a .zip bundle, ADMIN+
 *  - PATCH  /v1/widget-plugins/:id        → enable/disable/rename, ADMIN+
 *  - DELETE /v1/widget-plugins/:id        → delete + reap objects, ADMIN+
 *
 * Class-level guards mirror MediaController (JWT + tenant + roles). Every method
 * is org-scoped via `@Org()`; the service load-by-id is (id AND orgId), so a
 * foreign id is a 404, never a cross-tenant read (Rule 6).
 */
@Controller('widget-plugins')
@ApiTags('Widget Plugins')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class WidgetPluginsController {
  constructor(private readonly plugins: WidgetPluginsService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: "List the organization's widget plugins." })
  @ApiResponse({ status: 200, description: 'Plugins returned', type: [WidgetPluginResponseDto] })
  async list(@Org() orgId: string): Promise<ApiSuccessResponse<WidgetPlugin[]>> {
    const data = await this.plugins.list(orgId);
    return { success: true, data };
  }

  @Get(':id/manifest')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a plugin manifest (for the designer config form).' })
  @ApiResponse({ status: 200, description: 'Manifest returned' })
  @ApiResponse({ status: 404, description: 'Plugin not found in this organization' })
  async manifest(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<WidgetPluginManifest>> {
    const data = await this.plugins.getManifest(orgId, id);
    return { success: true, data };
  }

  @Post()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseGuards(LimitsGuard)
  @CheckLimit('storageBytes', { incomingSizeHeader: 'content-length' })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_BUNDLE_BYTES } }),
  )
  @ApiOperation({ summary: 'Install a widget plugin from a .zip bundle (ADMIN+).' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary', description: '.zip bundle' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Plugin installed', type: WidgetPluginResponseDto })
  @ApiResponse({ status: 400, description: 'Invalid bundle / manifest' })
  @ApiResponse({ status: 403, description: 'STORAGE_QUOTA_EXCEEDED or insufficient role' })
  async install(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<ApiSuccessResponse<WidgetPlugin>> {
    const data = await this.plugins.install(orgId, user.id, file);
    return { success: true, data };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Enable/disable or rename a plugin (ADMIN+).' })
  @ApiResponse({ status: 200, description: 'Plugin updated', type: WidgetPluginResponseDto })
  @ApiResponse({ status: 404, description: 'Plugin not found in this organization' })
  async update(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateWidgetPluginDto,
  ): Promise<ApiSuccessResponse<WidgetPlugin>> {
    const data = await this.plugins.update(orgId, id, {
      name: dto.name,
      status: dto.status,
    });
    return { success: true, data };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Delete a plugin and reap its bundle objects (ADMIN+).' })
  @ApiResponse({ status: 204, description: 'Plugin deleted' })
  @ApiResponse({ status: 404, description: 'Plugin not found in this organization' })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.plugins.remove(orgId, id);
  }
}
