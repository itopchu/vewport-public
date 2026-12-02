import type { EntityManager, Repository } from 'typeorm';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';
import type { UpdateScreenDto } from '../dto/update-screen.dto';

/**
 * "Force fullscreen (auto)" — the per-screen operator setting must reach a
 * connected player immediately: flipping it in a PATCH persists the column AND
 * nudges the player with a config-only `config:updated` (content is unchanged,
 * so no content resolve/push is involved). The push is best-effort — a socket
 * hiccup must never fail the update.
 */
describe('ScreensService.update — forceFullscreen persist + config push', () => {
  const ORG_ID = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';

  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = SCREEN_ID;
    s.organizationId = ORG_ID;
    s.siteId = 'site-1';
    s.name = 'Lobby';
    s.slug = 'lobby';
    s.orientation = ScreenOrientation.LANDSCAPE;
    s.resolutionW = 1920;
    s.resolutionH = 1080;
    s.status = ScreenStatus.ONLINE;
    s.enabled = true;
    s.forceFullscreen = false;
    s.tokenHash = null;
    s.lastSeenAt = null;
    s.lastIp = null;
    s.userAgent = null;
    s.currentGroupId = null;
    s.currentPlaylistId = null;
    s.emergencyOverrideUrl = null;
    s.metadata = {};
    s.createdAt = new Date('2026-07-01T00:00:00.000Z');
    s.updatedAt = new Date('2026-07-01T00:00:00.000Z');
    return Object.assign(s, overrides);
  }

  function makeSvc(screen: Screen, emitImpl?: () => void): {
    svc: ScreensService;
    save: jest.Mock;
    emit: jest.Mock;
  } {
    // findOne() reads via a query builder (mirror screens.service.kiosk-app-site.spec.ts).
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
    };
    // Lightweight transaction adapter; mutation-transaction.spec owns rollback/interleaving proof.
    const manager = Object.assign({}, Reflect.get(screenRepo, 'manager'), {
      queryRunner: { isTransactionActive: true }, getRepository: () => screenRepo,
    });
    Object.assign(manager, { transaction: async <T>(work: (value: EntityManager) => Promise<T>) => work(manager as unknown as EntityManager) });
    Object.assign(screenRepo, { manager });

    const emit = jest.fn(emitImpl ?? (() => undefined));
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

  it('persists forceFullscreen=true and emits config:updated exactly once', async () => {
    const { svc, save, emit } = makeSvc(buildScreen({ forceFullscreen: false }));

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      forceFullscreen: true,
    } as UpdateScreenDto);

    expect(saved.forceFullscreen).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(SCREEN_ID);
  });

  it('does NOT emit when the provided value equals the stored value', async () => {
    const { svc, save, emit } = makeSvc(buildScreen({ forceFullscreen: true }));

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      forceFullscreen: true,
    } as UpdateScreenDto);

    expect(saved.forceFullscreen).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
  });

  it('does NOT emit (and does not touch the column) when the PATCH omits the field', async () => {
    const { svc, save, emit } = makeSvc(buildScreen({ forceFullscreen: true }));

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      name: 'Lobby renamed',
      slug: 'lobby', // explicit slug suppresses the rename slug-regeneration
    } as UpdateScreenDto);

    expect(saved.forceFullscreen).toBe(true);
    expect(saved.name).toBe('Lobby renamed');
    expect(emit).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('a gateway throw never fails the update (best-effort push)', async () => {
    const { svc, save, emit } = makeSvc(
      buildScreen({ forceFullscreen: false }),
      () => {
        throw new Error('socket hiccup');
      },
    );

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      forceFullscreen: true,
    } as UpdateScreenDto);

    expect(saved.forceFullscreen).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('flipping OFF (true → false) also emits', async () => {
    const { svc, emit } = makeSvc(buildScreen({ forceFullscreen: true }));

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      forceFullscreen: false,
    } as UpdateScreenDto);

    expect(saved.forceFullscreen).toBe(false);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(SCREEN_ID);
  });
});
