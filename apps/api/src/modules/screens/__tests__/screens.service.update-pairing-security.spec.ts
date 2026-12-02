import * as bcrypt from 'bcryptjs';
import type { EntityManager, Repository } from 'typeorm';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';
import type { UpdateScreenDto } from '../dto/update-screen.dto';

/**
 * Per-screen pairing-security overrides on the PATCH path (ADR 175):
 *
 *  - `pairingLocked` tri-state persists as-is (true / false / explicit null =
 *    revert to inherit) and never nudges the player — the lock is dashboard
 *    enforcement, it does not ride the player config.
 *  - `disconnectPin` stores ONLY a bcrypt hash (never the plaintext), clears
 *    to null on null/"", and every stored-hash change pushes a config-only
 *    `config:updated` (the player's `disconnectPinRequired` flag may have
 *    flipped) — mirroring the forceFullscreen push, best-effort.
 *
 * (The OWNER-only field gate lives in the CONTROLLER — see
 * screens.controller.pairing-security-gate.spec.ts.)
 */
describe('ScreensService.update — pairingLocked + disconnectPin overrides (ADR 175)', () => {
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
    s.pairingLocked = null;
    s.disconnectPinHash = null;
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

  function makeSvc(screen: Screen): {
    svc: ScreensService;
    save: jest.Mock;
    emit: jest.Mock;
  } {
    // findOne() reads via a query builder (mirror screens.service.update-force-fullscreen.spec.ts).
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

    const emit = jest.fn(() => undefined);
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

  it('persists pairingLocked=true without emitting (the lock does not ride the player config)', async () => {
    const { svc, save, emit } = makeSvc(buildScreen({ pairingLocked: null }));

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      pairingLocked: true,
    } as UpdateScreenDto);

    expect(saved.pairingLocked).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
  });

  it('persists pairingLocked=false (explicitly open) and an explicit null (revert to inherit)', async () => {
    const openRun = makeSvc(buildScreen({ pairingLocked: true }));
    const opened = await openRun.svc.update(ORG_ID, SCREEN_ID, {
      pairingLocked: false,
    } as UpdateScreenDto);
    expect(opened.pairingLocked).toBe(false);

    const revertRun = makeSvc(buildScreen({ pairingLocked: true }));
    const reverted = await revertRun.svc.update(ORG_ID, SCREEN_ID, {
      pairingLocked: null,
    } as UpdateScreenDto);
    expect(reverted.pairingLocked).toBeNull();
  });

  it('leaves both overrides untouched when the PATCH omits them', async () => {
    const { svc, save, emit } = makeSvc(
      buildScreen({ pairingLocked: true, disconnectPinHash: 'existing-hash' }),
    );

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      name: 'Lobby renamed',
      slug: 'lobby', // explicit slug suppresses the rename slug-regeneration
    } as UpdateScreenDto);

    expect(saved.pairingLocked).toBe(true);
    expect(saved.disconnectPinHash).toBe('existing-hash');
    expect(emit).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('setting disconnectPin stores a bcrypt hash (never the plaintext) and emits config:updated once', async () => {
    const { svc, save, emit } = makeSvc(
      buildScreen({ disconnectPinHash: null }),
    );

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      disconnectPin: '4321',
    } as UpdateScreenDto);

    expect(saved.disconnectPinHash).not.toBeNull();
    expect(saved.disconnectPinHash).not.toBe('4321');
    expect(saved.disconnectPinHash).toMatch(/^\$2[aby]\$/); // bcrypt marker
    await expect(
      bcrypt.compare('4321', saved.disconnectPinHash as string),
    ).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(SCREEN_ID);
  });

  it('clearing with null nulls the stored hash (revert to org PIN) and emits once', async () => {
    const { svc, emit } = makeSvc(
      buildScreen({ disconnectPinHash: 'stale-hash' }),
    );

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      disconnectPin: null,
    } as UpdateScreenDto);

    expect(saved.disconnectPinHash).toBeNull();
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('clearing ("" alias) when no override exists is a no-op — no emit', async () => {
    const { svc, emit } = makeSvc(buildScreen({ disconnectPinHash: null }));

    const saved = await svc.update(ORG_ID, SCREEN_ID, {
      disconnectPin: '',
    } as UpdateScreenDto);

    expect(saved.disconnectPinHash).toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });
});
