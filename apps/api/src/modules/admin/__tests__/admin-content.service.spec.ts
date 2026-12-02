import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { AdminContentService } from '../admin-content.service';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { VideoWall } from '../../video-walls/entities/video-wall.entity';
import type { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';
import type { Playlist } from '../../playlists/entities/playlist.entity';
import type { PlaylistItem } from '../../playlists/entities/playlist-item.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { Composition } from '../../compositions/entities/composition.entity';
import type { PreviewRecording } from '../../preview-recordings/entities/preview-recording.entity';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { User } from '../../users/entities/user.entity';
import type { MediaUrlSigner } from '../../media/services/media-url-signer.service';
import type { CompositionsService } from '../../compositions/compositions.service';
import type { PreviewRecordingsService } from '../../preview-recordings/preview-recordings.service';
import type { AdminContentQueryDto } from '../dto/admin-content-query.dto';

/**
 * Cross-org SUPER_ADMIN read service. These tests cover the two NEW listings
 * (compositions / recordings) and one detail getter (media), mirroring the
 * mock-repo style of admin-moderation.service.spec.ts. We stub the query
 * builder for the list paths and the repository `findOne` for the detail path.
 */
describe('AdminContentService', () => {
  const ORG = 'org-1';
  const ORG_NAME = 'Acme Signage';

  /** A chainable query-builder stub whose terminal call returns `result`. */
  function makeQb(result: unknown): unknown {
    const qb: Record<string, unknown> = {};
    for (const m of [
      'innerJoin',
      'leftJoin',
      'select',
      'addSelect',
      'orderBy',
      'addOrderBy',
      'take',
      'andWhere',
      'where',
    ]) {
      qb[m] = jest.fn(() => qb);
    }
    qb['getRawAndEntities'] = jest.fn(async () => result);
    return qb;
  }

  /** Loosely-typed repo/service mocks (mirrors admin-moderation.service.spec). */
  interface Deps {
    mediaRepo: { findOne: jest.Mock };
    designRepo: { findOne: jest.Mock };
    videoWallRepo: Record<string, never>;
    videoWallTileRepo: Record<string, never>;
    playlistRepo: Record<string, never>;
    playlistItemRepo: Record<string, never>;
    screenRepo: Record<string, never>;
    compositionRepo: { createQueryBuilder: jest.Mock };
    recordingRepo: { createQueryBuilder: jest.Mock };
    orgRepo: { findOne: jest.Mock };
    userRepo: { findOne: jest.Mock };
    signer: { signMainAndThumbnail: jest.Mock };
    compositions: Record<string, never>;
    recordings: Record<string, never>;
  }

  function makeDeps(): Deps {
    return {
      mediaRepo: { findOne: jest.fn() },
      designRepo: { findOne: jest.fn() },
      videoWallRepo: {},
      videoWallTileRepo: {},
      playlistRepo: {},
      playlistItemRepo: {},
      screenRepo: {},
      compositionRepo: { createQueryBuilder: jest.fn() },
      recordingRepo: { createQueryBuilder: jest.fn() },
      orgRepo: { findOne: jest.fn() },
      userRepo: { findOne: jest.fn() },
      signer: { signMainAndThumbnail: jest.fn() },
      compositions: {},
      recordings: {},
    };
  }

  function makeService(d: Deps): AdminContentService {
    const config = {
      get: jest.fn(() => 'signagecraft'),
    } as unknown as ConfigService<EnvConfig, true>;
    return new AdminContentService(
      d.mediaRepo as unknown as Repository<MediaAsset>,
      d.designRepo as unknown as Repository<Design>,
      d.videoWallRepo as unknown as Repository<VideoWall>,
      d.videoWallTileRepo as unknown as Repository<VideoWallTile>,
      d.playlistRepo as unknown as Repository<Playlist>,
      d.playlistItemRepo as unknown as Repository<PlaylistItem>,
      d.screenRepo as unknown as Repository<Screen>,
      d.compositionRepo as unknown as Repository<Composition>,
      d.recordingRepo as unknown as Repository<PreviewRecording>,
      d.orgRepo as unknown as Repository<Organization>,
      d.userRepo as unknown as Repository<User>,
      d.signer as unknown as MediaUrlSigner,
      d.compositions as unknown as CompositionsService,
      d.recordings as unknown as PreviewRecordingsService,
      config,
    );
  }

  const QUERY: AdminContentQueryDto = { pageSize: 24 };

  describe('listCompositions', () => {
    it('maps the cross-org row incl. placementCount + owner, and paginates', async () => {
      const d = makeDeps();
      const entity = {
        id: 'c-1',
        name: 'Welcome',
        status: 'published',
        organizationId: ORG,
        createdAt: new Date('2026-06-20T00:00:00Z'),
        updatedAt: new Date('2026-06-21T00:00:00Z'),
      };
      const raw = {
        org_name: ORG_NAME,
        owner_id: 'u-1',
        owner_email: 'creator@acme.test',
        owner_first_name: 'Cre',
        owner_last_name: 'Ator',
        placement_count: 3,
      };
      d.compositionRepo.createQueryBuilder.mockReturnValue(
        makeQb({ entities: [entity], raw: [raw] }),
      );

      const service = makeService(d);
      const page = await service.listCompositions(QUERY);

      expect(page.data).toHaveLength(1);
      expect(page.data[0]).toMatchObject({
        id: 'c-1',
        name: 'Welcome',
        organizationName: ORG_NAME,
        placementCount: 3,
        owner: { id: 'u-1', email: 'creator@acme.test' },
      });
      expect(page.hasMore).toBe(false);
      expect(page.nextCursor).toBeNull();
    });
  });

  describe('listRecordings', () => {
    it('maps source/status, converts durationMs→seconds, and carries designerUserId as owner', async () => {
      const d = makeDeps();
      const entity = {
        id: 'r-1',
        name: 'Lobby capture',
        source: 'screen_capture',
        status: 'ready',
        durationMs: 12_400,
        sizeBytes: 5_000_000,
        designerUserId: 'u-9',
        organizationId: ORG,
        createdAt: new Date('2026-06-22T00:00:00Z'),
      };
      const raw = { org_name: ORG_NAME };
      d.recordingRepo.createQueryBuilder.mockReturnValue(
        makeQb({ entities: [entity], raw: [raw] }),
      );

      const service = makeService(d);
      const page = await service.listRecordings(QUERY);

      expect(page.data[0]).toMatchObject({
        id: 'r-1',
        name: 'Lobby capture',
        sourceType: 'screen_capture',
        status: 'ready',
        durationSeconds: 12, // 12_400ms rounds to 12s
        fileSize: 5_000_000,
        designerUserId: 'u-9',
        organizationName: ORG_NAME,
      });
    });
  });

  describe('getMedia (detail)', () => {
    it('404s when no asset exists in any org', async () => {
      const d = makeDeps();
      d.mediaRepo.findOne.mockResolvedValue(null);
      const service = makeService(d);
      await expect(service.getMedia('nope')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns the full row with a freshly signed url + thumbnail + org/owner context', async () => {
      const d = makeDeps();
      const asset = {
        id: 'm-1',
        fileName: 'banner.png',
        originalName: 'banner.png',
        mediaType: 'image',
        mimeType: 'image/png',
        fileSize: 2048,
        status: 'ready',
        width: 1920,
        height: 1080,
        duration: null,
        storageKey: 'raw/org-1/m-1.png',
        thumbnailUrl: 'https://cdn/thumb.jpg',
        externalUrl: null,
        disabledAt: null,
        disabledReason: null,
        organizationId: ORG,
        uploadedByUserId: 'u-1',
        createdAt: new Date('2026-06-20T00:00:00Z'),
        updatedAt: new Date('2026-06-20T00:00:00Z'),
      };
      d.mediaRepo.findOne.mockResolvedValue(asset);
      d.signer.signMainAndThumbnail.mockResolvedValue({
        url: 'https://signed/main.png',
        thumbnailUrl: 'https://signed/thumb.jpg',
        expiresAt: Date.now() + 3600_000,
      });
      d.orgRepo.findOne.mockResolvedValue({ id: ORG, name: ORG_NAME });
      d.userRepo.findOne.mockResolvedValue({
        id: 'u-1',
        email: 'up@acme.test',
        firstName: 'Up',
        lastName: 'Loader',
      });

      const service = makeService(d);
      const detail = await service.getMedia('m-1');

      expect(d.signer.signMainAndThumbnail).toHaveBeenCalledWith(asset);
      expect(detail).toMatchObject({
        id: 'm-1',
        fileName: 'banner.png',
        url: 'https://signed/main.png',
        thumbnailUrl: 'https://signed/thumb.jpg',
        organizationName: ORG_NAME,
        owner: { id: 'u-1', email: 'up@acme.test' },
      });
    });
  });
});
