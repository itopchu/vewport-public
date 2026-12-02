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
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  type BulkResult,
  OrgRole,
  SystemRole,
} from '@vewport/shared-types';
import { CheckLimit } from '../../common/decorators/check-limit.decorator';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { LimitsGuard } from '../../common/guards/limits.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { BulkDesignsDto } from './dto/bulk-designs.dto';
import { CreateDesignDto } from './dto/create-design.dto';
import { DesignResponseDto } from './dto/design-response.dto';
import { DesignVersionResponseDto } from './dto/design-version-response.dto';
import { DuplicateDesignDto } from './dto/duplicate-design.dto';
import { ListDesignsQueryDto } from './dto/list-designs-query.dto';
import { SaveCanvasDto } from './dto/save-canvas.dto';
import { SaveVersionDto } from './dto/save-version.dto';
import { UpdateDesignDto } from './dto/update-design.dto';
import { UploadThumbnailDto } from './dto/upload-thumbnail.dto';
import { DesignsService, type DesignOwnershipScope } from './designs.service';

export interface DesignsListEnvelope {
  data: DesignResponseDto[];
  nextCursor: string | null;
}

@Controller('designs')
@ApiTags('Designs')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class DesignsController {
  constructor(private readonly designs: DesignsService) {}

  /**
   * Build the per-client ownership scope from a `CurrentUser`.
   * SUPER_ADMIN bypasses the creator filter so the platform owner can
   * see every client's design (regulatory requirement, mirrors the
   * Phase 4a media module).
   */
  private ownershipFor(user: AuthenticatedUser): DesignOwnershipScope {
    return {
      userId: user.id,
      isSuperAdmin: user.systemRole === SystemRole.SUPER_ADMIN,
    };
  }

  @Get()
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'List designs (keyset paged). Accepts either JWT bearer or X-API-Key.',
  })
  @ApiResponse({ status: 200, description: 'Designs returned' })
  async list(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListDesignsQueryDto,
  ): Promise<ApiSuccessResponse<DesignsListEnvelope>> {
    const page = await this.designs.findAll(orgId, query, this.ownershipFor(user));
    return {
      success: true,
      data: {
        data: page.data.map((d) => DesignResponseDto.fromSummary(d)),
        nextCursor: page.nextCursor,
      },
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @UseGuards(LimitsGuard)
  @CheckLimit('designs')
  @ApiOperation({ summary: 'Create a new design with an empty canvas' })
  @ApiResponse({ status: 201, description: 'Design created' })
  @ApiResponse({
    status: 403,
    description:
      'Plan design limit reached — response carries PLAN_LIMIT_EXCEEDED payload',
  })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDesignDto,
  ): Promise<ApiSuccessResponse<DesignResponseDto>> {
    const design = await this.designs.create(orgId, user.id, dto);
    return { success: true, data: DesignResponseDto.fromSummary(design) };
  }

  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'Apply a bulk action (publish / delete) to a batch of designs',
  })
  @ApiResponse({
    status: 200,
    description:
      'Bulk action processed — body carries per-id success/failure; some ids may have failed',
  })
  async bulk(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BulkDesignsDto,
  ): Promise<ApiSuccessResponse<BulkResult>> {
    const result = await this.designs.bulkAction(
      orgId,
      user.id,
      dto.ids,
      dto.action,
      this.ownershipFor(user),
    );
    return { success: true, data: result };
  }

  @Get(':id')
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Get a single design including canvas data. Accepts either JWT bearer or X-API-Key.',
  })
  @ApiResponse({ status: 200, description: 'Design returned', type: DesignResponseDto })
  @ApiResponse({ status: 404, description: 'Design not found' })
  async findOne(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<DesignResponseDto>> {
    const design = await this.designs.findOne(orgId, id, this.ownershipFor(user));
    return { success: true, data: DesignResponseDto.from(design) };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Update design metadata (name, description, tags)' })
  @ApiResponse({ status: 200, description: 'Design updated', type: DesignResponseDto })
  @ApiResponse({ status: 404, description: 'Design not found' })
  async update(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateDesignDto,
  ): Promise<ApiSuccessResponse<DesignResponseDto>> {
    const design = await this.designs.update(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: DesignResponseDto.fromSummary(design) };
  }

  @Put(':id/canvas')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Replace canvas + animation payload; bumps currentVersion. Optimistic concurrency via expectedVersion.',
  })
  @ApiResponse({ status: 200, description: 'Canvas saved', type: DesignResponseDto })
  @ApiResponse({
    status: 409,
    description:
      'Version mismatch — body contains `{ latestVersion, latestCanvasData, latestAnimationData }`',
  })
  async saveCanvas(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SaveCanvasDto,
  ): Promise<ApiSuccessResponse<DesignResponseDto>> {
    const design = await this.designs.saveCanvas(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: DesignResponseDto.fromSummary(design) };
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Publish design (status → published + create version)' })
  @ApiResponse({ status: 200, description: 'Design published', type: DesignResponseDto })
  async publish(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SaveVersionDto,
  ): Promise<ApiSuccessResponse<DesignResponseDto>> {
    const design = await this.designs.publish(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: DesignResponseDto.fromSummary(design) };
  }

  @Post(':id/versions')
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Save an explicit version from current live canvas state' })
  @ApiResponse({ status: 201, description: 'Version saved', type: DesignVersionResponseDto })
  async saveVersion(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SaveVersionDto,
  ): Promise<ApiSuccessResponse<DesignVersionResponseDto>> {
    const version = await this.designs.saveVersion(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: DesignVersionResponseDto.from(version) };
  }

  @Get(':id/versions')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List all versions for a design (newest first)' })
  @ApiResponse({ status: 200, description: 'Versions returned' })
  async listVersions(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<DesignVersionResponseDto[]>> {
    const versions = await this.designs.listVersions(orgId, id, this.ownershipFor(user));
    return {
      success: true,
      data: versions.map((v) => DesignVersionResponseDto.fromSummary(v)),
    };
  }

  @Post(':id/versions/:versionId/restore')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Snapshot current canvas as a new version, then overwrite live state with the target version',
  })
  @ApiResponse({ status: 200, description: 'Restored', type: DesignResponseDto })
  @ApiResponse({ status: 404, description: 'Target version not found for this design' })
  async restoreVersion(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
  ): Promise<ApiSuccessResponse<DesignResponseDto>> {
    const design = await this.designs.restoreVersion(
      orgId,
      user.id,
      id,
      versionId,
      this.ownershipFor(user),
    );
    return { success: true, data: DesignResponseDto.from(design) };
  }

  @Post(':id/duplicate')
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @UseGuards(LimitsGuard)
  @CheckLimit('designs')
  @ApiOperation({ summary: 'Duplicate a design' })
  @ApiResponse({ status: 201, description: 'Duplicate created', type: DesignResponseDto })
  @ApiResponse({
    status: 403,
    description:
      'Plan design limit reached — response carries PLAN_LIMIT_EXCEEDED payload',
  })
  async duplicate(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: DuplicateDesignDto,
  ): Promise<ApiSuccessResponse<DesignResponseDto>> {
    const design = await this.designs.duplicate(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: DesignResponseDto.fromSummary(design) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Delete a design and all its versions' })
  @ApiResponse({ status: 204, description: 'Design deleted' })
  async remove(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.designs.remove(orgId, id, this.ownershipFor(user));
  }

  @Post(':id/thumbnail')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Enqueue a thumbnail-generation job. Body is base64 PNG bytes from the client.',
  })
  @ApiResponse({ status: 202, description: 'Job enqueued' })
  async uploadThumbnail(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UploadThumbnailDto,
  ): Promise<ApiSuccessResponse<{ accepted: true }>> {
    await this.designs.enqueueThumbnail(
      orgId,
      id,
      dto.pngBytesBase64,
      this.ownershipFor(user),
    );
    return { success: true, data: { accepted: true } };
  }
}
