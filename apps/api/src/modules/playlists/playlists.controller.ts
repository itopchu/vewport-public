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
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  type BulkResult,
  OrgRole,
  type Playlist as PlaylistDTO,
  type PlaylistItem as PlaylistItemDTO,
  type PlaylistWithItems,
  type ResolvedPlaylist,
  SystemRole,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { AddPlaylistItemDto } from './dto/add-item.dto';
import { BulkPlaylistsDto } from './dto/bulk-playlists.dto';
import { CreatePlaylistDto } from './dto/create-playlist.dto';
import { ListPlaylistsQueryDto } from './dto/list-playlists-query.dto';
import {
  toPlaylistItemResponse,
  toPlaylistResponse,
  toPlaylistWithItemsResponse,
} from './dto/playlist-response.dto';
import { ReorderPlaylistItemsDto } from './dto/reorder-items.dto';
import { UpdatePlaylistDto } from './dto/update-playlist.dto';
import { UpdatePlaylistItemDto } from './dto/update-item.dto';
import { PlaylistsService, type PlaylistOwnershipScope } from './playlists.service';
import { PlayerPayloadSigner } from '../media/services/player-payload-signer.service';

/**
 * TTL for media URLs signed into the dashboard's in-portal preview payload.
 * Shorter than the player's 12h because an editor session is interactive and
 * the resolved query refetches on every edit, so 1h amply covers a continuous
 * preview without minting long-lived URLs.
 */
const DASHBOARD_PREVIEW_SIGN_TTL_SECONDS = 60 * 60;

@Controller('playlists')
@ApiTags('Playlists')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class PlaylistsController {
  constructor(
    private readonly playlists: PlaylistsService,
    private readonly payloadSigner: PlayerPayloadSigner,
  ) {}

  /**
   * Build the per-client ownership scope from a `CurrentUser`.
   * SUPER_ADMIN bypasses the creator filter so the platform owner can
   * see every client's playlist (regulatory requirement, mirrors the
   * Phase 4a media module).
   */
  private ownershipFor(user: AuthenticatedUser): PlaylistOwnershipScope {
    return {
      userId: user.id,
      isSuperAdmin: user.systemRole === SystemRole.SUPER_ADMIN,
    };
  }

  @Post()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a playlist' })
  @ApiResponse({ status: 201, description: 'Playlist created' })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePlaylistDto,
  ): Promise<ApiSuccessResponse<PlaylistDTO>> {
    const entity = await this.playlists.create(orgId, user.id, dto);
    return { success: true, data: toPlaylistResponse(entity) };
  }

  @Get()
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'List playlists (keyset paged). Accepts either JWT bearer or X-API-Key.',
  })
  async list(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListPlaylistsQueryDto,
  ): Promise<
    ApiSuccessResponse<{
      data: PlaylistDTO[];
      meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
    }>
  > {
    const page = await this.playlists.findAll(orgId, query, this.ownershipFor(user));
    return {
      success: true,
      data: {
        data: page.data.map(toPlaylistResponse),
        meta: {
          nextCursor: page.nextCursor,
          hasMore: page.nextCursor !== null,
          pageSize: query.pageSize,
        },
      },
    };
  }

  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'Apply a bulk action (delete) to a batch of playlists',
  })
  @ApiResponse({
    status: 200,
    description:
      'Bulk action processed — body carries per-id success/failure; some ids may have failed',
  })
  async bulk(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BulkPlaylistsDto,
  ): Promise<ApiSuccessResponse<BulkResult>> {
    const result = await this.playlists.bulkAction(
      orgId,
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
    summary: 'Get a playlist with its items. Accepts either JWT bearer or X-API-Key.',
  })
  async findOne(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<PlaylistWithItems>> {
    const { playlist, items } = await this.playlists.findOneWithItems(
      orgId,
      id,
      this.ownershipFor(user),
    );
    return {
      success: true,
      data: toPlaylistWithItemsResponse(playlist, items),
    };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Rename a playlist or update its defaults' })
  async update(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdatePlaylistDto,
  ): Promise<ApiSuccessResponse<PlaylistDTO>> {
    const entity = await this.playlists.update(orgId, id, dto, this.ownershipFor(user));
    return { success: true, data: toPlaylistResponse(entity) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Delete a playlist; referencing screens auto-null the FK' })
  async remove(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.playlists.remove(orgId, id, this.ownershipFor(user));
  }

  @Post(':id/items')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Append a design to the playlist' })
  async addItem(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AddPlaylistItemDto,
  ): Promise<ApiSuccessResponse<PlaylistItemDTO>> {
    const entity = await this.playlists.addItem(orgId, id, dto, this.ownershipFor(user));
    return { success: true, data: toPlaylistItemResponse(entity) };
  }

  @Patch(':id/items/:itemId')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Patch a playlist item (duration / transition)' })
  async updateItem(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() dto: UpdatePlaylistItemDto,
  ): Promise<ApiSuccessResponse<PlaylistItemDTO>> {
    const entity = await this.playlists.updateItem(orgId, id, itemId, dto, this.ownershipFor(user));
    return { success: true, data: toPlaylistItemResponse(entity) };
  }

  @Delete(':id/items/:itemId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Remove an item from the playlist' })
  async removeItem(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
  ): Promise<void> {
    await this.playlists.removeItem(orgId, id, itemId, this.ownershipFor(user));
  }

  @Put(':id/items/reorder')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Reorder playlist items (full list, not partial)' })
  async reorder(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReorderPlaylistItemsDto,
  ): Promise<ApiSuccessResponse<PlaylistItemDTO[]>> {
    const items = await this.playlists.reorderItems(orgId, id, dto, this.ownershipFor(user));
    return { success: true, data: items.map(toPlaylistItemResponse) };
  }

  @Get(':id/resolved')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Return the playlist in the shape the player receives it (designs inlined, durations + transitions resolved). Used by the in-portal preview.',
  })
  async resolved(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<ResolvedPlaylist>> {
    await this.playlists.findOne(orgId, id, this.ownershipFor(user));
    // DASHBOARD consumer: omit hlsManifestUrl so the preview grid never
    // mounts an hls.js session per item — the presigned progressive `url`
    // is the preview source (see ResolveForPlayerOptions).
    const resolved = await this.playlists.resolveForPlayer(orgId, id, {
      includeHls: false,
    });
    if (!resolved) {
      // findOne already 404'd if the row is missing; this guards a narrow
      // TOCTOU race where it got deleted between the two queries.
      throw new Error('playlist vanished');
    }
    // `resolveForPlayer` inlines RAW, un-signed bucket URLs (media/stream/audio
    // content.url and design canvasData). The dashboard is a different origin
    // than the API/bucket in prod, and an <img>/<video>/<iframe> src cannot
    // carry an auth header — so without presigning, the in-portal preview
    // renders black frames for every media/video/embed item. Sign the payload
    // exactly like the player path does (shape-agnostic walker; already-signed
    // and external URLs pass through untouched) with the shorter dashboard TTL.
    const signed = await this.payloadSigner.signPayload(
      resolved,
      DASHBOARD_PREVIEW_SIGN_TTL_SECONDS,
    );
    return { success: true, data: signed };
  }
}
