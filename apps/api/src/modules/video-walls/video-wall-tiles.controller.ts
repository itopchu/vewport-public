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
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { type ApiSuccessResponse, OrgRole } from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CreateVideoWallTileDto } from './dto/create-video-wall-tile.dto';
import { UpdateVideoWallTileDto } from './dto/update-video-wall-tile.dto';
import { VideoWallTileResponseDto } from './dto/video-wall-tile-response.dto';
import { TilePairingCodeResponseDto } from './dto/tile-pairing-code-response.dto';
import { VideoWallTilesService } from './video-wall-tiles.service';

/**
 * Wall-native tile CRUD — the video-wall "full fork".
 *
 * Mounts under `/v1/video-walls/:wallId/tiles` (the global `v1` prefix is
 * applied app-wide). Org-scoped via {@link TenantGuard}, role-gated via
 * {@link RolesGuard}: VIEWER+ read, EDITOR+ mutate — mirroring
 * {@link VideoWallsController}.
 *
 * Since the P7 cutover, tiles are the ONLY way a wall reaches a physical
 * panel, so this surface is always live (the pre-cutover `VIDEOWALL_TILES`
 * dark gate was removed with the legacy screen-binding model). Responses go
 * through {@link VideoWallTileResponseDto}, which never leaks a tile's device
 * token hash / owning user id.
 */
@Controller('video-walls/:wallId/tiles')
@ApiTags('VideoWallTiles')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class VideoWallTilesController {
  constructor(private readonly tiles: VideoWallTilesService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List the tiles of a video wall' })
  @ApiResponse({ status: 200, description: 'Tiles returned' })
  @ApiResponse({ status: 404, description: 'Video wall not found' })
  async list(
    @Org() orgId: string,
    @Param('wallId', new ParseUUIDPipe()) wallId: string,
  ): Promise<ApiSuccessResponse<VideoWallTileResponseDto[]>> {
    const tiles = await this.tiles.listTiles(orgId, wallId);
    return { success: true, data: tiles.map((t) => VideoWallTileResponseDto.from(t)) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary: 'Create a wall-native tile (asks only for a name + aspect ratio)',
  })
  @ApiResponse({ status: 201, description: 'Tile created', type: VideoWallTileResponseDto })
  @ApiResponse({ status: 404, description: 'Video wall not found' })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('wallId', new ParseUUIDPipe()) wallId: string,
    @Body() dto: CreateVideoWallTileDto,
  ): Promise<ApiSuccessResponse<VideoWallTileResponseDto>> {
    const tile = await this.tiles.createTile(orgId, user.id, wallId, dto);
    return { success: true, data: VideoWallTileResponseDto.from(tile) };
  }

  @Get(':tileId')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a single tile of a video wall' })
  @ApiResponse({ status: 200, description: 'Tile returned', type: VideoWallTileResponseDto })
  @ApiResponse({ status: 404, description: 'Video wall or tile not found' })
  async findOne(
    @Org() orgId: string,
    @Param('wallId', new ParseUUIDPipe()) wallId: string,
    @Param('tileId', new ParseUUIDPipe()) tileId: string,
  ): Promise<ApiSuccessResponse<VideoWallTileResponseDto>> {
    const tile = await this.tiles.getTile(orgId, wallId, tileId);
    return { success: true, data: VideoWallTileResponseDto.from(tile) };
  }

  @Patch(':tileId')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Update a tile. Changing the aspect ratio recomputes the native resolution; org/wall ids are immutable.',
  })
  @ApiResponse({ status: 200, description: 'Tile updated', type: VideoWallTileResponseDto })
  @ApiResponse({ status: 404, description: 'Video wall or tile not found' })
  async update(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('wallId', new ParseUUIDPipe()) wallId: string,
    @Param('tileId', new ParseUUIDPipe()) tileId: string,
    @Body() dto: UpdateVideoWallTileDto,
  ): Promise<ApiSuccessResponse<VideoWallTileResponseDto>> {
    const tile = await this.tiles.updateTile(orgId, user.id, wallId, tileId, dto);
    return { success: true, data: VideoWallTileResponseDto.from(tile) };
  }

  @Delete(':tileId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Delete a tile of a video wall' })
  @ApiResponse({ status: 204, description: 'Tile deleted' })
  @ApiResponse({ status: 404, description: 'Video wall or tile not found' })
  async remove(
    @Org() orgId: string,
    @Param('wallId', new ParseUUIDPipe()) wallId: string,
    @Param('tileId', new ParseUUIDPipe()) tileId: string,
  ): Promise<void> {
    await this.tiles.removeTile(orgId, wallId, tileId);
  }

  /**
   * Issue a wall-native tile pairing code (full fork Phase 3). The operator
   * shows the returned code; the device enters it at `POST /v1/player/pair`,
   * which resolves it to this tile and mints the tile's device token. EDITOR+
   * (mints a claimable device), mirroring the screen pairing-code roles.
   */
  @Post(':tileId/pair-code')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary: 'Issue a pairing code for a wall tile (operator shows it; device enters it)',
  })
  @ApiResponse({ status: 200, description: 'Pairing code issued', type: TilePairingCodeResponseDto })
  @ApiResponse({ status: 404, description: 'Video wall or tile not found' })
  async issuePairCode(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('wallId', new ParseUUIDPipe()) wallId: string,
    @Param('tileId', new ParseUUIDPipe()) tileId: string,
  ): Promise<ApiSuccessResponse<TilePairingCodeResponseDto>> {
    const issued = await this.tiles.issueTilePairingCode(
      orgId,
      wallId,
      tileId,
      user.id,
    );
    return {
      success: true,
      data: { code: issued.code, expiresAt: issued.expiresAt.toISOString() },
    };
  }
}
