import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { ListScreensQueryDto } from '../dto/list-screens-query.dto';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Unit tests for the LEFT JOIN on {@link ScreensService.findAll} and
 * {@link ScreensService.findOne} that exposes `currentPlaylistName`
 * alongside `currentPlaylistId` without an N+1 follow-up call.
 *
 * Phase 7: screens resolve content through a Playlist (the legacy direct
 * `currentDesignId` / `currentLivestreamUrl` slots were dropped), so the
 * read-path join hydrates the playlist name. The test stubs the screen
 * repository's query builder directly — value here is contract-level:
 * findAll/findOne return a hydrated entity with the right
 * currentPlaylistName for each of the three FK states (assigned + present,
 * unassigned, orphaned).
 */
describe('ScreensService — currentPlaylistName hydration on read paths', () => {
  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? '11111111-1111-4111-8111-111111111111';
    s.organizationId = overrides.organizationId ?? 'org-1';
    s.name = overrides.name ?? 'Lobby';
    s.slug = overrides.slug ?? 'lobby';
    s.orientation = overrides.orientation ?? ScreenOrientation.LANDSCAPE;
    s.resolutionW = overrides.resolutionW ?? 1920;
    s.resolutionH = overrides.resolutionH ?? 1080;
    s.status = overrides.status ?? ScreenStatus.ONLINE;
    s.tokenHash = overrides.tokenHash ?? null;
    s.lastSeenAt = overrides.lastSeenAt ?? null;
    s.lastIp = overrides.lastIp ?? null;
    s.userAgent = overrides.userAgent ?? null;
    s.currentGroupId = overrides.currentGroupId ?? null;
    s.currentPlaylistId = overrides.currentPlaylistId ?? null;
    s.metadata = overrides.metadata ?? {};
    s.createdAt = overrides.createdAt ?? new Date('2026-04-25T00:00:00.000Z');
    s.updatedAt = overrides.updatedAt ?? new Date('2026-04-25T00:00:00.000Z');
    return s;
  }

  /**
   * Build a fluent QueryBuilder mock that records which method was called
   * and resolves `getRawAndEntities` / `getCount` from the supplied
   * fixtures. Every chainable method returns `this`.
   */
  function makeQueryBuilder(fixtures: {
    entities: Screen[];
    raw: Array<{ s_currentPlaylistName: string | null }>;
    count: number;
  }): Record<string, unknown> {
    const qb: Record<string, unknown> = {};
    const chain = [
      'leftJoin',
      'addSelect',
      'where',
      'andWhere',
      'orderBy',
      'skip',
      'take',
    ] as const;
    for (const m of chain) {
      qb[m] = jest.fn(() => qb);
    }
    qb.getRawAndEntities = jest.fn(async () => ({
      entities: fixtures.entities,
      raw: fixtures.raw,
    }));
    qb.getCount = jest.fn(async () => fixtures.count);
    return qb;
  }

  function makeService(opts: {
    listFixture?: {
      entities: Screen[];
      raw: Array<{ s_currentPlaylistName: string | null }>;
      count: number;
    };
    findOneFixture?: {
      entities: Screen[];
      raw: Array<{ s_currentPlaylistName: string | null }>;
    };
  }): ScreensService {
    const screenRepo = {
      // findAll calls createQueryBuilder twice (rows + count); findOne once.
      // We hand back distinct stubs in call order so we can assert per-builder.
      createQueryBuilder: jest.fn(),
    } as unknown as Repository<Screen>;

    let call = 0;
    (screenRepo.createQueryBuilder as jest.Mock).mockImplementation(() => {
      call += 1;
      if (opts.findOneFixture) {
        return makeQueryBuilder({ ...opts.findOneFixture, count: 0 });
      }
      // listFixture path: first builder = rows, second = count.
      const lf = opts.listFixture!;
      if (call === 1) {
        return makeQueryBuilder({ entities: lf.entities, raw: lf.raw, count: lf.count });
      }
      return makeQueryBuilder({ entities: [], raw: [], count: lf.count });
    });

    // The remaining injected dependencies are not exercised on these read
    // paths; cast through unknown to satisfy the strict constructor types
    // while keeping the test minimal.
    return new ScreensService(
      screenRepo,
      {} as never, // layoutRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      {} as never, // config
      {} as never, // alertRepo (P2)
    );
  }

  function makeQuery(): ListScreensQueryDto {
    const q = new ListScreensQueryDto();
    q.page = 1;
    q.pageSize = 20;
    return q;
  }

  describe('findAll', () => {
    it('hydrates currentPlaylistName from the LEFT JOIN row when a playlist is assigned', async () => {
      const screenWithPlaylist = buildScreen({
        id: 'screen-with-playlist',
        currentPlaylistId: 'playlist-1',
      });
      const svc = makeService({
        listFixture: {
          entities: [screenWithPlaylist],
          raw: [{ s_currentPlaylistName: 'Lobby Loop' }],
          count: 1,
        },
      });

      const result = await svc.findAll('org-1', makeQuery());

      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('screen-with-playlist');
      expect(result.data[0].currentPlaylistId).toBe('playlist-1');
      expect(result.data[0].currentPlaylistName).toBe('Lobby Loop');
      expect(result.meta.total).toBe(1);
    });

    it('returns currentPlaylistName=null for a screen with no current playlist', async () => {
      const screenWithout = buildScreen({
        id: 'screen-no-playlist',
        currentPlaylistId: null,
      });
      const svc = makeService({
        listFixture: {
          entities: [screenWithout],
          raw: [{ s_currentPlaylistName: null }],
          count: 1,
        },
      });

      const result = await svc.findAll('org-1', makeQuery());

      expect(result.data[0].currentPlaylistId).toBeNull();
      expect(result.data[0].currentPlaylistName).toBeNull();
    });

    it('returns currentPlaylistName=null when the FK is orphaned (LEFT JOIN miss)', async () => {
      // Simulates a row where currentPlaylistId still points at a playlist
      // that has since been deleted. The LEFT JOIN yields a NULL on the
      // playlist side; the service must coerce that to null instead of
      // letting `undefined` leak through to the DTO.
      const orphan = buildScreen({
        id: 'screen-orphan-fk',
        currentPlaylistId: '00000000-0000-4000-8000-000000000000',
      });
      const svc = makeService({
        listFixture: {
          entities: [orphan],
          raw: [{ s_currentPlaylistName: null }],
          count: 1,
        },
      });

      const result = await svc.findAll('org-1', makeQuery());

      expect(result.data[0].currentPlaylistId).toBe('00000000-0000-4000-8000-000000000000');
      expect(result.data[0].currentPlaylistName).toBeNull();
    });
  });

  describe('findOne', () => {
    it('hydrates currentPlaylistName when the joined playlist exists', async () => {
      const screen = buildScreen({
        id: 'screen-detail',
        currentPlaylistId: 'playlist-9',
      });
      const svc = makeService({
        findOneFixture: {
          entities: [screen],
          raw: [{ s_currentPlaylistName: 'Hero Promo' }],
        },
      });

      const result = await svc.findOne('org-1', 'screen-detail');

      expect(result.id).toBe('screen-detail');
      expect(result.currentPlaylistName).toBe('Hero Promo');
    });

    it('returns currentPlaylistName=null when no playlist is assigned', async () => {
      const screen = buildScreen({
        id: 'screen-detail-empty',
        currentPlaylistId: null,
      });
      const svc = makeService({
        findOneFixture: {
          entities: [screen],
          raw: [{ s_currentPlaylistName: null }],
        },
      });

      const result = await svc.findOne('org-1', 'screen-detail-empty');

      expect(result.currentPlaylistName).toBeNull();
    });

    it('returns currentPlaylistName=null when the FK is orphaned and does not throw', async () => {
      const screen = buildScreen({
        id: 'screen-detail-orphan',
        currentPlaylistId: '00000000-0000-4000-8000-000000000000',
      });
      const svc = makeService({
        findOneFixture: {
          entities: [screen],
          raw: [{ s_currentPlaylistName: null }],
        },
      });

      const result = await svc.findOne('org-1', 'screen-detail-orphan');

      expect(result.currentPlaylistId).toBe('00000000-0000-4000-8000-000000000000');
      expect(result.currentPlaylistName).toBeNull();
    });

    it('still throws NotFoundException when the screen itself is missing', async () => {
      const svc = makeService({
        findOneFixture: { entities: [], raw: [] },
      });

      await expect(svc.findOne('org-1', 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
