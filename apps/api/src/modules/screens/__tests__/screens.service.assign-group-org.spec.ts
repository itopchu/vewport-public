import { NotFoundException } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';
import { UpdateScreenDto } from '../dto/update-screen.dto';

/**
 * FIX 2 regression (Rule 6 tenant isolation) — a caller-supplied
 * `currentGroupId` that belongs to ANOTHER org must not stick. The
 * `screens.current_group_id` FK carries no org component, so referential
 * integrity alone would accept a cross-tenant group id;
 * `ScreensService.assertGroupInOrg` 404s it before the write. Covers both the
 * `assignGroup` (POST :id/group) and `update` (PATCH :id) paths.
 */
describe('ScreensService — group org-scope (FIX 2)', () => {
  const ORG_ID = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';
  const GROUP_ID = '33333333-3333-4333-8333-333333333333';

  function buildScreen(): Screen {
    const s = new Screen();
    s.id = SCREEN_ID;
    s.organizationId = ORG_ID;
    s.siteId = 'site-main-0000-0000-0000-000000000001';
    s.name = 'Lobby';
    s.slug = 'lobby';
    s.orientation = ScreenOrientation.LANDSCAPE;
    s.resolutionW = 1920;
    s.resolutionH = 1080;
    s.status = ScreenStatus.ONLINE;
    s.enabled = true;
    s.forceFullscreen = false;
    s.tokenHash = null;
    s.tokenIssuedAt = null;
    s.lastSeenAt = null;
    s.lastIp = null;
    s.userAgent = null;
    s.currentGroupId = null;
    s.currentPlaylistId = null;
    s.currentKioskAppId = null;
    s.emergencyOverrideUrl = null;
    s.metadata = {};
    s.createdAt = new Date('2026-07-21T00:00:00.000Z');
    s.updatedAt = new Date('2026-07-21T00:00:00.000Z');
    return s;
  }

  function makeSvc(groupRow: { id: string } | null): {
    svc: ScreensService;
    save: jest.Mock;
    query: jest.Mock;
  } {
    const screen = buildScreen();
    // findOne() resolves via a query builder (mirror the kiosk-app-site spec).
    const qb = {
      leftJoin: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getRawAndEntities: jest.fn(async () => ({
        entities: [screen],
        raw: [{ s_currentPlaylistName: null }],
      })),
    };
    const save = jest.fn(async (s: Screen) => s);
    // assertGroupInOrg's scoped existence query: [] ⇒ foreign/missing group.
    const query = jest.fn(async () => (groupRow ? [groupRow] : []));
    const screenRepo = {
      createQueryBuilder: jest.fn(() => qb),
      save,
      manager: { query },
    };
    // Lightweight transaction adapter; mutation-transaction.spec owns rollback/interleaving proof.
    const manager = Object.assign({}, Reflect.get(screenRepo, 'manager'), {
      queryRunner: { isTransactionActive: true }, getRepository: () => screenRepo,
    });
    Object.assign(manager, { transaction: async <T>(work: (value: EntityManager) => Promise<T>) => work(manager as unknown as EntityManager) });
    Object.assign(screenRepo, { manager });

    const svc = new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      {} as never, // videoWallRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      {} as never, // gateway
      {} as never, // playlistsLookup
      {} as never, // schedulesLookup
      {} as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      { get: jest.fn(() => false) } as never, // config
      {} as never, // alertRepo
    );
    return { svc, save, query };
  }

  it('assignGroup 404s a foreign group id and does not persist', async () => {
    const { svc, save } = makeSvc(null);
    await expect(
      svc.assignGroup(ORG_ID, SCREEN_ID, GROUP_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(save).not.toHaveBeenCalled();
  });

  it('assignGroup scopes the group existence check to the org', async () => {
    const { svc, query } = makeSvc({ id: GROUP_ID });
    await svc.assignGroup(ORG_ID, SCREEN_ID, GROUP_ID);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('screen_groups'), [
      GROUP_ID,
      ORG_ID,
    ]);
  });

  it('assignGroup binds a same-org group', async () => {
    const { svc, save } = makeSvc({ id: GROUP_ID });
    const saved = await svc.assignGroup(ORG_ID, SCREEN_ID, GROUP_ID);
    expect(saved.currentGroupId).toBe(GROUP_ID);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('assignGroup(null) clears without a group check', async () => {
    const { svc, save, query } = makeSvc(null);
    const saved = await svc.assignGroup(ORG_ID, SCREEN_ID, null);
    expect(saved.currentGroupId).toBeNull();
    expect(query).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('update() 404s a foreign currentGroupId (PATCH :id)', async () => {
    const { svc, save } = makeSvc(null);
    const dto = { currentGroupId: GROUP_ID } as UpdateScreenDto;
    await expect(
      svc.update(ORG_ID, SCREEN_ID, dto),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(save).not.toHaveBeenCalled();
  });
});
