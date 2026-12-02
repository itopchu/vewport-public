import {
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  PlatformAuditAction,
  type MediaAsset as MediaAssetDTO,
  type Playlist as PlaylistDTO,
} from '@vewport/shared-types';
import { Design } from '../designs/entities/design.entity';
import {
  DesignsService,
  type DesignOwnershipScope,
} from '../designs/designs.service';
import { SaveCanvasDto } from '../designs/dto/save-canvas.dto';
import { UpdateDesignDto } from '../designs/dto/update-design.dto';
import { MediaService } from '../media/media.service';
import { MediaUrlSigner } from '../media/services/media-url-signer.service';
import { toMediaAssetResponse } from '../media/dto/media-response.dto';
import { ListMediaQueryDto } from '../media/dto/list-media-query.dto';
import { Playlist } from '../playlists/entities/playlist.entity';
import {
  PlaylistsService,
  type PlaylistOwnershipScope,
} from '../playlists/playlists.service';
import { UpdatePlaylistDto } from '../playlists/dto/update-playlist.dto';
import { ListPlaylistsQueryDto } from '../playlists/dto/list-playlists-query.dto';
import { toPlaylistResponse } from '../playlists/dto/playlist-response.dto';
import { AddPlaylistItemDto } from '../playlists/dto/add-item.dto';
import { UpdatePlaylistItemDto } from '../playlists/dto/update-item.dto';
import { ReorderPlaylistItemsDto } from '../playlists/dto/reorder-items.dto';
import { Screen } from '../screens/entities/screen.entity';
import { ScreenGroup } from '../screen-groups/entities/screen-group.entity';
import {
  ScreensService,
  type ScreenOwnershipScope,
} from '../screens/screens.service';
import { UpdateScreenDto } from '../screens/dto/update-screen.dto';
import { AssignGroupDto } from '../screens/dto/assign-group.dto';
import { AssignPlaylistDto } from '../screens/dto/assign-playlist.dto';
import { EmergencyOverrideDto } from '../screens/dto/emergency-override.dto';
import { Composition } from '../compositions/entities/composition.entity';
import {
  CompositionsService,
  type CompositionOwnershipScope,
} from '../compositions/compositions.service';
import { SavePlacementsDto } from '../compositions/dto/save-placements.dto';
import { UpdateCompositionDto } from '../compositions/dto/update-composition.dto';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import {
  VideoWallsService,
  type VideoWallOwnershipScope,
} from '../video-walls/video-walls.service';
import { UpdateVideoWallDto } from '../video-walls/dto/update-video-wall.dto';
import { VideoWallTilesService } from '../video-walls/video-wall-tiles.service';
import { CreateVideoWallTileDto } from '../video-walls/dto/create-video-wall-tile.dto';
import { UpdateVideoWallTileDto } from '../video-walls/dto/update-video-wall-tile.dto';
import { VideoWallTileResponseDto } from '../video-walls/dto/video-wall-tile-response.dto';
import { PlatformAuditService } from './platform-audit.service';
import { AdminContentService } from './admin-content.service';
import type {
  AdminCompositionDetail,
  AdminDesignDetail,
  AdminPlaylistDetail,
  AdminScreenDetail,
  AdminVideoWallDetail,
} from './types/admin-content-rows';
import type { AdminSaveDesignCanvasDto } from './dto/admin-save-design-canvas.dto';
import type { AdminUpdateDesignDto } from './dto/admin-update-design.dto';
import type { AdminSaveCompositionPlacementsDto } from './dto/admin-save-composition-placements.dto';
import type { AdminUpdateCompositionDto } from './dto/admin-update-composition.dto';
import type { AdminSaveVideoWallDto } from './dto/admin-save-video-wall.dto';

/**
 * Identity of the platform admin performing a content edit, threaded from
 * the controller (CurrentAdmin + resolveClientIp) into the audit row.
 * Mirrors {@link ModerationActor} on {@link AdminModerationService}.
 */
export interface AdminEditorActor {
  userId: string;
  email: string;
  ip: string | null;
}

/**
 * Platform-admin CONTENT-EDIT service: lets a platform admin open ANY org's
 * design in the real designer (inside the admin console) and save it —
 * WITHOUT impersonation and WITHOUT touching the tenant editor's behaviour.
 *
 * Cross-org BY DESIGN: it locates a design by bare id, discovers its
 * `organizationId`, then delegates to the EXISTING tenant
 * {@link DesignsService} with a SUPER_ADMIN ownership bypass
 * (`{ isSuperAdmin: true }`). Delegating (rather than re-implementing) keeps
 * the optimistic-concurrency version check (409 on mismatch), the
 * cross-user media-ref bypass, and — crucially — the live-binding screen
 * fan-out all firing exactly as they do for a tenant save.
 *
 * Every write is recorded in the platform audit log with the actor + IP +
 * a before/after snapshot, so a staff edit of a customer's content is fully
 * auditable. Access is gated upstream by the same admin guards as the rest
 * of the console (CF edge assertion + admin access token + activated TOTP).
 */
@Injectable()
export class AdminEditorService {
  private readonly logger = new Logger(AdminEditorService.name);

  /**
   * SUPER_ADMIN bypass passed to every delegated tenant call — skips the
   * creator-ownership filter + the cross-user foreign-media-ref check. The
   * `userId` here is only consumed by those (now-bypassed) checks; it is NOT
   * written to `designs.last_edited_by_id` (the admin is NOT a tenant `users`
   * row, so that column is set to null on an admin edit — see saveDesignCanvas).
   */
  private ownershipFor(actor: AdminEditorActor): DesignOwnershipScope {
    return { userId: actor.userId, isSuperAdmin: true };
  }

  /**
   * The SUPER_ADMIN ownership bypass for delegated SCREEN calls. CRITICAL:
   * screens carry a `(createdByUserId IS NULL OR = userId)` ownership filter,
   * so an unclaimed-pool screen 404s WITHOUT this bypass — it is the #1 bug
   * for the admin screen path. Identical shape to {@link DesignOwnershipScope}
   * but typed distinctly so the screen service's signature is honoured.
   */
  private screenOwnershipFor(actor: AdminEditorActor): ScreenOwnershipScope {
    return { userId: actor.userId, isSuperAdmin: true };
  }

  /**
   * The SUPER_ADMIN ownership bypass for delegated PLAYLIST calls. CRITICAL:
   * playlists carry a `createdByUserId = userId` per-client ownership filter,
   * so a playlist created by another user 404s WITHOUT this bypass — the #1
   * bug for the admin playlist path. Same shape as the design/screen scopes
   * but typed distinctly so the playlist service's signature is honoured.
   */
  private playlistOwnershipFor(actor: AdminEditorActor): PlaylistOwnershipScope {
    return { userId: actor.userId, isSuperAdmin: true };
  }

  /**
   * The SUPER_ADMIN ownership bypass for delegated COMPOSITION calls. CRITICAL:
   * compositions carry a `createdById = userId` per-client ownership filter, so
   * a composition created by another user 404s WITHOUT this bypass — the #1 bug
   * for the admin composition path. The bypass ALSO skips the cross-owner
   * placement-ref check (`assertPlacementRefsResolvable`), so an admin can wire
   * in another user's design/media within the same org — matching the design
   * canvas-save behaviour. Same shape as the other scopes but typed distinctly
   * so the composition service's signature is honoured.
   */
  private compositionOwnershipFor(
    actor: AdminEditorActor,
  ): CompositionOwnershipScope {
    return { userId: actor.userId, isSuperAdmin: true };
  }

  /**
   * The SUPER_ADMIN ownership bypass for delegated VIDEO-WALL calls. CRITICAL:
   * video walls carry a `createdById = userId` per-client ownership filter, so a
   * wall created by another user 404s WITHOUT this bypass — the #1 bug for the
   * admin video-wall path. The bypass ALSO skips the cross-owner foreign-media-ref
   * check (`assertNoForeignMediaRefs`) on the supplied zones / elements,
   * so an admin can save a wall that references another user's media within the
   * same org — matching the design / composition save behaviour. Same shape as the
   * other scopes but typed distinctly so the video-wall service's signature is
   * honoured. Also used for the wall lookups backing the tile delegation
   * methods below.
   */
  private videoWallOwnershipFor(
    actor: AdminEditorActor,
  ): VideoWallOwnershipScope {
    return { userId: actor.userId, isSuperAdmin: true };
  }

  /**
   * The `last_edited_by_id` written on an admin edit. NULL by design: the
   * platform admin lives in `admin_users`, not the tenant `users` table the
   * FK references, so writing the admin id violates `FK_designs_last_edited_by`.
   * The platform audit log captures WHO actually made the edit.
   */
  private static readonly ADMIN_LAST_EDITED_BY: null = null;

  constructor(
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(ScreenGroup)
    private readonly screenGroupRepo: Repository<ScreenGroup>,
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(Composition)
    private readonly compositionRepo: Repository<Composition>,
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    private readonly designs: DesignsService,
    private readonly screens: ScreensService,
    private readonly playlists: PlaylistsService,
    private readonly compositions: CompositionsService,
    private readonly videoWalls: VideoWallsService,
    private readonly videoWallTiles: VideoWallTilesService,
    private readonly media: MediaService,
    private readonly mediaSigner: MediaUrlSigner,
    private readonly audit: PlatformAuditService,
    // The cross-org screen detail reader: reused both to read the before/after
    // snapshot (it JOINs the transient `currentPlaylistName`) and to return the
    // refreshed detail after each write so the admin form re-renders.
    private readonly adminContent: AdminContentService,
  ) {}

  /**
   * Cross-org load of a design's owning org. 404 if the id exists in NO
   * org (mirrors the moderation service's bare-id load).
   */
  private async loadDesignOrThrow(id: string): Promise<Design> {
    const design = await this.designRepo.findOne({ where: { id } });
    if (!design) {
      throw new NotFoundException('Design ' + id + ' not found');
    }
    return design;
  }

  /**
   * Cross-org load of a screen's owning org by BARE id (no tenant filter). 404
   * if the id exists in NO org. Mirrors {@link loadDesignOrThrow}; the row is
   * loaded only to discover `organizationId` — the actual write is delegated to
   * the tenant {@link ScreensService} scoped to that org with the SUPER_ADMIN
   * bypass.
   */
  private async loadScreenOrThrow(id: string): Promise<Screen> {
    const screen = await this.screenRepo.findOne({ where: { id } });
    if (!screen) {
      throw new NotFoundException('Screen ' + id + ' not found');
    }
    return screen;
  }

  /**
   * Cross-org load of a playlist's owning org by BARE id (no tenant filter).
   * 404 if the id exists in NO org. Mirrors {@link loadScreenOrThrow}; the row
   * is loaded only to discover `organizationId` — the actual write is delegated
   * to the tenant {@link PlaylistsService} scoped to that org with the
   * SUPER_ADMIN bypass.
   */
  private async loadPlaylistOrThrow(id: string): Promise<Playlist> {
    const playlist = await this.playlistRepo.findOne({ where: { id } });
    if (!playlist) {
      throw new NotFoundException('Playlist ' + id + ' not found');
    }
    return playlist;
  }

  /**
   * Cross-org load of a composition's owning org by BARE id (no tenant filter).
   * 404 if the id exists in NO org. Mirrors {@link loadPlaylistOrThrow}; the row
   * is loaded only to discover `organizationId` + the before-snapshot fields
   * (currentVersion / name) — the actual write is delegated to the tenant
   * {@link CompositionsService} scoped to that org with the SUPER_ADMIN bypass.
   */
  private async loadCompositionOrThrow(id: string): Promise<Composition> {
    const composition = await this.compositionRepo.findOne({ where: { id } });
    if (!composition) {
      throw new NotFoundException('Composition ' + id + ' not found');
    }
    return composition;
  }

  /**
   * Cross-org load of a video-wall's owning org by BARE id (no tenant filter).
   * 404 if the id exists in NO org. Mirrors {@link loadCompositionOrThrow}; the
   * row is loaded only to discover `organizationId` + the before-snapshot fields
   * (name + zone/element counts) — the actual write is delegated to the
   * tenant {@link VideoWallsService} / {@link VideoWallTilesService} scoped to
   * that org with the SUPER_ADMIN bypass.
   */
  private async loadVideoWallOrThrow(id: string): Promise<VideoWall> {
    const wall = await this.videoWallRepo.findOne({ where: { id } });
    if (!wall) {
      throw new NotFoundException('Video wall ' + id + ' not found');
    }
    return wall;
  }

  /**
   * Resolve a screen-group's display name (cross-org, by bare id) for the
   * ASSIGN_SCREEN_GROUP before/after audit snapshot. `null` group → `null`
   * name; an unknown id → `null` (the row may have been deleted). `currentGroupName`
   * is NOT a persisted column, so it cannot be read off the screen entity —
   * this is the dedicated path.
   */
  private async groupNameOrNull(groupId: string | null): Promise<string | null> {
    if (groupId === null) return null;
    const group = await this.screenGroupRepo.findOne({
      where: { id: groupId },
      select: { name: true },
    });
    return group?.name ?? null;
  }

  /**
   * Admin canvas save. Discovers the design's org, then reuses the tenant
   * `DesignsService.saveCanvas` scoped to THAT org with a SUPER_ADMIN
   * ownership bypass — so the version check (409 on mismatch), the
   * cross-user media-ref bypass, and the live-binding screen fan-out all run
   * exactly as for a tenant save. Audits the write with a before/after
   * version snapshot and returns the updated {@link AdminDesignDetail} (incl.
   * the new `currentVersion`) so the client advances `expectedVersion`.
   */
  async saveDesignCanvas(
    id: string,
    dto: AdminSaveDesignCanvasDto,
    actor: AdminEditorActor,
  ): Promise<AdminDesignDetail> {
    const before = await this.loadDesignOrThrow(id);
    const orgId = before.organizationId;

    // The tenant save DTO is identical in shape; pass it straight through.
    const saveDto: SaveCanvasDto = {
      canvasData: dto.canvasData,
      animationData: dto.animationData,
      expectedVersion: dto.expectedVersion,
    };

    // Delegating to the tenant service preserves the optimistic-concurrency
    // guard (throws 409 on a version mismatch) AND the screen fan-out.
    const updated = await this.designs.saveCanvas(
      orgId,
      AdminEditorService.ADMIN_LAST_EDITED_BY,
      id,
      saveDto,
      this.ownershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' saved canvas for design ' + id +
        ' in org ' + orgId + ' (v' + String(before.currentVersion) +
        ' -> v' + String(updated.currentVersion) + ')',
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_DESIGN,
      targetType: 'design',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: { currentVersion: before.currentVersion },
        after: { currentVersion: updated.currentVersion },
      },
      ip: actor.ip,
    });

    return this.toDetail(updated);
  }

  /**
   * Admin design metadata update (rename). Discovers the org, reuses the
   * tenant `DesignsService.update` with the SUPER_ADMIN bypass, audits the
   * before/after name, and returns the updated detail.
   */
  async updateDesignMeta(
    id: string,
    dto: AdminUpdateDesignDto,
    actor: AdminEditorActor,
  ): Promise<AdminDesignDetail> {
    const before = await this.loadDesignOrThrow(id);
    const orgId = before.organizationId;

    const updateDto: UpdateDesignDto = {};
    if (dto.name !== undefined) updateDto.name = dto.name;

    const updated = await this.designs.update(
      orgId,
      AdminEditorService.ADMIN_LAST_EDITED_BY,
      id,
      updateDto,
      this.ownershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' updated design ' + id + ' metadata in org ' +
        orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_DESIGN,
      targetType: 'design',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: { name: before.name },
        after: { name: updated.name },
      },
      ip: actor.ip,
    });

    return this.toDetail(updated);
  }

  /**
   * Cross-org media listing for the admin designer's media picker, scoped to
   * one target org. Reuses the tenant `MediaService.findAll` with a
   * SUPER_ADMIN ownership bypass (so the listing spans every uploader in the
   * org, not just the acting admin) and signs each row with the SAME signer
   * the tenant app uses — returning the EXACT `MediaAsset` wire shape the
   * picker already consumes (signed `url` / `thumbnailUrl`, `status`, etc.).
   */
  async listOrgMedia(
    orgId: string,
    query: ListMediaQueryDto,
    actor: AdminEditorActor,
  ): Promise<{
    data: MediaAssetDTO[];
    meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
  }> {
    const page = await this.media.findAll(orgId, query, this.ownershipFor(actor));
    const data = await Promise.all(
      page.data.map(async (asset) => {
        // EMBED/STREAM assets have no bucket object; signAsset short-circuits
        // a NULL storageKey, and toMediaAssetResponse prefers the external URL.
        const signed = await this.mediaSigner.signAsset(asset);
        return toMediaAssetResponse(asset, signed);
      }),
    );
    return {
      data,
      meta: {
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        pageSize: page.pageSize,
      },
    };
  }

  /**
   * Cross-org PLAYLIST listing for the admin video-wall editor's zone-playlist
   * picker, scoped to one target org. Reuses the tenant `PlaylistsService.findAll`
   * with a SUPER_ADMIN ownership bypass (so the picker spans every creator in the
   * org) and returns the EXACT tenant `Playlist` wire shape the editor already
   * consumes (the zone inspector lists these by name; the canvas labels zones with
   * the resolved playlist name). This routes what the tenant editor fetches via
   * `GET /v1/playlists` through the admin token (no X-Org-Id) so the admin editor
   * never 404s on a cross-org tenant playlist fetch (the Increment-3c lesson).
   */
  async listOrgPlaylists(
    orgId: string,
    actor: AdminEditorActor,
  ): Promise<PlaylistDTO[]> {
    const query = new ListPlaylistsQueryDto();
    query.pageSize = 100;
    const page = await this.playlists.findAll(
      orgId,
      query,
      this.playlistOwnershipFor(actor),
    );
    return page.data.map((p) => toPlaylistResponse(p));
  }

  /**
   * Admin thumbnail capture. Discovers the design's org, then reuses the tenant
   * `DesignsService.enqueueThumbnail` with the SUPER_ADMIN ownership bypass so
   * an admin canvas edit refreshes the customer's preview EXACTLY as a tenant
   * save would (same BullMQ job, same org). NOT audited: a thumbnail is a
   * derived preview, not content — the canvas save that produced it already
   * carries the EDIT_DESIGN audit row. Best-effort: a Redis/enqueue failure is
   * swallowed by the tenant service, so a stale preview never blocks the edit.
   */
  async uploadDesignThumbnail(
    id: string,
    pngBytesBase64: string,
    actor: AdminEditorActor,
  ): Promise<void> {
    const design = await this.loadDesignOrThrow(id);
    await this.designs.enqueueThumbnail(
      design.organizationId,
      id,
      pngBytesBase64,
      this.ownershipFor(actor),
    );
    this.logger.log(
      'Admin ' + actor.email + ' enqueued thumbnail for design ' + id +
        ' in org ' + design.organizationId,
    );
  }

  // ============================================================
  // Screen editing (cross-org, audited) — Increment 3a
  // ============================================================
  //
  // Screens are FORM-based (no canvas), so unlike the designer there is no
  // adapter seam: these are plain settings / content-assignment writes. Each
  // discovers the screen's owning org by bare id, delegates to the tenant
  // {@link ScreensService} scoped to that org with the SUPER_ADMIN ownership
  // bypass (so an UNCLAIMED-pool screen does not 404 on the creator-ownership
  // filter), audits the write with a before/after snapshot, and returns the
  // refreshed {@link AdminScreenDetail} so the admin form re-renders. Screens
  // have NO `last_edited_by` column — the platform audit log is the sole edit
  // trail. Additive only: no tenant screen behaviour changes.

  /**
   * Admin screen-settings update (name / slug / orientation / resolution /
   * group / enabled). Discovers the org, reuses the tenant
   * `ScreensService.update` with the SUPER_ADMIN bypass (its signature is
   * `(orgId, id, dto, ownership?)` — NO userId slot, unlike designs), audits
   * the before/after settings snapshot, and returns the refreshed detail.
   */
  async updateScreen(
    id: string,
    dto: UpdateScreenDto,
    actor: AdminEditorActor,
  ): Promise<AdminScreenDetail> {
    const before = await this.loadScreenOrThrow(id);
    const orgId = before.organizationId;

    const updated = await this.screens.update(
      orgId,
      id,
      dto,
      this.screenOwnershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' updated screen ' + id + ' settings in org ' +
        orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_SCREEN,
      targetType: 'screen',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: {
          name: before.name,
          slug: before.slug,
          orientation: before.orientation,
          resolutionW: before.resolutionW,
          resolutionH: before.resolutionH,
        },
        after: {
          name: updated.name,
          slug: updated.slug,
          orientation: updated.orientation,
          resolutionW: updated.resolutionW,
          resolutionH: updated.resolutionH,
        },
      },
      ip: actor.ip,
    });

    return this.adminContent.getScreen(id);
  }

  /**
   * Admin screen-group (re)assignment. Discovers the org, reuses the tenant
   * `ScreensService.assignGroup` with the SUPER_ADMIN bypass, and audits the
   * before/after group id + name. The group names come via the dedicated
   * `groupNameOrNull` lookup (they are NOT persisted on the screen row).
   */
  async assignScreenGroup(
    id: string,
    dto: AssignGroupDto,
    actor: AdminEditorActor,
  ): Promise<AdminScreenDetail> {
    const before = await this.loadScreenOrThrow(id);
    const orgId = before.organizationId;

    const beforeGroupName = await this.groupNameOrNull(before.currentGroupId);

    const updated = await this.screens.assignGroup(
      orgId,
      id,
      dto.groupId,
      this.screenOwnershipFor(actor),
    );

    const afterGroupName = await this.groupNameOrNull(updated.currentGroupId);

    this.logger.log(
      'Admin ' + actor.email + ' set screen ' + id + ' group to ' +
        (updated.currentGroupId ?? 'NULL') + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.ASSIGN_SCREEN_GROUP,
      targetType: 'screen',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: { groupId: before.currentGroupId, groupName: beforeGroupName },
        after: { groupId: updated.currentGroupId, groupName: afterGroupName },
      },
      ip: actor.ip,
    });

    return this.adminContent.getScreen(id);
  }

  /**
   * Admin screen playlist (now-playing content) assignment. Discovers the org,
   * reuses the tenant `ScreensService.assignPlaylist` with the SUPER_ADMIN
   * bypass, and audits the before/after playlist id + name. The playlist names
   * come from the cross-org `getScreen` reader (it JOINs the transient
   * `currentPlaylistName`, which is NOT a persisted column).
   */
  async assignScreenPlaylist(
    id: string,
    dto: AssignPlaylistDto,
    actor: AdminEditorActor,
  ): Promise<AdminScreenDetail> {
    const before = await this.adminContent.getScreen(id);
    const orgId = before.organizationId;

    const updated = await this.screens.assignPlaylist(
      orgId,
      id,
      dto.playlistId,
      this.screenOwnershipFor(actor),
    );

    // Re-read via getScreen so the after-name JOIN matches the before snapshot.
    const after = await this.adminContent.getScreen(id);

    this.logger.log(
      'Admin ' + actor.email + ' set screen ' + id + ' playlist to ' +
        (updated.currentPlaylistId ?? 'NULL') + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.ASSIGN_SCREEN_CONTENT,
      targetType: 'screen',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: after.name,
        before: {
          playlistId: before.currentPlaylistId,
          playlistName: before.currentPlaylistName,
        },
        after: {
          playlistId: after.currentPlaylistId,
          playlistName: after.currentPlaylistName,
        },
      },
      ip: actor.ip,
    });

    return after;
  }

  /**
   * Admin emergency-override set/clear. Discovers the org, reuses the tenant
   * `ScreensService.setEmergencyOverride` (which runs both SSRF guards on a
   * non-null URL and pushes the takeover to the live player) with the
   * SUPER_ADMIN bypass. The tenant service takes a `ScreenAuditActor`
   * (`{ userId, label }`) for its OWN org-scoped audit row; we ALSO write a
   * platform audit row here. Audited as ASSIGN_SCREEN_CONTENT — setting a
   * full-screen takeover IS a change to what the screen is playing, so it reads
   * as a content assignment rather than a settings edit.
   */
  async setScreenEmergencyOverride(
    id: string,
    dto: EmergencyOverrideDto,
    actor: AdminEditorActor,
  ): Promise<AdminScreenDetail> {
    const before = await this.loadScreenOrThrow(id);
    const orgId = before.organizationId;

    await this.screens.setEmergencyOverride(
      orgId,
      id,
      dto.url,
      { userId: actor.userId, label: actor.email },
      this.screenOwnershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' ' +
        (dto.url === null ? 'cleared' : 'set') +
        ' emergency override for screen ' + id + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.ASSIGN_SCREEN_CONTENT,
      targetType: 'screen',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: before.name,
        before: { emergencyOverrideUrl: before.emergencyOverrideUrl },
        after: { emergencyOverrideUrl: dto.url },
      },
      ip: actor.ip,
    });

    return this.adminContent.getScreen(id);
  }

  // ============================================================
  // Playlist editing (cross-org, audited) — Increment 3b
  // ============================================================
  //
  // Playlists are FORM-based (no canvas, no version column), so — like screens
  // — there is no adapter seam: these are plain metadata / item writes. Each
  // discovers the playlist's owning org by bare id, delegates to the tenant
  // {@link PlaylistsService} scoped to that org with the SUPER_ADMIN ownership
  // bypass (so a playlist created by another user does not 404 on the
  // per-client filter), audits ONE EDIT_PLAYLIST row with a before/after
  // snapshot, and returns the refreshed {@link AdminPlaylistDetail} (via
  // adminContent.getPlaylist) so the admin form re-renders. Reorder's two-phase
  // (playlist_id, position) transaction lives INSIDE the tenant reorderItems —
  // the admin path just delegates to it. Additive only: no tenant playlist
  // behaviour changes; last-writer-wins (no optimistic concurrency — playlists
  // have no version column).

  /**
   * Admin playlist-metadata update (name / description / default duration +
   * transition). Discovers the org, reuses the tenant `PlaylistsService.update`
   * with the SUPER_ADMIN bypass (its signature is `(orgId, id, dto, ownership?)`
   * — NO userId slot), audits the before/after name + item count + defaults
   * snapshot, and returns the refreshed detail.
   */
  async updatePlaylistMeta(
    id: string,
    dto: UpdatePlaylistDto,
    actor: AdminEditorActor,
  ): Promise<AdminPlaylistDetail> {
    const before = await this.loadPlaylistOrThrow(id);
    const orgId = before.organizationId;

    const updated = await this.playlists.update(
      orgId,
      id,
      dto,
      this.playlistOwnershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' updated playlist ' + id + ' metadata in org ' +
        orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_PLAYLIST,
      targetType: 'playlist',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: {
          name: before.name,
          description: before.description,
          defaultItemDurationSeconds: before.defaults?.itemDurationSeconds ?? null,
        },
        after: {
          name: updated.name,
          description: updated.description,
          defaultItemDurationSeconds: updated.defaults?.itemDurationSeconds ?? null,
        },
      },
      ip: actor.ip,
    });

    return this.adminContent.getPlaylist(id);
  }

  /**
   * Admin playlist item append. Discovers the org, reuses the tenant
   * `PlaylistsService.addItem` with the SUPER_ADMIN bypass (so a composition /
   * design / media owned by ANOTHER user in the org does not 404 on the
   * cross-user content check), audits the before/after item count, and returns
   * the refreshed detail.
   */
  async addPlaylistItem(
    id: string,
    dto: AddPlaylistItemDto,
    actor: AdminEditorActor,
  ): Promise<AdminPlaylistDetail> {
    const before = await this.loadPlaylistOrThrow(id);
    const orgId = before.organizationId;

    await this.playlists.addItem(
      orgId,
      id,
      dto,
      this.playlistOwnershipFor(actor),
    );

    const after = await this.adminContent.getPlaylist(id);

    this.logger.log(
      'Admin ' + actor.email + ' added an item to playlist ' + id +
        ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_PLAYLIST,
      targetType: 'playlist',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: after.name,
        before: { itemCount: before.itemCount },
        after: { itemCount: after.itemCount },
      },
      ip: actor.ip,
    });

    return after;
  }

  /**
   * Admin playlist item update (per-item duration / transition / advance).
   * Discovers the org, reuses the tenant `PlaylistsService.updateItem` with the
   * SUPER_ADMIN bypass, audits the edited item id, and returns the refreshed
   * detail.
   */
  async updatePlaylistItem(
    id: string,
    itemId: string,
    dto: UpdatePlaylistItemDto,
    actor: AdminEditorActor,
  ): Promise<AdminPlaylistDetail> {
    const before = await this.loadPlaylistOrThrow(id);
    const orgId = before.organizationId;

    await this.playlists.updateItem(
      orgId,
      id,
      itemId,
      dto,
      this.playlistOwnershipFor(actor),
    );

    const after = await this.adminContent.getPlaylist(id);

    this.logger.log(
      'Admin ' + actor.email + ' updated item ' + itemId + ' in playlist ' +
        id + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_PLAYLIST,
      targetType: 'playlist',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: after.name,
        before: { itemId, itemCount: before.itemCount },
        after: { itemId, itemCount: after.itemCount },
      },
      ip: actor.ip,
    });

    return after;
  }

  /**
   * Admin playlist item removal. Discovers the org, reuses the tenant
   * `PlaylistsService.removeItem` with the SUPER_ADMIN bypass (which compacts
   * the remaining positions), audits the before/after item count, and returns
   * the refreshed detail so the client re-renders the shortened list.
   */
  async removePlaylistItem(
    id: string,
    itemId: string,
    actor: AdminEditorActor,
  ): Promise<AdminPlaylistDetail> {
    const before = await this.loadPlaylistOrThrow(id);
    const orgId = before.organizationId;

    await this.playlists.removeItem(
      orgId,
      id,
      itemId,
      this.playlistOwnershipFor(actor),
    );

    const after = await this.adminContent.getPlaylist(id);

    this.logger.log(
      'Admin ' + actor.email + ' removed item ' + itemId + ' from playlist ' +
        id + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_PLAYLIST,
      targetType: 'playlist',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: after.name,
        before: { itemId, itemCount: before.itemCount },
        after: { itemId, itemCount: after.itemCount },
      },
      ip: actor.ip,
    });

    return after;
  }

  /**
   * Admin playlist item reorder. Discovers the org, reuses the tenant
   * `PlaylistsService.reorderItems` with the SUPER_ADMIN bypass — the two-phase
   * (push to a disjoint range, then assign) transaction that sidesteps the
   * `(playlist_id, position)` unique constraint lives INSIDE that tenant method,
   * so we never re-implement it here. Audits the new order, returns the
   * refreshed detail.
   */
  async reorderPlaylistItems(
    id: string,
    dto: ReorderPlaylistItemsDto,
    actor: AdminEditorActor,
  ): Promise<AdminPlaylistDetail> {
    // Snapshot the pre-reorder order via getPlaylist (it returns items ordered
    // by position) so the audit before/after is the real id sequence. getPlaylist
    // 404s an unknown id, so it doubles as the cross-org existence check.
    const before = await this.adminContent.getPlaylist(id);
    const orgId = before.organizationId;

    await this.playlists.reorderItems(
      orgId,
      id,
      dto,
      this.playlistOwnershipFor(actor),
    );

    const after = await this.adminContent.getPlaylist(id);

    this.logger.log(
      'Admin ' + actor.email + ' reordered ' + String(dto.itemIds.length) +
        ' item(s) in playlist ' + id + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_PLAYLIST,
      targetType: 'playlist',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: after.name,
        before: { order: before.items.map((it) => it.id) },
        after: { order: after.items.map((it) => it.id) },
      },
      ip: actor.ip,
    });

    return after;
  }

  // ============================================================
  // Composition editing (cross-org, audited) — Increment 3c
  // ============================================================
  //
  // Unlike screens / playlists, the composition editor IS a canvas-like editor,
  // so the web side gets an ADDITIVE adapter seam (mirroring the designer). The
  // backend, though, follows the SAME delegate-to-tenant pattern as the other
  // increments: discover the composition's owning org by bare id, delegate to
  // the tenant {@link CompositionsService} scoped to that org with the
  // SUPER_ADMIN ownership bypass (so a foreign-creator composition does not 404
  // on the per-client filter AND the cross-owner placement-ref check is skipped,
  // matching the design canvas save), audit ONE EDIT_COMPOSITION row with a
  // before/after snapshot, and return the refreshed {@link AdminCompositionDetail}
  // (via adminContent.getComposition) so the editor advances its
  // optimistic-concurrency `expectedVersion` and re-renders. The save is
  // two-phase on the WEB side (metadata then placements); on the API each endpoint
  // is a single delegated call. `last_edited_by_id` is written NULL (the admin is
  // not a tenant `users` row, so writing the admin id violates the FK).

  /**
   * Admin composition placements save. Discovers the org, then reuses the
   * tenant `CompositionsService.savePlacements` scoped to THAT org with a
   * SUPER_ADMIN ownership bypass — so the optimistic-concurrency version check
   * (throws 409 `COMPOSITION_VERSION_CONFLICT` on a mismatch), the
   * cross-owner placement-ref bypass, and the live-binding screen fan-out all
   * run exactly as for a tenant save. Audits the write with a before/after
   * version snapshot and returns the refreshed {@link AdminCompositionDetail}
   * (incl. the new `currentVersion`) so the client advances `expectedVersion`.
   * The 409 propagates UNTOUCHED so the web adapter can surface it the same way
   * the tenant editor does.
   */
  async saveCompositionPlacements(
    id: string,
    dto: AdminSaveCompositionPlacementsDto,
    actor: AdminEditorActor,
  ): Promise<AdminCompositionDetail> {
    const before = await this.loadCompositionOrThrow(id);
    const orgId = before.organizationId;

    // The tenant save DTO is identical in shape; pass it straight through.
    const saveDto: SavePlacementsDto = {
      placements: dto.placements,
      expectedVersion: dto.expectedVersion,
    };

    const updated = await this.compositions.savePlacements(
      orgId,
      AdminEditorService.ADMIN_LAST_EDITED_BY,
      id,
      saveDto,
      this.compositionOwnershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' saved placements for composition ' + id +
        ' in org ' + orgId + ' (v' + String(before.currentVersion) +
        ' -> v' + String(updated.currentVersion) + ')',
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_COMPOSITION,
      targetType: 'composition',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: { currentVersion: before.currentVersion },
        after: { currentVersion: updated.currentVersion },
      },
      ip: actor.ip,
    });

    return this.adminContent.getComposition(id);
  }

  /**
   * Admin composition metadata update (name / background colour / audio track).
   * Discovers the org, reuses the tenant `CompositionsService.update` with the
   * SUPER_ADMIN bypass (its signature is `(orgId, userId, id, dto, ownership?)`
   * — `userId` is the `last_edited_by`, written NULL for an admin), audits the
   * before/after name, and returns the refreshed detail. Dimensions + `isAuto`
   * are NOT in the DTO so they can never be mutated here (they are immutable /
   * agent-only). A metadata write does NOT bump the version, so the client's
   * `expectedVersion` is unaffected.
   */
  async updateCompositionMeta(
    id: string,
    dto: AdminUpdateCompositionDto,
    actor: AdminEditorActor,
  ): Promise<AdminCompositionDetail> {
    const before = await this.loadCompositionOrThrow(id);
    const orgId = before.organizationId;

    const updateDto: UpdateCompositionDto = {};
    if (dto.name !== undefined) updateDto.name = dto.name;
    if (dto.backgroundColor !== undefined) {
      updateDto.backgroundColor = dto.backgroundColor;
    }
    if (dto.audioTrack !== undefined) updateDto.audioTrack = dto.audioTrack;

    const updated = await this.compositions.update(
      orgId,
      AdminEditorService.ADMIN_LAST_EDITED_BY,
      id,
      updateDto,
      this.compositionOwnershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' updated composition ' + id + ' metadata in org ' +
        orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_COMPOSITION,
      targetType: 'composition',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: { name: before.name },
        after: { name: updated.name },
      },
      ip: actor.ip,
    });

    return this.adminContent.getComposition(id);
  }

  // ============================================================
  // Video-wall editing (cross-org, audited) — Increment 3d
  // ============================================================
  //
  // Like the composition editor, the video-wall editor IS a canvas-like editor,
  // so the WEB side gets an ADDITIVE adapter seam (mirroring the designer /
  // composition editors). The backend follows the SAME delegate-to-tenant pattern
  // as the other increments: discover the wall's owning org by bare id, delegate
  // to the tenant {@link VideoWallsService} scoped to that org with the
  // SUPER_ADMIN ownership bypass (so a foreign-creator wall does not 404 on the
  // per-client filter AND the cross-owner media-ref check is skipped, matching the
  // design / composition save), audit ONE EDIT_VIDEOWALL row with a before/after
  // snapshot, and return the refreshed {@link AdminVideoWallDetail} (via
  // adminContent.getVideoWall) so the editor re-renders. Video walls have NO
  // version column — the save is LAST-WRITER-WINS (like playlists), so there is
  // no `expectedVersion` token and no 409 conflict. The wholesale PATCH replaces
  // both JSONB arrays at once; the editor loads the full working copy then
  // saves it. A wall's physical panels are wall-native TILES with their own
  // delegated lifecycle methods below — never part of this PATCH.
  // `last_edited_by_id` is written NULL (the admin is not a tenant `users` row).

  /**
   * Admin video-wall wholesale save. Discovers the wall's org, then reuses the
   * tenant `VideoWallsService.update` scoped to THAT org with a SUPER_ADMIN
   * ownership bypass — so the cross-owner media-ref bypass and the wall-room
   * tile fan-out (`notifyWall`) both run exactly as for a tenant save.
   * The supplied `zones` / `elements` arrays REPLACE the persisted JSONB
   * collections wholesale (the editor sends the full working copy). Audits the
   * write with a before/after zone+element count snapshot and returns the
   * refreshed {@link AdminVideoWallDetail} so the editor re-renders.
   * `last_edited_by_id` is written NULL (the admin is not a tenant `users` FK
   * row).
   */
  async saveVideoWallCanvas(
    id: string,
    dto: AdminSaveVideoWallDto,
    actor: AdminEditorActor,
  ): Promise<AdminVideoWallDetail> {
    const before = await this.loadVideoWallOrThrow(id);
    const orgId = before.organizationId;

    // The tenant update DTO is a superset-compatible shape; pass each present
    // field straight through. Omitted fields leave the persisted value untouched.
    const updateDto: UpdateVideoWallDto = {};
    if (dto.name !== undefined) updateDto.name = dto.name;
    if (dto.virtualW !== undefined) updateDto.virtualW = dto.virtualW;
    if (dto.virtualH !== undefined) updateDto.virtualH = dto.virtualH;
    if (dto.zones !== undefined) updateDto.zones = dto.zones;
    if (dto.elements !== undefined) updateDto.elements = dto.elements;

    const updated = await this.videoWalls.update(
      orgId,
      AdminEditorService.ADMIN_LAST_EDITED_BY,
      id,
      updateDto,
      this.videoWallOwnershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' saved video wall ' + id + ' in org ' + orgId +
        ' (' + String(updated.zones.length) + ' zones, ' +
        String(updated.elements.length) + ' elements)',
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_VIDEOWALL,
      targetType: 'videowall',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: {
          name: before.name,
          zoneCount: before.zones.length,
          elementCount: before.elements.length,
        },
        after: {
          name: updated.name,
          zoneCount: updated.zones.length,
          elementCount: updated.elements.length,
        },
      },
      ip: actor.ip,
    });

    return this.adminContent.getVideoWall(id);
  }

  /**
   * Admin video-wall metadata update (rename only). Discovers the org, reuses the
   * tenant `VideoWallsService.update` with the SUPER_ADMIN bypass (its signature
   * is `(orgId, userId, id, dto, ownership?)` — `userId` is the `last_edited_by`,
   * written NULL for an admin), audits the before/after name, and returns the
   * refreshed detail. A name-only update still triggers the screen fan-out
   * (harmless — the players re-fetch an unchanged layout).
   */
  async updateVideoWallMeta(
    id: string,
    dto: { name?: string },
    actor: AdminEditorActor,
  ): Promise<AdminVideoWallDetail> {
    const before = await this.loadVideoWallOrThrow(id);
    const orgId = before.organizationId;

    const updateDto: UpdateVideoWallDto = {};
    if (dto.name !== undefined) updateDto.name = dto.name;

    const updated = await this.videoWalls.update(
      orgId,
      AdminEditorService.ADMIN_LAST_EDITED_BY,
      id,
      updateDto,
      this.videoWallOwnershipFor(actor),
    );

    this.logger.log(
      'Admin ' + actor.email + ' updated video wall ' + id + ' metadata in org ' +
        orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_VIDEOWALL,
      targetType: 'videowall',
      targetId: id,
      metadata: {
        organizationId: orgId,
        targetLabel: updated.name,
        before: { name: before.name },
        after: { name: updated.name },
      },
      ip: actor.ip,
    });

    return this.adminContent.getVideoWall(id);
  }

  // ============================================================
  // Video-wall TILE editing (cross-org, audited) — P7 cutover
  // ============================================================
  //
  // Since the cutover a wall's physical panels are wall-native TILES, so the
  // admin video-wall editor manages tiles instead of screen bindings. Same
  // delegate-to-tenant pattern as every other increment: discover the wall's
  // owning org by bare id, delegate to the tenant {@link VideoWallTilesService}
  // scoped to that org (its reads are wall+org-isolated, and tenant walls have
  // no per-creator filter on tiles, so no extra bypass plumbing is needed),
  // audit ONE EDIT_VIDEOWALL row per mutation with a before/after snapshot,
  // and return the tenant {@link VideoWallTileResponseDto} wire shape the
  // editor already consumes. Reads are not audited (matching the other
  // cross-org listings).

  /**
   * Cross-org TILE listing for the admin video-wall editor — the tiles of ONE
   * wall in the tenant `VideoWallTile` wire shape (never the device/token
   * columns). Discovers the wall's org by bare id, then delegates to the
   * tenant `VideoWallTilesService.listTiles` scoped to that org.
   */
  async listVideoWallTiles(
    wallId: string,
    actor: AdminEditorActor,
  ): Promise<VideoWallTileResponseDto[]> {
    void actor;
    const wall = await this.loadVideoWallOrThrow(wallId);
    const tiles = await this.videoWallTiles.listTiles(
      wall.organizationId,
      wallId,
    );
    return tiles.map((t) => VideoWallTileResponseDto.from(t));
  }

  /**
   * Admin tile create (parity with the tenant editor's add-tile). Discovers
   * the wall's org, delegates to the tenant `VideoWallTilesService.createTile`
   * (slug allocation, aspect-derived resolution, and non-overlapping
   * auto-tiled viewport all run exactly as for a tenant create; the actor id
   * lands in the tile's opaque, FK-free `created_by_user_id` provenance
   * stamp), audits the write, and returns the created tile.
   */
  async createVideoWallTile(
    wallId: string,
    dto: CreateVideoWallTileDto,
    actor: AdminEditorActor,
  ): Promise<VideoWallTileResponseDto> {
    const wall = await this.loadVideoWallOrThrow(wallId);
    const orgId = wall.organizationId;

    const created = await this.videoWallTiles.createTile(
      orgId,
      actor.userId,
      wallId,
      dto,
    );

    this.logger.log(
      'Admin ' + actor.email + ' created tile ' + created.id + ' on video wall ' +
        wallId + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_VIDEOWALL,
      targetType: 'videowall',
      targetId: wallId,
      metadata: {
        organizationId: orgId,
        targetLabel: wall.name,
        before: { tileId: null },
        after: { tileId: created.id, tileName: created.name },
      },
      ip: actor.ip,
    });

    return VideoWallTileResponseDto.from(created);
  }

  /**
   * Admin tile patch (geometry / name / aspect / physical / order / enabled).
   * Discovers the wall's org, delegates to the tenant
   * `VideoWallTilesService.updateTile` (aspect changes recompute the native
   * resolution exactly as for a tenant patch), audits the before/after
   * geometry snapshot, and returns the refreshed tile.
   */
  async updateVideoWallTile(
    wallId: string,
    tileId: string,
    dto: UpdateVideoWallTileDto,
    actor: AdminEditorActor,
  ): Promise<VideoWallTileResponseDto> {
    const wall = await this.loadVideoWallOrThrow(wallId);
    const orgId = wall.organizationId;

    const before = await this.videoWallTiles.getTile(orgId, wallId, tileId);
    const beforeSnapshot = {
      tileId,
      name: before.name,
      viewport: before.viewport,
      enabled: before.enabled,
    };

    const updated = await this.videoWallTiles.updateTile(
      orgId,
      actor.userId,
      wallId,
      tileId,
      dto,
    );

    this.logger.log(
      'Admin ' + actor.email + ' updated tile ' + tileId + ' on video wall ' +
        wallId + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_VIDEOWALL,
      targetType: 'videowall',
      targetId: wallId,
      metadata: {
        organizationId: orgId,
        targetLabel: wall.name,
        before: beforeSnapshot,
        after: {
          tileId,
          name: updated.name,
          viewport: updated.viewport,
          enabled: updated.enabled,
        },
      },
      ip: actor.ip,
    });

    return VideoWallTileResponseDto.from(updated);
  }

  /**
   * Admin tile delete. Discovers the wall's org, delegates to the tenant
   * `VideoWallTilesService.removeTile`, and audits the removed tile's
   * identity so the trail records exactly which panel was dropped.
   */
  async removeVideoWallTile(
    wallId: string,
    tileId: string,
    actor: AdminEditorActor,
  ): Promise<void> {
    const wall = await this.loadVideoWallOrThrow(wallId);
    const orgId = wall.organizationId;

    const before = await this.videoWallTiles.getTile(orgId, wallId, tileId);

    await this.videoWallTiles.removeTile(orgId, wallId, tileId);

    this.logger.log(
      'Admin ' + actor.email + ' deleted tile ' + tileId + ' from video wall ' +
        wallId + ' in org ' + orgId,
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.EDIT_VIDEOWALL,
      targetType: 'videowall',
      targetId: wallId,
      metadata: {
        organizationId: orgId,
        targetLabel: wall.name,
        before: { tileId, tileName: before.name },
        after: { tileId: null },
      },
      ip: actor.ip,
    });
  }

  /**
   * Map a freshly-saved {@link Design} entity onto the {@link AdminDesignDetail}
   * wire shape the admin editor already loads — so a save response is
   * shape-identical to a `GET /admin/designs/:id`, letting the client reuse
   * the same hydration path. Org name + owner are intentionally left empty:
   * the editor only consumes `currentVersion` / `name` / `canvasData` from a
   * save response, and the page header carries the org context separately.
   */
  private toDetail(design: Design): AdminDesignDetail {
    return {
      organizationId: design.organizationId,
      organizationName: '',
      owner: null,
      id: design.id,
      name: design.name,
      description: design.description,
      status: design.status,
      width: design.width,
      height: design.height,
      canvasData: design.canvasData,
      currentVersion: design.currentVersion,
      disabledAt: design.disabledAt ? design.disabledAt.toISOString() : null,
      disabledReason: design.disabledReason,
      createdAt: design.createdAt.toISOString(),
      updatedAt: design.updatedAt.toISOString(),
    };
  }
}
