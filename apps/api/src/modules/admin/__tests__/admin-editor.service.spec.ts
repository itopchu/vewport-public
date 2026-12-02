import 'reflect-metadata';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import {
  CompositionStatus,
  DesignStatus,
  PlatformAuditAction,
  ScreenOrientation,
  ScreenStatus,
  SortOrder,
} from '@vewport/shared-types';
import {
  AdminEditorService,
  type AdminEditorActor,
} from '../admin-editor.service';
import type { Design } from '../../designs/entities/design.entity';
import type { DesignsService } from '../../designs/designs.service';
import type { ScreensService } from '../../screens/screens.service';
import type { PlaylistsService } from '../../playlists/playlists.service';
import type { CompositionsService } from '../../compositions/compositions.service';
import type { VideoWallsService } from '../../video-walls/video-walls.service';
import type { VideoWallTilesService } from '../../video-walls/video-wall-tiles.service';
import type { MediaService } from '../../media/media.service';
import type { MediaUrlSigner } from '../../media/services/media-url-signer.service';
import type { PlatformAuditService } from '../platform-audit.service';
import type { AdminContentService } from '../admin-content.service';
import type { Screen } from '../../screens/entities/screen.entity';
import type { ScreenGroup } from '../../screen-groups/entities/screen-group.entity';
import type { Playlist } from '../../playlists/entities/playlist.entity';
import type { Composition } from '../../compositions/entities/composition.entity';
import type { VideoWall } from '../../video-walls/entities/video-wall.entity';
import type {
  AdminCompositionDetail,
  AdminPlaylistDetail,
  AdminScreenDetail,
  AdminVideoWallDetail,
} from '../types/admin-content-rows';

/**
 * Admin EDITOR write service. Covers the contract the admin-console designer
 * relies on: a cross-org id lookup that discovers the owning org, delegation
 * to the tenant DesignsService with a SUPER_ADMIN ownership bypass (so the
 * version check + screen fan-out still run), an EDIT_DESIGN audit row with
 * actor + IP + before/after, a 404 for an unknown id, the 409 version
 * conflict propagating untouched, and the signed media listing.
 */
describe('AdminEditorService', () => {
  const ORG = 'org-9';
  const ACTOR: AdminEditorActor = {
    userId: 'admin-7',
    email: 'fixture-account-12@example.invalid',
    ip: '198.51.100.4',
  };

  interface Mocks {
    designRepo: { findOne: jest.Mock };
    screenRepo: { findOne: jest.Mock };
    screenGroupRepo: { findOne: jest.Mock };
    playlistRepo: { findOne: jest.Mock };
    compositionRepo: { findOne: jest.Mock };
    videoWallRepo: { findOne: jest.Mock };
    designs: {
      saveCanvas: jest.Mock;
      update: jest.Mock;
      enqueueThumbnail: jest.Mock;
    };
    screens: {
      update: jest.Mock;
      assignGroup: jest.Mock;
      assignPlaylist: jest.Mock;
      setEmergencyOverride: jest.Mock;
    };
    playlists: {
      update: jest.Mock;
      addItem: jest.Mock;
      updateItem: jest.Mock;
      removeItem: jest.Mock;
      reorderItems: jest.Mock;
    };
    compositions: {
      savePlacements: jest.Mock;
      update: jest.Mock;
    };
    videoWalls: {
      update: jest.Mock;
    };
    videoWallTiles: {
      listTiles: jest.Mock;
      createTile: jest.Mock;
      getTile: jest.Mock;
      updateTile: jest.Mock;
      removeTile: jest.Mock;
    };
    media: { findAll: jest.Mock };
    signer: { signAsset: jest.Mock };
    audit: { record: jest.Mock };
    adminContent: {
      getScreen: jest.Mock;
      getPlaylist: jest.Mock;
      getComposition: jest.Mock;
      getVideoWall: jest.Mock;
    };
  }

  function makeMocks(): Mocks {
    return {
      designRepo: { findOne: jest.fn() },
      screenRepo: { findOne: jest.fn() },
      screenGroupRepo: { findOne: jest.fn() },
      playlistRepo: { findOne: jest.fn() },
      compositionRepo: { findOne: jest.fn() },
      videoWallRepo: { findOne: jest.fn() },
      designs: {
        saveCanvas: jest.fn(),
        update: jest.fn(),
        enqueueThumbnail: jest.fn(async () => undefined),
      },
      screens: {
        update: jest.fn(),
        assignGroup: jest.fn(),
        assignPlaylist: jest.fn(),
        setEmergencyOverride: jest.fn(),
      },
      playlists: {
        update: jest.fn(),
        addItem: jest.fn(),
        updateItem: jest.fn(),
        removeItem: jest.fn(async () => undefined),
        reorderItems: jest.fn(async () => []),
      },
      compositions: {
        savePlacements: jest.fn(),
        update: jest.fn(),
      },
      videoWalls: {
        update: jest.fn(),
      },
      videoWallTiles: {
        listTiles: jest.fn(async () => []),
        createTile: jest.fn(),
        getTile: jest.fn(),
        updateTile: jest.fn(),
        removeTile: jest.fn(async () => undefined),
      },
      media: { findAll: jest.fn() },
      signer: { signAsset: jest.fn() },
      audit: { record: jest.fn(async () => true) },
      adminContent: {
        getScreen: jest.fn(),
        getPlaylist: jest.fn(),
        getComposition: jest.fn(),
        getVideoWall: jest.fn(),
      },
    };
  }

  function makeService(m: Mocks): AdminEditorService {
    return new AdminEditorService(
      m.designRepo as unknown as Repository<Design>,
      m.screenRepo as unknown as Repository<Screen>,
      m.screenGroupRepo as unknown as Repository<ScreenGroup>,
      m.playlistRepo as unknown as Repository<Playlist>,
      m.compositionRepo as unknown as Repository<Composition>,
      m.videoWallRepo as unknown as Repository<VideoWall>,
      m.designs as unknown as DesignsService,
      m.screens as unknown as ScreensService,
      m.playlists as unknown as PlaylistsService,
      m.compositions as unknown as CompositionsService,
      m.videoWalls as unknown as VideoWallsService,
      m.videoWallTiles as unknown as VideoWallTilesService,
      m.media as unknown as MediaService,
      m.signer as unknown as MediaUrlSigner,
      m.audit as unknown as PlatformAuditService,
      m.adminContent as unknown as AdminContentService,
    );
  }

  /** A minimal canvas-save DTO; the canvas blob is opaque to this service. */
  function saveDto(
    expectedVersion: number,
  ): Parameters<AdminEditorService['saveDesignCanvas']>[1] {
    return {
      canvasData: { width: 1920, height: 1080, objects: [] },
      animationData: null,
      expectedVersion,
    } as unknown as Parameters<AdminEditorService['saveDesignCanvas']>[1];
  }

  function designRow(over: Partial<Design> = {}): Design {
    return {
      id: 'd-1',
      organizationId: ORG,
      name: 'Welcome',
      description: null,
      status: DesignStatus.DRAFT,
      width: 1920,
      height: 1080,
      canvasData: { width: 1920, height: 1080, objects: [] },
      currentVersion: 4,
      disabledAt: null,
      disabledReason: null,
      createdAt: new Date('2026-06-20T00:00:00Z'),
      updatedAt: new Date('2026-06-21T00:00:00Z'),
      ...over,
    } as unknown as Design;
  }

  /** A minimal screen row; only the fields the audit snapshot reads matter. */
  function screenRow(over: Partial<Screen> = {}): Screen {
    return {
      id: 's-1',
      organizationId: ORG,
      name: 'Lobby',
      slug: 'lobby-1',
      orientation: ScreenOrientation.LANDSCAPE,
      resolutionW: 1920,
      resolutionH: 1080,
      currentGroupId: null,
      currentPlaylistId: null,
      emergencyOverrideUrl: null,
      ...over,
    } as unknown as Screen;
  }

  /** A minimal AdminScreenDetail returned by the (mocked) getScreen reader. */
  function screenDetail(over: Partial<AdminScreenDetail> = {}): AdminScreenDetail {
    return {
      organizationId: ORG,
      organizationName: 'Acme',
      owner: null,
      id: 's-1',
      name: 'Lobby',
      slug: 'lobby-1',
      status: ScreenStatus.ONLINE,
      orientation: ScreenOrientation.LANDSCAPE,
      resolutionW: 1920,
      resolutionH: 1080,
      enabled: true,
      paired: true,
      moderationDisabledAt: null,
      moderationDisabledReason: null,
      currentPlaylistId: null,
      currentPlaylistName: null,
      currentGroupId: null,
      emergencyOverrideUrl: null,
      lastSeenAt: null,
      tokenIssuedAt: null,
      isSample: false,
      createdAt: '2026-06-20T00:00:00.000Z',
      updatedAt: '2026-06-21T00:00:00.000Z',
      ...over,
    } as AdminScreenDetail;
  }

  /** A minimal playlist row; only fields the audit snapshot reads matter. */
  function playlistRow(over: Partial<Playlist> = {}): Playlist {
    return {
      id: 'pl-1',
      organizationId: ORG,
      name: 'Lobby rotation',
      description: null,
      itemCount: 2,
      totalDurationSeconds: 20,
      defaults: { itemDurationSeconds: 10, transition: { type: 'fade', durationMs: 400 } },
      createdByUserId: 'u-2',
      ...over,
    } as unknown as Playlist;
  }

  /** A minimal AdminPlaylistDetail returned by the (mocked) getPlaylist reader. */
  function playlistDetail(over: Partial<AdminPlaylistDetail> = {}): AdminPlaylistDetail {
    return {
      organizationId: ORG,
      organizationName: 'Acme',
      owner: null,
      id: 'pl-1',
      name: 'Lobby rotation',
      description: null,
      itemCount: 2,
      totalDurationSeconds: 20,
      defaultItemDurationSeconds: 10,
      items: [
        {
          id: 'it-1',
          position: 0,
          compositionId: 'c-1',
          compositionName: 'Welcome',
          durationSeconds: 10,
          transitionOverride: null,
          advance: null,
        },
        {
          id: 'it-2',
          position: 1,
          compositionId: 'c-2',
          compositionName: 'Promo',
          durationSeconds: 10,
          transitionOverride: null,
          advance: null,
        },
      ],
      createdAt: '2026-06-20T00:00:00.000Z',
      updatedAt: '2026-06-21T00:00:00.000Z',
      ...over,
    } as AdminPlaylistDetail;
  }

  /** A minimal composition row; only fields the audit snapshot reads matter. */
  function compositionRow(over: Partial<Composition> = {}): Composition {
    return {
      id: 'c-1',
      organizationId: ORG,
      name: 'Welcome',
      description: null,
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      placements: [],
      audioTrack: null,
      status: CompositionStatus.DRAFT,
      currentVersion: 3,
      isAuto: false,
      createdById: 'u-2',
      lastEditedById: 'u-2',
      ...over,
    } as unknown as Composition;
  }

  /** A minimal AdminCompositionDetail returned by the (mocked) getComposition. */
  function compositionDetail(
    over: Partial<AdminCompositionDetail> = {},
  ): AdminCompositionDetail {
    return {
      organizationId: ORG,
      organizationName: 'Acme',
      owner: null,
      id: 'c-1',
      name: 'Welcome',
      description: null,
      status: CompositionStatus.DRAFT,
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      placements: [],
      audioTrack: null,
      currentVersion: 3,
      isAuto: false,
      resolved: null,
      disabledAt: null,
      disabledReason: null,
      createdAt: '2026-06-20T00:00:00.000Z',
      updatedAt: '2026-06-21T00:00:00.000Z',
      ...over,
    } as AdminCompositionDetail;
  }

  describe('saveDesignCanvas', () => {
    it('looks up the org cross-org, delegates with isSuperAdmin, audits before/after, returns the new version', async () => {
      const m = makeMocks();
      m.designRepo.findOne.mockResolvedValue(designRow({ currentVersion: 4 }));
      m.designs.saveCanvas.mockResolvedValue(
        designRow({ currentVersion: 5, name: 'Welcome' }),
      );
      const service = makeService(m);

      const res = await service.saveDesignCanvas('d-1', saveDto(4), ACTOR);

      // Delegates to the tenant service scoped to the discovered org, with the
      // SUPER_ADMIN ownership bypass. last_edited_by is NULL — the admin is not
      // a tenant `users` row (writing the admin id violates the FK).
      expect(m.designs.saveCanvas).toHaveBeenCalledWith(
        ORG,
        null,
        'd-1',
        expect.objectContaining({ expectedVersion: 4 }),
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      // Audit row carries actor, IP, target, and a before/after version diff.
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_DESIGN,
          actorUserId: ACTOR.userId,
          targetType: 'design',
          targetId: 'd-1',
          ip: ACTOR.ip,
          metadata: expect.objectContaining({
            organizationId: ORG,
            before: { currentVersion: 4 },
            after: { currentVersion: 5 },
          }),
        }),
      );
      expect(res.currentVersion).toBe(5);
    });

    it('throws 404 for an unknown id and never delegates or audits', async () => {
      const m = makeMocks();
      m.designRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.saveDesignCanvas('missing', saveDto(1), ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.designs.saveCanvas).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('propagates the tenant 409 version conflict (and writes no audit row)', async () => {
      const m = makeMocks();
      m.designRepo.findOne.mockResolvedValue(designRow({ currentVersion: 9 }));
      m.designs.saveCanvas.mockRejectedValue(
        new ConflictException({ code: 'DESIGN_VERSION_CONFLICT' }),
      );
      const service = makeService(m);

      await expect(
        service.saveDesignCanvas('d-1', saveDto(4), ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('updateDesignMeta', () => {
    it('renames cross-org via the tenant update + audits the name diff', async () => {
      const m = makeMocks();
      m.designRepo.findOne.mockResolvedValue(designRow({ name: 'Old' }));
      m.designs.update.mockResolvedValue(designRow({ name: 'New' }));
      const service = makeService(m);

      const res = await service.updateDesignMeta(
        'd-1',
        { name: 'New' },
        ACTOR,
      );

      expect(m.designs.update).toHaveBeenCalledWith(
        ORG,
        null,
        'd-1',
        { name: 'New' },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_DESIGN,
          metadata: expect.objectContaining({
            before: { name: 'Old' },
            after: { name: 'New' },
          }),
        }),
      );
      expect(res.name).toBe('New');
    });
  });

  describe('uploadDesignThumbnail', () => {
    it('discovers the org and delegates to enqueueThumbnail with the SUPER_ADMIN bypass; no audit row', async () => {
      const m = makeMocks();
      m.designRepo.findOne.mockResolvedValue(designRow());
      const service = makeService(m);

      await service.uploadDesignThumbnail('d-1', 'AAAA', ACTOR);

      expect(m.designs.enqueueThumbnail).toHaveBeenCalledWith(
        ORG,
        'd-1',
        'AAAA',
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      // A thumbnail is a derived preview, not content — never audited.
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('throws 404 for an unknown id and never enqueues', async () => {
      const m = makeMocks();
      m.designRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.uploadDesignThumbnail('missing', 'AAAA', ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.designs.enqueueThumbnail).not.toHaveBeenCalled();
    });
  });

  describe('listOrgMedia', () => {
    it('lists the target org with the SUPER_ADMIN bypass and signs every row', async () => {
      const m = makeMocks();
      const asset = {
        id: 'm-1',
        organizationId: ORG,
        fileName: 'logo.png',
        originalName: 'logo.png',
        mediaType: 'image',
        mimeType: 'image/png',
        fileSize: 1234,
        width: 100,
        height: 100,
        duration: null,
        url: 'stored://logo',
        thumbnailUrl: null,
        storageKey: 'k/logo.png',
        checksumSha256: null,
        externalUrl: null,
        tags: [],
        status: 'ready',
        uploadedByUserId: 'u-2',
        createdAt: new Date('2026-06-20T00:00:00Z'),
        updatedAt: new Date('2026-06-20T00:00:00Z'),
        renditions: [],
        hlsManifestKey: null,
        transcodeStatus: 'skipped',
      };
      m.media.findAll.mockResolvedValue({
        data: [asset],
        nextCursor: 'cur-2',
        hasMore: true,
        pageSize: 24,
      });
      m.signer.signAsset.mockResolvedValue({
        url: 'signed://logo',
        thumbnailUrl: null,
        hlsManifestUrl: null,
        renditions: [],
        optimizedVariants: undefined,
      });
      const service = makeService(m);

      const res = await service.listOrgMedia(
        ORG,
        { pageSize: 24, sortOrder: SortOrder.DESC },
        ACTOR,
      );

      expect(m.media.findAll).toHaveBeenCalledWith(
        ORG,
        { pageSize: 24, sortOrder: SortOrder.DESC },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.signer.signAsset).toHaveBeenCalledTimes(1);
      expect(res.data[0]?.url).toBe('signed://logo');
      expect(res.meta).toEqual({ nextCursor: 'cur-2', hasMore: true, pageSize: 24 });
    });
  });

  // ============================================================
  // Screen editing (Increment 3a)
  // ============================================================

  describe('updateScreen', () => {
    it('discovers the org, delegates with isSuperAdmin (no userId slot), audits before/after, returns the refreshed detail', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue(
        screenRow({ name: 'Lobby', slug: 'lobby-1', resolutionW: 1920 }),
      );
      m.screens.update.mockResolvedValue(
        screenRow({ name: 'Lobby North', slug: 'lobby-north', resolutionW: 3840 }),
      );
      m.adminContent.getScreen.mockResolvedValue(
        screenDetail({ name: 'Lobby North', slug: 'lobby-north', resolutionW: 3840 }),
      );
      const service = makeService(m);

      const res = await service.updateScreen(
        's-1',
        { name: 'Lobby North' },
        ACTOR,
      );

      // ScreensService.update is (orgId, id, dto, ownership) — NO userId slot.
      // The SUPER_ADMIN bypass MUST be passed (unclaimed-pool screens 404 otherwise).
      expect(m.screens.update).toHaveBeenCalledWith(
        ORG,
        's-1',
        { name: 'Lobby North' },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_SCREEN,
          actorUserId: ACTOR.userId,
          targetType: 'screen',
          targetId: 's-1',
          ip: ACTOR.ip,
          metadata: expect.objectContaining({
            organizationId: ORG,
            before: expect.objectContaining({
              name: 'Lobby',
              slug: 'lobby-1',
              resolutionW: 1920,
            }),
            after: expect.objectContaining({
              name: 'Lobby North',
              slug: 'lobby-north',
              resolutionW: 3840,
            }),
          }),
        }),
      );
      expect(res.name).toBe('Lobby North');
    });

    it('throws 404 for an unknown id and never delegates or audits', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.updateScreen('missing', { name: 'x' }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.screens.update).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('assignScreenGroup', () => {
    it('delegates with isSuperAdmin, resolves group names, audits the group diff', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue(screenRow({ currentGroupId: null }));
      m.screens.assignGroup.mockResolvedValue(
        screenRow({ currentGroupId: 'g-2' }),
      );
      // groupNameOrNull: before group is null (no lookup), after group g-2 resolves.
      m.screenGroupRepo.findOne.mockResolvedValue({ name: 'Entrance' });
      m.adminContent.getScreen.mockResolvedValue(
        screenDetail({ currentGroupId: 'g-2' }),
      );
      const service = makeService(m);

      const res = await service.assignScreenGroup('s-1', { groupId: 'g-2' }, ACTOR);

      expect(m.screens.assignGroup).toHaveBeenCalledWith(
        ORG,
        's-1',
        'g-2',
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.ASSIGN_SCREEN_GROUP,
          targetType: 'screen',
          targetId: 's-1',
          metadata: expect.objectContaining({
            before: { groupId: null, groupName: null },
            after: { groupId: 'g-2', groupName: 'Entrance' },
          }),
        }),
      );
      expect(res.currentGroupId).toBe('g-2');
    });

    it('throws 404 for an unknown id and never delegates', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.assignScreenGroup('missing', { groupId: null }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.screens.assignGroup).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('assignScreenPlaylist', () => {
    it('delegates with isSuperAdmin, audits the playlist diff via getScreen names', async () => {
      const m = makeMocks();
      // before snapshot + after re-read both come from getScreen.
      m.adminContent.getScreen
        .mockResolvedValueOnce(
          screenDetail({ currentPlaylistId: null, currentPlaylistName: null }),
        )
        .mockResolvedValueOnce(
          screenDetail({ currentPlaylistId: 'pl-9', currentPlaylistName: 'Promo' }),
        );
      m.screens.assignPlaylist.mockResolvedValue(
        screenRow({ currentPlaylistId: 'pl-9' }),
      );
      const service = makeService(m);

      const res = await service.assignScreenPlaylist(
        's-1',
        { playlistId: 'pl-9' },
        ACTOR,
      );

      expect(m.screens.assignPlaylist).toHaveBeenCalledWith(
        ORG,
        's-1',
        'pl-9',
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.ASSIGN_SCREEN_CONTENT,
          targetType: 'screen',
          targetId: 's-1',
          metadata: expect.objectContaining({
            before: { playlistId: null, playlistName: null },
            after: { playlistId: 'pl-9', playlistName: 'Promo' },
          }),
        }),
      );
      expect(res.currentPlaylistId).toBe('pl-9');
    });

    it('throws 404 for an unknown id (getScreen) and never delegates', async () => {
      const m = makeMocks();
      m.adminContent.getScreen.mockRejectedValue(
        new NotFoundException('Screen missing not found'),
      );
      const service = makeService(m);

      await expect(
        service.assignScreenPlaylist('missing', { playlistId: null }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.screens.assignPlaylist).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('setScreenEmergencyOverride', () => {
    it('delegates with the ScreenAuditActor + isSuperAdmin and audits the override diff', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue(
        screenRow({ emergencyOverrideUrl: null }),
      );
      m.screens.setEmergencyOverride.mockResolvedValue(
        screenRow({ emergencyOverrideUrl: 'https://alert.example.com' }),
      );
      m.adminContent.getScreen.mockResolvedValue(
        screenDetail({ emergencyOverrideUrl: 'https://alert.example.com' }),
      );
      const service = makeService(m);

      const res = await service.setScreenEmergencyOverride(
        's-1',
        { url: 'https://alert.example.com' },
        ACTOR,
      );

      // The tenant service takes a ScreenAuditActor ({ userId, label }) AND the
      // SUPER_ADMIN ownership bypass as the LAST arg.
      expect(m.screens.setEmergencyOverride).toHaveBeenCalledWith(
        ORG,
        's-1',
        'https://alert.example.com',
        { userId: ACTOR.userId, label: ACTOR.email },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.ASSIGN_SCREEN_CONTENT,
          targetType: 'screen',
          targetId: 's-1',
          metadata: expect.objectContaining({
            before: { emergencyOverrideUrl: null },
            after: { emergencyOverrideUrl: 'https://alert.example.com' },
          }),
        }),
      );
      expect(res.emergencyOverrideUrl).toBe('https://alert.example.com');
    });

    it('throws 404 for an unknown id and never delegates or audits', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.setScreenEmergencyOverride('missing', { url: null }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.screens.setEmergencyOverride).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // Playlist editing (Increment 3b)
  // ============================================================
  //
  // Playlists are form-based (no canvas, no version control). Each method
  // discovers the org by bare id, delegates to the tenant PlaylistsService with
  // the SUPER_ADMIN bypass (its signature is `(orgId, id, dto, ownership?)` —
  // NO userId slot), audits ONE EDIT_PLAYLIST row with a before/after snapshot,
  // and returns the refreshed AdminPlaylistDetail via getPlaylist.

  describe('updatePlaylistMeta', () => {
    it('discovers the org, delegates with isSuperAdmin, audits before/after, returns the refreshed detail', async () => {
      const m = makeMocks();
      m.playlistRepo.findOne.mockResolvedValue(
        playlistRow({ name: 'Old', description: 'old desc' }),
      );
      m.playlists.update.mockResolvedValue(
        playlistRow({ name: 'New', description: 'new desc' }),
      );
      m.adminContent.getPlaylist.mockResolvedValue(
        playlistDetail({ name: 'New', description: 'new desc' }),
      );
      const service = makeService(m);

      const res = await service.updatePlaylistMeta(
        'pl-1',
        { name: 'New', description: 'new desc' },
        ACTOR,
      );

      // PlaylistsService.update is (orgId, id, dto, ownership) — NO userId slot.
      // The SUPER_ADMIN bypass MUST be passed (foreign-creator playlists 404).
      expect(m.playlists.update).toHaveBeenCalledWith(
        ORG,
        'pl-1',
        { name: 'New', description: 'new desc' },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_PLAYLIST,
          actorUserId: ACTOR.userId,
          targetType: 'playlist',
          targetId: 'pl-1',
          ip: ACTOR.ip,
          metadata: expect.objectContaining({
            organizationId: ORG,
            before: expect.objectContaining({ name: 'Old', description: 'old desc' }),
            after: expect.objectContaining({ name: 'New', description: 'new desc' }),
          }),
        }),
      );
      expect(res.name).toBe('New');
    });

    it('throws 404 for an unknown id and never delegates or audits', async () => {
      const m = makeMocks();
      m.playlistRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.updatePlaylistMeta('missing', { name: 'x' }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.playlists.update).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('addPlaylistItem', () => {
    it('delegates with isSuperAdmin, audits the item-count diff, returns the refreshed detail', async () => {
      const m = makeMocks();
      m.playlistRepo.findOne.mockResolvedValue(playlistRow({ itemCount: 1 }));
      m.playlists.addItem.mockResolvedValue({ id: 'it-new' });
      m.adminContent.getPlaylist.mockResolvedValue(playlistDetail({ itemCount: 2 }));
      const service = makeService(m);

      const res = await service.addPlaylistItem(
        'pl-1',
        { compositionId: 'c-9' },
        ACTOR,
      );

      expect(m.playlists.addItem).toHaveBeenCalledWith(
        ORG,
        'pl-1',
        { compositionId: 'c-9' },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_PLAYLIST,
          targetType: 'playlist',
          targetId: 'pl-1',
          metadata: expect.objectContaining({
            before: { itemCount: 1 },
            after: { itemCount: 2 },
          }),
        }),
      );
      expect(res.itemCount).toBe(2);
    });

    it('throws 404 for an unknown id and never delegates or audits', async () => {
      const m = makeMocks();
      m.playlistRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.addPlaylistItem('missing', { compositionId: 'c-9' }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.playlists.addItem).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('updatePlaylistItem', () => {
    it('delegates with isSuperAdmin, audits EDIT_PLAYLIST, returns the refreshed detail', async () => {
      const m = makeMocks();
      m.playlistRepo.findOne.mockResolvedValue(playlistRow());
      m.playlists.updateItem.mockResolvedValue({ id: 'it-1' });
      m.adminContent.getPlaylist.mockResolvedValue(playlistDetail());
      const service = makeService(m);

      const res = await service.updatePlaylistItem(
        'pl-1',
        'it-1',
        { durationSecondsOverride: 30 },
        ACTOR,
      );

      expect(m.playlists.updateItem).toHaveBeenCalledWith(
        ORG,
        'pl-1',
        'it-1',
        { durationSecondsOverride: 30 },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_PLAYLIST,
          targetType: 'playlist',
          targetId: 'pl-1',
          metadata: expect.objectContaining({
            before: expect.objectContaining({ itemId: 'it-1' }),
            after: expect.objectContaining({ itemId: 'it-1' }),
          }),
        }),
      );
      expect(res.id).toBe('pl-1');
    });

    it('throws 404 for an unknown playlist id and never delegates', async () => {
      const m = makeMocks();
      m.playlistRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.updatePlaylistItem('missing', 'it-1', { durationSecondsOverride: 5 }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.playlists.updateItem).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('removePlaylistItem', () => {
    it('delegates with isSuperAdmin, audits the item-count diff, returns the refreshed detail', async () => {
      const m = makeMocks();
      m.playlistRepo.findOne.mockResolvedValue(playlistRow({ itemCount: 2 }));
      m.adminContent.getPlaylist.mockResolvedValue(playlistDetail({ itemCount: 1 }));
      const service = makeService(m);

      const res = await service.removePlaylistItem('pl-1', 'it-2', ACTOR);

      expect(m.playlists.removeItem).toHaveBeenCalledWith(
        ORG,
        'pl-1',
        'it-2',
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_PLAYLIST,
          targetType: 'playlist',
          targetId: 'pl-1',
          metadata: expect.objectContaining({
            before: { itemId: 'it-2', itemCount: 2 },
            after: { itemId: 'it-2', itemCount: 1 },
          }),
        }),
      );
      expect(res.itemCount).toBe(1);
    });

    it('throws 404 for an unknown playlist id and never delegates', async () => {
      const m = makeMocks();
      m.playlistRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.removePlaylistItem('missing', 'it-2', ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.playlists.removeItem).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('reorderPlaylistItems', () => {
    it('delegates to the tenant reorder with isSuperAdmin (no re-implemented transaction), audits the order diff', async () => {
      const m = makeMocks();
      // before snapshot + after re-read both come from getPlaylist.
      m.adminContent.getPlaylist
        .mockResolvedValueOnce(playlistDetail()) // before: [it-1, it-2]
        .mockResolvedValueOnce(
          playlistDetail({
            items: [
              {
                id: 'it-2',
                position: 0,
                compositionId: 'c-2',
                compositionName: 'Promo',
                durationSeconds: 10,
                transitionOverride: null,
                advance: null,
              },
              {
                id: 'it-1',
                position: 1,
                compositionId: 'c-1',
                compositionName: 'Welcome',
                durationSeconds: 10,
                transitionOverride: null,
                advance: null,
              },
            ],
          }),
        );
      const service = makeService(m);

      const res = await service.reorderPlaylistItems(
        'pl-1',
        { itemIds: ['it-2', 'it-1'] },
        ACTOR,
      );

      expect(m.playlists.reorderItems).toHaveBeenCalledWith(
        ORG,
        'pl-1',
        { itemIds: ['it-2', 'it-1'] },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_PLAYLIST,
          targetType: 'playlist',
          targetId: 'pl-1',
          metadata: expect.objectContaining({
            before: { order: ['it-1', 'it-2'] },
            after: { order: ['it-2', 'it-1'] },
          }),
        }),
      );
      expect(res.items.map((it) => it.id)).toEqual(['it-2', 'it-1']);
    });

    it('throws 404 for an unknown id (getPlaylist) and never delegates', async () => {
      const m = makeMocks();
      m.adminContent.getPlaylist.mockRejectedValue(
        new NotFoundException('Playlist missing not found'),
      );
      const service = makeService(m);

      await expect(
        service.reorderPlaylistItems('missing', { itemIds: ['it-1'] }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.playlists.reorderItems).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // Composition editing (Increment 3c)
  // ============================================================
  //
  // The composition editor is canvas-like (the web side gets an adapter seam),
  // but the API follows the same delegate-to-tenant pattern. Each method
  // discovers the org by bare id, delegates to CompositionsService with the
  // SUPER_ADMIN bypass — `last_edited_by` is NULL (admin is not a tenant user),
  // its signature is `(orgId, userId, id, dto, ownership?)` like designs —
  // audits ONE EDIT_COMPOSITION row, and returns the refreshed detail via
  // getComposition. The 409 version conflict propagates untouched.

  describe('saveCompositionPlacements', () => {
    it('looks up the org cross-org, delegates with null lastEditedBy + isSuperAdmin, audits before/after version, returns the refreshed detail', async () => {
      const m = makeMocks();
      m.compositionRepo.findOne.mockResolvedValue(
        compositionRow({ currentVersion: 3 }),
      );
      m.compositions.savePlacements.mockResolvedValue(
        compositionRow({ currentVersion: 4, name: 'Welcome' }),
      );
      m.adminContent.getComposition.mockResolvedValue(
        compositionDetail({ currentVersion: 4, name: 'Welcome' }),
      );
      const service = makeService(m);

      const res = await service.saveCompositionPlacements(
        'c-1',
        { placements: [], expectedVersion: 3 },
        ACTOR,
      );

      // CompositionsService.savePlacements is (orgId, userId, id, dto, ownership)
      // — userId is NULL for an admin (FK), and the SUPER_ADMIN bypass MUST be
      // passed (foreign-creator compositions 404 + the placement-ref check is
      // skipped) — the #1 bug otherwise.
      expect(m.compositions.savePlacements).toHaveBeenCalledWith(
        ORG,
        null,
        'c-1',
        expect.objectContaining({ expectedVersion: 3 }),
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_COMPOSITION,
          actorUserId: ACTOR.userId,
          targetType: 'composition',
          targetId: 'c-1',
          ip: ACTOR.ip,
          metadata: expect.objectContaining({
            organizationId: ORG,
            before: { currentVersion: 3 },
            after: { currentVersion: 4 },
          }),
        }),
      );
      expect(res.currentVersion).toBe(4);
    });

    it('throws 404 for an unknown id and never delegates or audits', async () => {
      const m = makeMocks();
      m.compositionRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.saveCompositionPlacements(
          'missing',
          { placements: [], expectedVersion: 1 },
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.compositions.savePlacements).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('propagates the tenant 409 version conflict (and writes no audit row)', async () => {
      const m = makeMocks();
      m.compositionRepo.findOne.mockResolvedValue(
        compositionRow({ currentVersion: 9 }),
      );
      m.compositions.savePlacements.mockRejectedValue(
        new ConflictException({ code: 'COMPOSITION_VERSION_CONFLICT' }),
      );
      const service = makeService(m);

      await expect(
        service.saveCompositionPlacements(
          'c-1',
          { placements: [], expectedVersion: 3 },
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('updateCompositionMeta', () => {
    it('renames cross-org via the tenant update (null lastEditedBy + isSuperAdmin) + audits the name diff', async () => {
      const m = makeMocks();
      m.compositionRepo.findOne.mockResolvedValue(compositionRow({ name: 'Old' }));
      m.compositions.update.mockResolvedValue(compositionRow({ name: 'New' }));
      m.adminContent.getComposition.mockResolvedValue(
        compositionDetail({ name: 'New' }),
      );
      const service = makeService(m);

      const res = await service.updateCompositionMeta(
        'c-1',
        { name: 'New', backgroundColor: '#101010' },
        ACTOR,
      );

      expect(m.compositions.update).toHaveBeenCalledWith(
        ORG,
        null,
        'c-1',
        { name: 'New', backgroundColor: '#101010' },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_COMPOSITION,
          targetType: 'composition',
          targetId: 'c-1',
          metadata: expect.objectContaining({
            before: { name: 'Old' },
            after: { name: 'New' },
          }),
        }),
      );
      expect(res.name).toBe('New');
    });

    it('throws 404 for an unknown id and never delegates or audits', async () => {
      const m = makeMocks();
      m.compositionRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.updateCompositionMeta('missing', { name: 'x' }, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.compositions.update).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  // ─────────────────────────── video walls ───────────────────────────

  /** A minimal VideoWall row; the audit snapshot reads name + array lengths. */
  function videoWallRow(over: Partial<VideoWall> = {}): VideoWall {
    return {
      id: 'vw-1',
      organizationId: ORG,
      name: 'Lobby Wall',
      virtualW: 3840,
      virtualH: 1080,
      zones: [],
      elements: [],
      ...over,
    } as unknown as VideoWall;
  }

  function videoWallDetail(
    over: Partial<AdminVideoWallDetail> = {},
  ): AdminVideoWallDetail {
    return {
      organizationId: ORG,
      organizationName: 'Acme',
      owner: null,
      id: 'vw-1',
      name: 'Lobby Wall',
      virtualW: 3840,
      virtualH: 1080,
      zones: [],
      elements: [],
      tileCount: 0,
      disabledAt: null,
      disabledReason: null,
      createdAt: '2026-06-20T00:00:00.000Z',
      updatedAt: '2026-06-21T00:00:00.000Z',
      ...over,
    } as unknown as AdminVideoWallDetail;
  }

  /** A wholesale video-wall save DTO; the JSONB arrays are opaque to this service. */
  function saveVwDto(): Parameters<AdminEditorService['saveVideoWallCanvas']>[1] {
    return {
      name: 'Lobby Wall',
      virtualW: 3840,
      virtualH: 1080,
      zones: [{}],
      elements: [{}, {}],
    } as unknown as Parameters<AdminEditorService['saveVideoWallCanvas']>[1];
  }

  describe('saveVideoWallCanvas', () => {
    it('delegates the wholesale save cross-org (null lastEditedBy + isSuperAdmin) + audits the layout diff', async () => {
      const m = makeMocks();
      m.videoWallRepo.findOne.mockResolvedValue(videoWallRow());
      m.videoWalls.update.mockResolvedValue(
        videoWallRow({
          zones: [{}] as unknown as VideoWall['zones'],
          elements: [{}, {}] as unknown as VideoWall['elements'],
        }),
      );
      m.adminContent.getVideoWall.mockResolvedValue(videoWallDetail());
      const service = makeService(m);

      const res = await service.saveVideoWallCanvas('vw-1', saveVwDto(), ACTOR);

      // Delegated to the tenant service with last_edited_by NULL + the bypass.
      expect(m.videoWalls.update).toHaveBeenCalledWith(
        ORG,
        null,
        'vw-1',
        expect.objectContaining({ name: 'Lobby Wall', virtualW: 3840 }),
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_VIDEOWALL,
          targetType: 'videowall',
          targetId: 'vw-1',
          metadata: expect.objectContaining({
            after: expect.objectContaining({
              zoneCount: 1,
              elementCount: 2,
            }),
          }),
        }),
      );
      expect(res.name).toBe('Lobby Wall');
    });

    it('throws 404 for an unknown id and never delegates or audits', async () => {
      const m = makeMocks();
      m.videoWallRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.saveVideoWallCanvas('missing', saveVwDto(), ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.videoWalls.update).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('updateVideoWallMeta', () => {
    it('renames cross-org (null lastEditedBy + isSuperAdmin) + audits the name diff', async () => {
      const m = makeMocks();
      m.videoWallRepo.findOne.mockResolvedValue(videoWallRow({ name: 'Old' }));
      m.videoWalls.update.mockResolvedValue(videoWallRow({ name: 'New' }));
      m.adminContent.getVideoWall.mockResolvedValue(videoWallDetail({ name: 'New' }));
      const service = makeService(m);

      const res = await service.updateVideoWallMeta('vw-1', { name: 'New' }, ACTOR);

      expect(m.videoWalls.update).toHaveBeenCalledWith(
        ORG,
        null,
        'vw-1',
        { name: 'New' },
        { userId: ACTOR.userId, isSuperAdmin: true },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_VIDEOWALL,
          targetType: 'videowall',
          metadata: expect.objectContaining({
            before: { name: 'Old' },
            after: { name: 'New' },
          }),
        }),
      );
      expect(res.name).toBe('New');
    });
  });

  // ---- Video-wall TILES (P7 cutover: the admin editor manages tiles, not
  // ---- screen bindings) ----------------------------------------------------

  describe('video-wall tiles (cross-org passthrough)', () => {
    /** A persisted-tile fixture satisfying VideoWallTileResponseDto.from. */
    function tileRow(over: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        id: 'tile-1',
        videoWallId: 'vw-1',
        organizationId: ORG,
        name: 'Panel A',
        slug: 'lobby-wall-panel-a',
        aspectW: 16,
        aspectH: 9,
        resolutionW: 1920,
        resolutionH: 1080,
        orientation: ScreenOrientation.LANDSCAPE,
        viewport: { x: 0, y: 0, w: 1920, h: 1080 },
        physical: null,
        positionIndex: 0,
        status: 'unpaired',
        enabled: true,
        lastSeenAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-01T00:00:00.000Z'),
        ...over,
      };
    }

    it('listVideoWallTiles discovers the org by bare wall id and delegates to the tenant listTiles', async () => {
      const m = makeMocks();
      m.videoWallRepo.findOne.mockResolvedValue(videoWallRow());
      m.videoWallTiles.listTiles.mockResolvedValue([tileRow()]);
      const service = makeService(m);

      const res = await service.listVideoWallTiles('vw-1', ACTOR);

      expect(m.videoWallTiles.listTiles).toHaveBeenCalledWith(ORG, 'vw-1');
      expect(res).toHaveLength(1);
      expect(res[0]?.id).toBe('tile-1');
      // A read is not audited (matches the other cross-org listings).
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('listVideoWallTiles 404s for an unknown wall and never touches the tenant service', async () => {
      const m = makeMocks();
      m.videoWallRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);

      await expect(
        service.listVideoWallTiles('missing', ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.videoWallTiles.listTiles).not.toHaveBeenCalled();
    });

    it('createVideoWallTile delegates with the discovered org + actor id and audits the create', async () => {
      const m = makeMocks();
      m.videoWallRepo.findOne.mockResolvedValue(videoWallRow());
      m.videoWallTiles.createTile.mockResolvedValue(tileRow());
      const service = makeService(m);
      const dto = { name: 'Panel A', aspectW: 16, aspectH: 9 } as Parameters<
        AdminEditorService['createVideoWallTile']
      >[1];

      const res = await service.createVideoWallTile('vw-1', dto, ACTOR);

      expect(m.videoWallTiles.createTile).toHaveBeenCalledWith(
        ORG,
        ACTOR.userId,
        'vw-1',
        dto,
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_VIDEOWALL,
          targetType: 'videowall',
          targetId: 'vw-1',
          metadata: expect.objectContaining({
            before: { tileId: null },
            after: expect.objectContaining({ tileId: 'tile-1' }),
          }),
        }),
      );
      expect(res.id).toBe('tile-1');
    });

    it('updateVideoWallTile audits a before/after geometry snapshot and returns the refreshed tile', async () => {
      const m = makeMocks();
      m.videoWallRepo.findOne.mockResolvedValue(videoWallRow());
      m.videoWallTiles.getTile.mockResolvedValue(tileRow({ name: 'Old name' }));
      m.videoWallTiles.updateTile.mockResolvedValue(tileRow({ name: 'New name' }));
      const service = makeService(m);
      const dto = { name: 'New name' } as Parameters<
        AdminEditorService['updateVideoWallTile']
      >[2];

      const res = await service.updateVideoWallTile('vw-1', 'tile-1', dto, ACTOR);

      expect(m.videoWallTiles.updateTile).toHaveBeenCalledWith(
        ORG,
        ACTOR.userId,
        'vw-1',
        'tile-1',
        dto,
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_VIDEOWALL,
          metadata: expect.objectContaining({
            before: expect.objectContaining({ name: 'Old name' }),
            after: expect.objectContaining({ name: 'New name' }),
          }),
        }),
      );
      expect(res.name).toBe('New name');
    });

    it('removeVideoWallTile deletes via the tenant service and audits the removed identity', async () => {
      const m = makeMocks();
      m.videoWallRepo.findOne.mockResolvedValue(videoWallRow());
      m.videoWallTiles.getTile.mockResolvedValue(tileRow());
      const service = makeService(m);

      await service.removeVideoWallTile('vw-1', 'tile-1', ACTOR);

      expect(m.videoWallTiles.removeTile).toHaveBeenCalledWith(ORG, 'vw-1', 'tile-1');
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.EDIT_VIDEOWALL,
          targetType: 'videowall',
          targetId: 'vw-1',
        }),
      );
    });
  });
});
