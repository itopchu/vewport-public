import { ConflictException, NotFoundException } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * setKioskApp same-site invariant: a kiosk app is site-scoped, so binding one to
 * a screen in a DIFFERENT site would misroute that screen's orders/queue (both
 * derived from screen.siteId) and break catalog resolution. The bind must refuse
 * a cross-site app and accept a same-site one.
 */
describe('ScreensService.setKioskApp — same-site invariant', () => {
  const ORG_ID = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';
  const SCREEN_SITE = 'site-main-0000-0000-0000-000000000001';
  const APP_ID = '22222222-2222-4222-8222-222222222222';

  function buildScreen(): Screen {
    const s = new Screen();
    s.id = SCREEN_ID;
    s.organizationId = ORG_ID;
    s.siteId = SCREEN_SITE;
    s.name = 'Counter';
    s.slug = 'counter';
    s.orientation = ScreenOrientation.LANDSCAPE;
    s.resolutionW = 1920;
    s.resolutionH = 1080;
    s.status = ScreenStatus.ONLINE;
    s.enabled = true;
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
    s.createdAt = new Date('2026-06-25T00:00:00.000Z');
    s.updatedAt = new Date('2026-06-25T00:00:00.000Z');
    return s;
  }

  function makeSvc(appRow: { id: string; site_id: string } | null): {
    svc: ScreensService;
    save: jest.Mock;
    emit: jest.Mock;
  } {
    const screen = buildScreen();
    // findOne() reads via a query builder (mirror the alert-override spec).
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
    const screenRepo = {
      createQueryBuilder: jest.fn(() => qb),
      save,
      manager: {
        query: jest.fn(async () => (appRow ? [appRow] : [])),
      },
    };
    // Focused transaction adapter; remaining-mutations.spec covers rollback/interleaving.
    const manager = Object.assign({}, Reflect.get(screenRepo, 'manager'), {
      queryRunner: { isTransactionActive: true }, getRepository: () => screenRepo,
    });
    Object.assign(manager, { transaction: async <T>(work: (value: EntityManager) => Promise<T>) => work(manager as unknown as EntityManager) });
    Object.assign(screenRepo, { manager });

    const emit = jest.fn();
    const gateway = { emitConfigUpdated: emit };
    const svc = new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      {} as never, // videoWallRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      gateway as never, // gateway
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
    return { svc, save, emit };
  }

  it('refuses a kiosk app from a DIFFERENT site (409)', async () => {
    const { svc, save } = makeSvc({ id: APP_ID, site_id: 'site-other-0000' });
    await expect(svc.setKioskApp(ORG_ID, SCREEN_ID, APP_ID)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses an app that does not exist in the org (404)', async () => {
    const { svc, save } = makeSvc(null);
    await expect(svc.setKioskApp(ORG_ID, SCREEN_ID, APP_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('binds a same-site kiosk app and notifies the player', async () => {
    const { svc, save, emit } = makeSvc({ id: APP_ID, site_id: SCREEN_SITE });
    const saved = await svc.setKioskApp(ORG_ID, SCREEN_ID, APP_ID);
    expect(saved.currentKioskAppId).toBe(APP_ID);
    expect(save).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(SCREEN_ID);
  });

  it('clears the kiosk app (null) without a site check', async () => {
    const { svc, save } = makeSvc(null);
    const saved = await svc.setKioskApp(ORG_ID, SCREEN_ID, null);
    expect(saved.currentKioskAppId).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  });
});
