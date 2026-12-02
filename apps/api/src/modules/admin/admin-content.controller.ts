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
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type {
  ApiSuccessResponse,
  MediaAsset,
  Playlist,
} from '@vewport/shared-types';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CfAccessGuard } from '../admin-auth/guards/cf-access.guard';
import { AdminProxyGuard } from '../admin-auth/guards/admin-proxy.guard';
import { RequireActivatedTotpGuard } from '../admin-auth/guards/require-activated-totp.guard';
import { CurrentAdmin } from '../admin-auth/decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from '../admin-auth/types/authenticated-admin';
import { resolveClientIp } from '../../common/util/client-ip';
import { AdminContentService } from './admin-content.service';
import {
  AdminEditorService,
  type AdminEditorActor,
} from './admin-editor.service';
import { ListMediaQueryDto } from '../media/dto/list-media-query.dto';
import { UploadThumbnailDto } from '../designs/dto/upload-thumbnail.dto';
import { UpdateScreenDto } from '../screens/dto/update-screen.dto';
import { AssignGroupDto } from '../screens/dto/assign-group.dto';
import { AssignPlaylistDto } from '../screens/dto/assign-playlist.dto';
import { EmergencyOverrideDto } from '../screens/dto/emergency-override.dto';
import { UpdatePlaylistDto } from '../playlists/dto/update-playlist.dto';
import { AddPlaylistItemDto } from '../playlists/dto/add-item.dto';
import { UpdatePlaylistItemDto } from '../playlists/dto/update-item.dto';
import { ReorderPlaylistItemsDto } from '../playlists/dto/reorder-items.dto';
import { AdminSaveDesignCanvasDto } from './dto/admin-save-design-canvas.dto';
import { AdminUpdateDesignDto } from './dto/admin-update-design.dto';
import { AdminSaveCompositionPlacementsDto } from './dto/admin-save-composition-placements.dto';
import { AdminUpdateCompositionDto } from './dto/admin-update-composition.dto';
import { AdminSaveVideoWallDto } from './dto/admin-save-video-wall.dto';
import { CreateVideoWallTileDto } from '../video-walls/dto/create-video-wall-tile.dto';
import { UpdateVideoWallTileDto } from '../video-walls/dto/update-video-wall-tile.dto';
import { VideoWallTileResponseDto } from '../video-walls/dto/video-wall-tile-response.dto';
import {
  AdminContentQueryDto,
  AdminPickerQueryDto,
} from './dto/admin-content-query.dto';
import type {
  AdminCompositionDetail,
  AdminCompositionRow,
  AdminContentPage,
  AdminDesignDetail,
  AdminDesignRow,
  AdminMediaDetail,
  AdminOrgSummaryWithCounts,
  AdminPlaylistDetail,
  AdminRecordingDetail,
  AdminRecordingRow,
  AdminScreenDetail,
  AdminVideoWallDetail,
  AdminVideoWallRow,
  AdminMediaRow,
  AdminOrgSummary,
  AdminPlaylistRow,
  AdminScreenRow,
  AdminUserAccountRow,
  AdminUserSummary,
} from './types/admin-content-rows';

/**
 * Read-only cross-org content endpoints. Lives alongside
 * {@link AdminController} under the same `/admin` prefix; class-level
 * `CfAccessGuard + AdminAuthGuard` gate every endpoint behind the SEPARATE
 * platform-admin identity (CF edge assertion + admin access token).
 *
 * Phase 5 of the per-client-ownership overhaul — see
 * docs/handoffs/per-client-ownership/phase-5-super-admin-owner-panel.md.
 */
@Controller('admin')
@ApiTags('Admin')
@UseGuards(AdminProxyGuard, CfAccessGuard, AdminAuthGuard, RequireActivatedTotpGuard)
export class AdminContentController {
  constructor(
    private readonly content: AdminContentService,
    private readonly editor: AdminEditorService,
  ) {}

  /** Build the audited editor actor (id + email + source IP) from the
   *  authenticated admin and the request. Mirrors the moderation controller. */
  private toActor(actor: AuthenticatedAdmin, req: Request): AdminEditorActor {
    return {
      userId: actor.id,
      email: actor.email,
      ip: resolveClientIp(req),
    };
  }

  // ---- Pickers ----

  @Get('orgs')
  @ApiOperation({ summary: 'List orgs for the admin filter dropdown' })
  @ApiResponse({ status: 200, description: 'Org list (capped at 200)' })
  async listOrgs(
    @Query() query: AdminPickerQueryDto,
  ): Promise<ApiSuccessResponse<AdminOrgSummary[]>> {
    return { success: true, data: await this.content.listOrgs(query) };
  }

  @Get('users-picker')
  @ApiOperation({ summary: 'List users for the admin filter dropdown, optionally scoped to one org' })
  @ApiResponse({ status: 200, description: 'User list (capped at 200)' })
  async listUsersForPicker(
    @Query() query: AdminPickerQueryDto,
  ): Promise<ApiSuccessResponse<AdminUserSummary[]>> {
    return { success: true, data: await this.content.listUsers(query) };
  }

  @Get('users')
  @ApiOperation({
    summary:
      'Cross-org user roster with global-ban state for the governance tab (keyset-paginated, newest-first)',
  })
  @ApiResponse({ status: 200, description: 'User account page' })
  async listUserAccounts(
    @Query() query: AdminContentQueryDto,
  ): Promise<ApiSuccessResponse<AdminContentPage<AdminUserAccountRow>>> {
    return { success: true, data: await this.content.listUserAccounts(query) };
  }

  // ---- Content listings ----

  @Get('media')
  @ApiOperation({ summary: 'Every MediaAsset across all orgs (SUPER_ADMIN)' })
  @ApiResponse({ status: 200, description: 'Media page' })
  async listMedia(
    @Query() query: AdminContentQueryDto,
  ): Promise<ApiSuccessResponse<AdminContentPage<AdminMediaRow>>> {
    return { success: true, data: await this.content.listMedia(query) };
  }

  @Get('designs')
  @ApiOperation({ summary: 'Every Design across all orgs (SUPER_ADMIN)' })
  @ApiResponse({ status: 200, description: 'Designs page' })
  async listDesigns(
    @Query() query: AdminContentQueryDto,
  ): Promise<ApiSuccessResponse<AdminContentPage<AdminDesignRow>>> {
    return { success: true, data: await this.content.listDesigns(query) };
  }

  @Get('video-walls')
  @ApiOperation({ summary: 'Every VideoWall across all orgs (SUPER_ADMIN)' })
  @ApiResponse({ status: 200, description: 'VideoWalls page' })
  async listVideoWalls(
    @Query() query: AdminContentQueryDto,
  ): Promise<ApiSuccessResponse<AdminContentPage<AdminVideoWallRow>>> {
    return { success: true, data: await this.content.listVideoWalls(query) };
  }

  @Get('playlists')
  @ApiOperation({ summary: 'Every Playlist across all orgs (SUPER_ADMIN)' })
  @ApiResponse({ status: 200, description: 'Playlists page' })
  async listPlaylists(
    @Query() query: AdminContentQueryDto,
  ): Promise<ApiSuccessResponse<AdminContentPage<AdminPlaylistRow>>> {
    return { success: true, data: await this.content.listPlaylists(query) };
  }

  @Get('screens')
  @ApiOperation({ summary: 'Every Screen across all orgs (SUPER_ADMIN)' })
  @ApiResponse({ status: 200, description: 'Screens page' })
  async listScreens(
    @Query() query: AdminContentQueryDto,
  ): Promise<ApiSuccessResponse<AdminContentPage<AdminScreenRow>>> {
    return { success: true, data: await this.content.listScreens(query) };
  }

  @Get('compositions')
  @ApiOperation({ summary: 'Every Composition across all orgs (SUPER_ADMIN)' })
  @ApiResponse({ status: 200, description: 'Compositions page' })
  async listCompositions(
    @Query() query: AdminContentQueryDto,
  ): Promise<ApiSuccessResponse<AdminContentPage<AdminCompositionRow>>> {
    return { success: true, data: await this.content.listCompositions(query) };
  }

  @Get('recordings')
  @ApiOperation({ summary: 'Every preview Recording across all orgs (SUPER_ADMIN)' })
  @ApiResponse({ status: 200, description: 'Recordings page' })
  async listRecordings(
    @Query() query: AdminContentQueryDto,
  ): Promise<ApiSuccessResponse<AdminContentPage<AdminRecordingRow>>> {
    return { success: true, data: await this.content.listRecordings(query) };
  }

  // ---- Single-item details (cross-org, by id) ----

  @Get('designs/:id')
  @ApiOperation({ summary: 'Full Design (incl. canvasData) by id, cross-org' })
  @ApiResponse({ status: 200, description: 'Design detail' })
  @ApiResponse({ status: 404, description: 'No design with that id in any org' })
  async getDesign(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminDesignDetail>> {
    return { success: true, data: await this.content.getDesign(id) };
  }

  // ---- Design EDITING (cross-org, audited) ----

  @Put('designs/:id/canvas')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Save a design canvas as platform admin (cross-org). Reuses the tenant save path: version-checked + screen fan-out. Audited.',
  })
  @ApiResponse({ status: 200, description: 'Canvas saved; returns the updated design detail' })
  @ApiResponse({
    status: 409,
    description:
      'Version mismatch — body contains `{ latestVersion, latestCanvasData, latestAnimationData }`',
  })
  @ApiResponse({ status: 404, description: 'No design with that id in any org' })
  async saveDesignCanvas(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminSaveDesignCanvasDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminDesignDetail>> {
    const data = await this.editor.saveDesignCanvas(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Patch('designs/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update a design name as platform admin (cross-org). Audited.',
  })
  @ApiResponse({ status: 200, description: 'Design updated; returns the updated design detail' })
  @ApiResponse({ status: 404, description: 'No design with that id in any org' })
  async updateDesignMeta(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminUpdateDesignDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminDesignDetail>> {
    const data = await this.editor.updateDesignMeta(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('designs/:id/thumbnail')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Enqueue a thumbnail-generation job for a design as platform admin (cross-org). Lets an admin edit refresh the customer preview. Best-effort.',
  })
  @ApiResponse({ status: 202, description: 'Thumbnail job enqueued' })
  @ApiResponse({ status: 404, description: 'No design with that id in any org' })
  async uploadDesignThumbnail(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadThumbnailDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<{ enqueued: true }>> {
    await this.editor.uploadDesignThumbnail(
      id,
      dto.pngBytesBase64,
      this.toActor(actor, req),
    );
    return { success: true, data: { enqueued: true } };
  }

  // ---- Screen EDITING (cross-org, audited) — Increment 3a ----
  //
  // Screens are form-based (no canvas), so these reuse the TENANT DTOs
  // (UpdateScreenDto / AssignGroupDto / AssignPlaylistDto / EmergencyOverrideDto
  // — none carry an orgId) and delegate to the tenant ScreensService with a
  // SUPER_ADMIN ownership bypass. Each returns the refreshed AdminScreenDetail.

  @Patch('screens/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Update a screen\'s settings (name / slug / orientation / resolution / group / enabled) as platform admin (cross-org). Audited.',
  })
  @ApiResponse({ status: 200, description: 'Screen updated; returns the refreshed screen detail' })
  @ApiResponse({ status: 404, description: 'No screen with that id in any org' })
  @ApiResponse({ status: 409, description: 'Slug already in use by another screen' })
  async updateScreen(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateScreenDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminScreenDetail>> {
    const data = await this.editor.updateScreen(id, dto, this.toActor(actor, req));
    return { success: true, data };
  }

  @Post('screens/:id/group')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Assign or clear a screen\'s group membership as platform admin (cross-org). Audited.',
  })
  @ApiResponse({ status: 200, description: 'Group assigned; returns the refreshed screen detail' })
  @ApiResponse({ status: 404, description: 'No screen with that id in any org' })
  async assignScreenGroup(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignGroupDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminScreenDetail>> {
    const data = await this.editor.assignScreenGroup(id, dto, this.toActor(actor, req));
    return { success: true, data };
  }

  @Put('screens/:id/playlist')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Assign or clear a screen\'s now-playing playlist as platform admin (cross-org). Audited.',
  })
  @ApiResponse({ status: 200, description: 'Playlist assigned; returns the refreshed screen detail' })
  @ApiResponse({ status: 404, description: 'No screen with that id in any org, or playlist not found / empty' })
  async assignScreenPlaylist(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignPlaylistDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminScreenDetail>> {
    const data = await this.editor.assignScreenPlaylist(id, dto, this.toActor(actor, req));
    return { success: true, data };
  }

  @Put('screens/:id/emergency-override')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Set or clear a screen\'s full-screen emergency takeover URL as platform admin (cross-org). SSRF-guarded. Audited.',
  })
  @ApiResponse({ status: 200, description: 'Override updated; returns the refreshed screen detail' })
  @ApiResponse({ status: 400, description: 'URL failed the public-host SSRF guard' })
  @ApiResponse({ status: 404, description: 'No screen with that id in any org' })
  async setScreenEmergencyOverride(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EmergencyOverrideDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminScreenDetail>> {
    const data = await this.editor.setScreenEmergencyOverride(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  // ---- Playlist EDITING (cross-org, audited) — Increment 3b ----
  //
  // Playlists are form-based (no canvas, no version control), so — like screens
  // — these reuse the TENANT DTOs (UpdatePlaylistDto / AddPlaylistItemDto /
  // UpdatePlaylistItemDto / ReorderPlaylistItemsDto — none carry an orgId) and
  // delegate to the tenant PlaylistsService with a SUPER_ADMIN ownership bypass.
  // Each (incl. the item DELETE) returns the refreshed AdminPlaylistDetail so
  // the admin form re-renders the updated metadata + ordered item list.

  @Patch('playlists/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Update a playlist's metadata (name / description / default duration + transition) as platform admin (cross-org). Audited.",
  })
  @ApiResponse({ status: 200, description: 'Playlist updated; returns the refreshed playlist detail' })
  @ApiResponse({ status: 404, description: 'No playlist with that id in any org' })
  async updatePlaylistMeta(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlaylistDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminPlaylistDetail>> {
    const data = await this.editor.updatePlaylistMeta(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('playlists/:id/items')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Append a composition / design / media item to a playlist as platform admin (cross-org). Audited.',
  })
  @ApiResponse({ status: 200, description: 'Item appended; returns the refreshed playlist detail' })
  @ApiResponse({ status: 404, description: 'No playlist (or referenced content) with that id in any org' })
  async addPlaylistItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddPlaylistItemDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminPlaylistDetail>> {
    const data = await this.editor.addPlaylistItem(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Patch('playlists/:id/items/:itemId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Update a playlist item's per-item duration / transition / advance as platform admin (cross-org). Audited.",
  })
  @ApiResponse({ status: 200, description: 'Item updated; returns the refreshed playlist detail' })
  @ApiResponse({ status: 404, description: 'No playlist / item with that id in any org' })
  async updatePlaylistItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdatePlaylistItemDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminPlaylistDetail>> {
    const data = await this.editor.updatePlaylistItem(
      id,
      itemId,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Delete('playlists/:id/items/:itemId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Remove an item from a playlist as platform admin (cross-org). Returns the refreshed detail so the client re-renders the shortened list. Audited.',
  })
  @ApiResponse({ status: 200, description: 'Item removed; returns the refreshed playlist detail' })
  @ApiResponse({ status: 404, description: 'No playlist / item with that id in any org' })
  async removePlaylistItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminPlaylistDetail>> {
    const data = await this.editor.removePlaylistItem(
      id,
      itemId,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Put('playlists/:id/items/reorder')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Reorder a playlist\'s items (full id list) as platform admin (cross-org). The tenant two-phase reorder transaction is reused. Audited.',
  })
  @ApiResponse({ status: 200, description: 'Items reordered; returns the refreshed playlist detail' })
  @ApiResponse({ status: 400, description: 'itemIds length mismatch or contains an unknown id' })
  @ApiResponse({ status: 404, description: 'No playlist with that id in any org' })
  async reorderPlaylistItems(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderPlaylistItemsDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminPlaylistDetail>> {
    const data = await this.editor.reorderPlaylistItems(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  // ---- Org-scoped media for the admin editor's media picker ----

  @Get('orgs/:orgId/media-assets')
  @ApiOperation({
    summary:
      "Signed media listing for ONE org, in the tenant MediaAsset wire shape — backs the admin designer's media picker.",
  })
  @ApiResponse({ status: 200, description: 'Signed media page (MediaAsset shape)' })
  async listOrgMediaAssets(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: ListMediaQueryDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<
    ApiSuccessResponse<{
      data: MediaAsset[];
      meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
    }>
  > {
    const data = await this.editor.listOrgMedia(
      orgId,
      query,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Get('orgs/:orgId/playlists')
  @ApiOperation({
    summary:
      "Playlists for ONE org, in the tenant Playlist wire shape — backs the admin video-wall editor's zone-playlist picker + canvas labels. Cross-org via the admin token (no X-Org-Id).",
  })
  @ApiResponse({ status: 200, description: 'Tenant Playlist[] for the org' })
  async listOrgPlaylists(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<Playlist[]>> {
    const data = await this.editor.listOrgPlaylists(
      orgId,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Get('compositions/:id')
  @ApiOperation({
    summary: 'Full Composition + resolved render tree by id, cross-org',
  })
  @ApiResponse({ status: 200, description: 'Composition detail' })
  @ApiResponse({ status: 404, description: 'No composition with that id in any org' })
  async getComposition(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminCompositionDetail>> {
    return { success: true, data: await this.content.getComposition(id) };
  }

  // ---- Composition EDITING (cross-org, audited) — Increment 3c ----
  //
  // The composition editor IS a canvas-like editor, so the WEB side gets an
  // additive adapter seam (mirroring the designer) that routes the two-phase
  // save (metadata then placements) through these endpoints. The API reuses the
  // tenant CompositionsService with a SUPER_ADMIN ownership bypass so versioning
  // + the live-binding screen fan-out still fire. The 409 version conflict
  // propagates untouched so the adapter can surface it like the tenant editor.

  @Put('compositions/:id/placements')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Save a composition\'s placements as platform admin (cross-org). Reuses the tenant save path: version-checked + screen fan-out. Audited.',
  })
  @ApiResponse({ status: 200, description: 'Placements saved; returns the refreshed composition detail' })
  @ApiResponse({
    status: 409,
    description:
      'Version mismatch — body contains `{ code: COMPOSITION_VERSION_CONFLICT, details: { latestVersion, latestPlacements } }`',
  })
  @ApiResponse({ status: 404, description: 'No composition with that id in any org' })
  async saveCompositionPlacements(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminSaveCompositionPlacementsDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminCompositionDetail>> {
    const data = await this.editor.saveCompositionPlacements(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Patch('compositions/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Update a composition's metadata (name / background colour / audio track) as platform admin (cross-org). Audited.",
  })
  @ApiResponse({ status: 200, description: 'Composition updated; returns the refreshed composition detail' })
  @ApiResponse({ status: 404, description: 'No composition with that id in any org' })
  async updateCompositionMeta(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminUpdateCompositionDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminCompositionDetail>> {
    const data = await this.editor.updateCompositionMeta(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  // ---- Video-wall EDITING (cross-org, audited) — Increment 3d ----
  //
  // The video-wall editor IS a canvas-like editor, so the WEB side gets an
  // additive adapter seam (mirroring the designer / composition editors) that
  // routes the wholesale save through `PUT .../canvas`. The API reuses the tenant
  // VideoWallsService with a SUPER_ADMIN ownership bypass so the live-binding
  // screen fan-out still fires. Video walls have NO version column — the save is
  // last-writer-wins, so there is no `expectedVersion` and no 409 conflict.
  // A wall's physical panels are wall-native TILES with their own delegated
  // routes below — never part of this PATCH.

  @Put('video-walls/:id/canvas')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Save a video wall wholesale as platform admin (cross-org): name / virtual size / zones / elements replace the persisted collections. Reuses the tenant save path: wall-room tile fan-out. Audited.",
  })
  @ApiResponse({ status: 200, description: 'Saved; returns the refreshed video-wall detail' })
  @ApiResponse({ status: 404, description: 'No video wall with that id in any org' })
  async saveVideoWallCanvas(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminSaveVideoWallDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminVideoWallDetail>> {
    const data = await this.editor.saveVideoWallCanvas(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Patch('video-walls/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Update a video wall's name as platform admin (cross-org). Audited.",
  })
  @ApiResponse({ status: 200, description: 'Updated; returns the refreshed video-wall detail' })
  @ApiResponse({ status: 404, description: 'No video wall with that id in any org' })
  async updateVideoWallMeta(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminSaveVideoWallDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminVideoWallDetail>> {
    const data = await this.editor.updateVideoWallMeta(
      id,
      dto.name !== undefined ? { name: dto.name } : {},
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Get('video-walls/:id')
  @ApiOperation({ summary: 'Full VideoWall (zones/elements + tileCount) by id, cross-org' })
  @ApiResponse({ status: 200, description: 'VideoWall detail' })
  @ApiResponse({ status: 404, description: 'No video wall with that id in any org' })
  async getVideoWall(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminVideoWallDetail>> {
    return { success: true, data: await this.content.getVideoWall(id) };
  }

  // ---- Video-wall TILE editing (cross-org, audited) — P7 cutover ----
  //
  // Since the cutover a wall's physical panels are wall-native TILES, so the
  // admin video-wall editor manages tiles instead of screen bindings. Each
  // route delegates to the tenant VideoWallTilesService scoped to the wall's
  // discovered org; mutations write an EDIT_VIDEOWALL platform-audit row.
  // Responses are the tenant VideoWallTile wire shape the editor already
  // consumes (device/token columns never projected).

  @Get('video-walls/:id/tiles')
  @ApiOperation({
    summary:
      "Tiles of ONE video wall, in the tenant VideoWallTile wire shape — backs the admin video-wall editor's tile rail. Cross-org via the admin token (no X-Org-Id).",
  })
  @ApiResponse({ status: 200, description: 'Tenant VideoWallTile[] for the wall' })
  @ApiResponse({ status: 404, description: 'No video wall with that id in any org' })
  async listVideoWallTiles(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<VideoWallTileResponseDto[]>> {
    const data = await this.editor.listVideoWallTiles(
      id,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Post('video-walls/:id/tiles')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Create a wall-native tile as platform admin (cross-org). Reuses the tenant create path: slug allocation + non-overlapping auto-tiled viewport. Audited.',
  })
  @ApiResponse({ status: 201, description: 'Tile created', type: VideoWallTileResponseDto })
  @ApiResponse({ status: 404, description: 'No video wall with that id in any org' })
  async createVideoWallTile(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateVideoWallTileDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<VideoWallTileResponseDto>> {
    const data = await this.editor.createVideoWallTile(
      id,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Patch('video-walls/:id/tiles/:tileId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Update a tile (geometry / name / aspect / physical / order / enabled) as platform admin (cross-org). Audited.',
  })
  @ApiResponse({ status: 200, description: 'Tile updated', type: VideoWallTileResponseDto })
  @ApiResponse({ status: 404, description: 'No such wall, or tile not on that wall' })
  async updateVideoWallTile(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tileId', ParseUUIDPipe) tileId: string,
    @Body() dto: UpdateVideoWallTileDto,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<VideoWallTileResponseDto>> {
    const data = await this.editor.updateVideoWallTile(
      id,
      tileId,
      dto,
      this.toActor(actor, req),
    );
    return { success: true, data };
  }

  @Delete('video-walls/:id/tiles/:tileId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a tile of a video wall as platform admin (cross-org). Audited.',
  })
  @ApiResponse({ status: 204, description: 'Tile deleted' })
  @ApiResponse({ status: 404, description: 'No such wall, or tile not on that wall' })
  async removeVideoWallTile(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tileId', ParseUUIDPipe) tileId: string,
    @CurrentAdmin() actor: AuthenticatedAdmin,
    @Req() req: Request,
  ): Promise<void> {
    await this.editor.removeVideoWallTile(id, tileId, this.toActor(actor, req));
  }

  @Get('playlists/:id')
  @ApiOperation({ summary: 'Full Playlist + resolved items by id, cross-org' })
  @ApiResponse({ status: 200, description: 'Playlist detail' })
  @ApiResponse({ status: 404, description: 'No playlist with that id in any org' })
  async getPlaylist(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminPlaylistDetail>> {
    return { success: true, data: await this.content.getPlaylist(id) };
  }

  @Get('screens/:id')
  @ApiOperation({ summary: 'Full Screen config by id, cross-org' })
  @ApiResponse({ status: 200, description: 'Screen detail' })
  @ApiResponse({ status: 404, description: 'No screen with that id in any org' })
  async getScreen(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminScreenDetail>> {
    return { success: true, data: await this.content.getScreen(id) };
  }

  @Get('media/:id')
  @ApiOperation({ summary: 'Full Media row + freshly signed URLs by id, cross-org' })
  @ApiResponse({ status: 200, description: 'Media detail' })
  @ApiResponse({ status: 404, description: 'No media asset with that id in any org' })
  async getMedia(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminMediaDetail>> {
    return { success: true, data: await this.content.getMedia(id) };
  }

  @Get('recordings/:id')
  @ApiOperation({
    summary: 'Full Recording metadata + signed playback URL by id, cross-org',
  })
  @ApiResponse({ status: 200, description: 'Recording detail' })
  @ApiResponse({ status: 404, description: 'No recording with that id in any org' })
  async getRecording(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminRecordingDetail>> {
    return { success: true, data: await this.content.getRecording(id) };
  }

  // ---- Per-account summary ----

  @Get('orgs/:id/summary')
  @ApiOperation({
    summary: 'Org header + per-content-type counts for the drill-down view',
  })
  @ApiResponse({ status: 200, description: 'Org summary with content counts' })
  @ApiResponse({ status: 404, description: 'No org with that id' })
  async getOrgSummary(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<AdminOrgSummaryWithCounts>> {
    return { success: true, data: await this.content.getOrgSummary(id) };
  }
}
