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
  OrgRole,
  SystemRole,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CreateVideoWallDto } from './dto/create-video-wall.dto';
import { UploadVideoWallThumbnailDto } from './dto/upload-video-wall-thumbnail.dto';
import { VideoWallQueryDto } from './dto/video-wall-query.dto';
import { VideoWallResponseDto } from './dto/video-wall-response.dto';
import { UpdateVideoWallDto } from './dto/update-video-wall.dto';
import { VideoWallsService, type VideoWallOwnershipScope } from './video-walls.service';

/** `GET /v1/video-walls` envelope — one page of video walls plus the keyset cursor. */
export interface VideoWallsListEnvelope {
  data: VideoWallResponseDto[];
  nextCursor: string | null;
}

/**
 * CRUD surface for an organization's spatial video walls.
 *
 * The global `v1` prefix is applied app-wide, so `@Controller('video-walls')`
 * serves `/v1/video-walls` — exactly how {@link DesignsController} mounts at
 * `/v1/designs`. Every route is org-scoped via {@link TenantGuard} and
 * role-gated via {@link RolesGuard}: VIEWER+ may read, EDITOR+ may
 * create/update, OWNER/ADMIN may delete — mirroring the designs surface.
 *
 * A wall's physical panels are first-class TILES, served by the sibling
 * {@link VideoWallTilesController} under `/v1/video-walls/:wallId/tiles` —
 * this controller only carries the wall itself (canvas, zones, elements)
 * plus the per-wall `tileCount` on every response.
 */
@Controller('video-walls')
@ApiTags('VideoWalls')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class VideoWallsController {
  constructor(private readonly videoWalls: VideoWallsService) {}

  /**
   * Build the per-client ownership scope from a `CurrentUser`.
   * SUPER_ADMIN bypasses the creator filter so the platform owner can
   * see every client's video wall (regulatory requirement, mirrors the
   * Phase 4a media module).
   */
  private ownershipFor(user: AuthenticatedUser): VideoWallOwnershipScope {
    return {
      userId: user.id,
      isSuperAdmin: user.systemRole === SystemRole.SUPER_ADMIN,
    };
  }

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List video walls (keyset paged)' })
  @ApiResponse({ status: 200, description: 'VideoWalls returned' })
  async list(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: VideoWallQueryDto,
  ): Promise<ApiSuccessResponse<VideoWallsListEnvelope>> {
    const page = await this.videoWalls.findAll(orgId, query, this.ownershipFor(user));
    // One grouped count for the whole page — never a per-wall query.
    const tileCounts = await this.videoWalls.countTilesByWall(
      orgId,
      page.data.map((l) => l.id),
    );
    return {
      success: true,
      data: {
        data: page.data.map((l) =>
          VideoWallResponseDto.from(l, tileCounts.get(l.id) ?? 0),
        ),
        nextCursor: page.nextCursor,
      },
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a new video wall' })
  @ApiResponse({ status: 201, description: 'VideoWall created', type: VideoWallResponseDto })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateVideoWallDto,
  ): Promise<ApiSuccessResponse<VideoWallResponseDto>> {
    const videoWall = await this.videoWalls.create(
      orgId,
      user.id,
      dto,
      this.ownershipFor(user),
    );
    // A freshly created wall cannot have tiles yet.
    return { success: true, data: VideoWallResponseDto.from(videoWall, 0) };
  }

  @Get(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a single video wall' })
  @ApiResponse({ status: 200, description: 'VideoWall returned', type: VideoWallResponseDto })
  @ApiResponse({ status: 404, description: 'VideoWall not found' })
  async findOne(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<VideoWallResponseDto>> {
    const videoWall = await this.videoWalls.findOne(orgId, id, this.ownershipFor(user));
    const tileCounts = await this.videoWalls.countTilesByWall(orgId, [id]);
    return {
      success: true,
      data: VideoWallResponseDto.from(videoWall, tileCounts.get(id) ?? 0),
    };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Update a video wall. Supplied zones / elements arrays replace the persisted collection wholesale.',
  })
  @ApiResponse({ status: 200, description: 'VideoWall updated', type: VideoWallResponseDto })
  @ApiResponse({ status: 404, description: 'VideoWall not found' })
  async update(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateVideoWallDto,
  ): Promise<ApiSuccessResponse<VideoWallResponseDto>> {
    const videoWall = await this.videoWalls.update(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    const tileCounts = await this.videoWalls.countTilesByWall(orgId, [id]);
    return {
      success: true,
      data: VideoWallResponseDto.from(videoWall, tileCounts.get(id) ?? 0),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Delete a video wall' })
  @ApiResponse({ status: 204, description: 'VideoWall deleted' })
  @ApiResponse({ status: 404, description: 'VideoWall not found' })
  async remove(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.videoWalls.remove(orgId, id, this.ownershipFor(user));
  }

  // ---- Thumbnail ----

  @Post(':id/thumbnail')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Enqueue a thumbnail-generation job. Body is base64 PNG bytes captured from the video-wall canvas.',
  })
  @ApiResponse({ status: 202, description: 'Job enqueued' })
  @ApiResponse({ status: 404, description: 'Video wall not found' })
  async uploadThumbnail(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UploadVideoWallThumbnailDto,
  ): Promise<ApiSuccessResponse<{ accepted: true }>> {
    await this.videoWalls.enqueueThumbnail(
      orgId,
      id,
      dto.pngBytesBase64,
      this.ownershipFor(user),
    );
    return { success: true, data: { accepted: true } };
  }
}
