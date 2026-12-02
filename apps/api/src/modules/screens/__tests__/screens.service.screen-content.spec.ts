import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { EntityManager, Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';
import { ScreensGateway } from '../gateways/screens.gateway';

/**
 * Feature 5 — screen↔playlist live sync to the DASHBOARD.
 *
 * Beyond the player-facing `content:updated`, every path that changes a
 * screen's playlist binding additionally fires a `screen:content` event to
 * the org dashboard room so the screens list / detail / By-playlist filter
 * stay live. This suite asserts that:
 *   - assignPlaylist fires it with the new {id, name},
 *   - a playlist rename fan-out (notifyPlaylistUpdated) fires it per affected
 *     screen with the current name,
 *   - a playlist delete (emitPlaylistUnassigned) fires it with id/name null,
 *   - and the player-facing `content:updated` emit is preserved (additive).
 *
 * The event name and payload shape are contract-frozen so the web listener
 * matches: { screenId, currentPlaylistId, currentPlaylistName }.
 */
describe('ScreensService — screen:content dashboard sync (Feature 5)', () => {
  const ORG_ID = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';
  const PLAYLIST_ID = '22222222-2222-4222-8222-222222222222';

  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? SCREEN_ID;
    s.organizationId = overrides.organizationId ?? ORG_ID;
    s.name = overrides.name ?? 'Lobby';
    s.slug = overrides.slug ?? 'lobby';
    s.orientation = overrides.orientation ?? ScreenOrientation.LANDSCAPE;
    s.resolutionW = overrides.resolutionW ?? 1920;
    s.resolutionH = overrides.resolutionH ?? 1080;
    s.status = overrides.status ?? ScreenStatus.ONLINE;
    s.enabled = overrides.enabled ?? true;
    s.tokenHash = overrides.tokenHash ?? null;
    s.tokenIssuedAt = overrides.tokenIssuedAt ?? null;
    s.lastSeenAt = overrides.lastSeenAt ?? null;
    s.lastIp = overrides.lastIp ?? null;
    s.userAgent = overrides.userAgent ?? null;
    s.currentGroupId = overrides.currentGroupId ?? null;
    s.currentPlaylistId = overrides.currentPlaylistId ?? null;
    s.emergencyOverrideUrl = overrides.emergencyOverrideUrl ?? null;
    s.metadata = overrides.metadata ?? {};
    s.createdAt = overrides.createdAt ?? new Date('2026-05-18T00:00:00.000Z');
    s.updatedAt = overrides.updatedAt ?? new Date('2026-05-18T00:00:00.000Z');
    return s;
  }

  interface Harness {
    svc: ScreensService;
    emitScreenContent: jest.Mock;
    emitContentUpdated: jest.Mock;
    screenRepo: { findOne: jest.Mock; save: jest.Mock; find: jest.Mock };
    playlistsLookup: { findOne: jest.Mock; resolveForPlayer: jest.Mock };
  }

  function makeHarness(screen: Screen): Harness {
    const emitScreenContent = jest.fn((): void => undefined);
    const emitContentUpdated = jest.fn((): void => undefined);
    const gateway = {
      emitScreenContent,
      emitContentUpdated,
    } as unknown as ScreensGateway;

    const screenRepo = {
      // findOne is the QueryBuilder-less path used by assignPlaylist via
      // findOne(orgId, id, ownership) — but that calls createQueryBuilder.
      // We stub createQueryBuilder to return our screen. The plain findOne
      // (object arg) backs resolveActiveContentForScreen in the
      // notifyPlaylistUpdated fan-out (ITEM 6).
      findOne: jest.fn(async (arg?: unknown) =>
        arg && typeof arg === 'object' ? screen : screen,
      ),
      save: jest.fn(async (s: Screen) => s),
      // The fan-out's collectScreensShowingPlaylist matches screens by
      // `currentPlaylistId` (the direct arm). This screen only has a
      // currentPlaylistId binding.
      find: jest.fn(async () => [{ id: screen.id }]),
      // The schedule arm runs a raw query — no schedules in this org.
      manager: { query: jest.fn(async () => [] as Array<{ id: string }>) },
      createQueryBuilder: jest.fn(() => {
        const qb = {
          leftJoin: () => qb,
          addSelect: () => qb,
          where: () => qb,
          andWhere: () => qb,
          setLock: () => qb,
          getRawAndEntities: async () => ({
            entities: [screen],
            raw: [{ s_currentPlaylistName: screen.currentPlaylistId ? screen.currentPlaylistName ?? 'Morning loop' : null }],
          }),
        };
        return qb;
      }),
    };

    // Lightweight transaction adapter; mutation-transaction.spec owns rollback/interleaving proof.
    const manager = Object.assign({}, Reflect.get(screenRepo, 'manager'), {
      queryRunner: { isTransactionActive: true }, getRepository: () => screenRepo,
    });
    Object.assign(manager, { transaction: async <T>(work: (value: EntityManager) => Promise<T>) => work(manager as unknown as EntityManager) });
    Object.assign(screenRepo, { manager });

    // The fan-out re-resolves each screen's content; this org has no video
    // walls, so the wall arm matches nothing and the resolver short-circuits
    // to the currentPlaylistId arm.
    const videoWallRepo = {
      find: jest.fn(async () => [] as unknown[]),
      findOne: jest.fn(async () => null),
    };
    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => [] as unknown[]),
    };
    const scheduleResolver = {
      resolveActive: jest.fn(() => ({ winning: null, nextBoundaryAt: null })),
    };
    const config = { get: jest.fn(() => false) };

    const playlistsLookup = {
      findOne: jest.fn(async () => ({ id: PLAYLIST_ID })),
      resolveForPlayer: jest.fn(async () => ({
        id: PLAYLIST_ID,
        name: 'Morning loop',
        items: [],
      })),
    };

    const svc = new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      videoWallRepo as never, // videoWallRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      gateway,
      playlistsLookup as never,
      schedulesLookup as never, // schedulesLookup
      scheduleResolver as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      config as never, // config
      {} as never, // alertRepo (P2)
    );

    return { svc, emitScreenContent, emitContentUpdated, screenRepo, playlistsLookup };
  }

  it('assignPlaylist fires screen:content with the new id + name (and keeps content:updated)', async () => {
    const screen = buildScreen();
    const h = makeHarness(screen);

    await h.svc.assignPlaylist(ORG_ID, SCREEN_ID, PLAYLIST_ID);

    // Player-facing emit preserved.
    expect(h.emitContentUpdated).toHaveBeenCalledTimes(1);
    // Dashboard emit fired with the contract-frozen shape.
    expect(h.emitScreenContent).toHaveBeenCalledTimes(1);
    const [orgId, update] = h.emitScreenContent.mock.calls[0] as [
      string,
      { screenId: string; currentPlaylistId: string | null; currentPlaylistName: string | null },
    ];
    expect(orgId).toBe(ORG_ID);
    expect(update).toEqual({
      screenId: SCREEN_ID,
      currentPlaylistId: PLAYLIST_ID,
      currentPlaylistName: 'Morning loop',
    });
  });

  it('assignPlaylist(null) fires screen:content with id + name null (unassign)', async () => {
    const screen = buildScreen({ currentPlaylistId: PLAYLIST_ID });
    const h = makeHarness(screen);

    await h.svc.assignPlaylist(ORG_ID, SCREEN_ID, null);

    expect(h.emitScreenContent).toHaveBeenCalledTimes(1);
    const [, update] = h.emitScreenContent.mock.calls[0] as [
      string,
      { currentPlaylistId: string | null; currentPlaylistName: string | null },
    ];
    expect(update.currentPlaylistId).toBeNull();
    expect(update.currentPlaylistName).toBeNull();
  });

  it('notifyPlaylistUpdated (rename fan-out) fires screen:content per affected screen with the current name', async () => {
    const screen = buildScreen({ currentPlaylistId: PLAYLIST_ID });
    const h = makeHarness(screen);
    // The fresh join returns the committed base name, independently of the
    // currently winning schedule/emergency payload.
    screen.currentPlaylistName = 'Renamed loop';

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    expect(h.emitScreenContent).toHaveBeenCalledTimes(1);
    const [orgId, update] = h.emitScreenContent.mock.calls[0] as [
      string,
      { screenId: string; currentPlaylistId: string | null; currentPlaylistName: string | null },
    ];
    expect(orgId).toBe(ORG_ID);
    expect(update).toEqual({
      screenId: SCREEN_ID,
      currentPlaylistId: PLAYLIST_ID,
      currentPlaylistName: 'Renamed loop',
    });
  });

  it('emitPlaylistUnassigned (delete fan-out) fires screen:content with id + name null', async () => {
    // FK deletion has committed before the notification runs.
    const screen = buildScreen({ currentPlaylistId: null });
    const h = makeHarness(screen);

    await h.svc.emitPlaylistUnassigned(ORG_ID, SCREEN_ID);

    expect(h.emitScreenContent).toHaveBeenCalledTimes(1);
    const [orgId, update] = h.emitScreenContent.mock.calls[0] as [
      string,
      { screenId: string; currentPlaylistId: string | null; currentPlaylistName: string | null },
    ];
    expect(orgId).toBe(ORG_ID);
    expect(update).toEqual({
      screenId: SCREEN_ID,
      currentPlaylistId: null,
      currentPlaylistName: null,
    });
  });

  it('never throws into the write path when the dashboard emit fails', async () => {
    const screen = buildScreen();
    const h = makeHarness(screen);
    h.emitScreenContent.mockImplementationOnce((): void => {
      throw new Error('socket server not ready');
    });

    await expect(
      h.svc.assignPlaylist(ORG_ID, SCREEN_ID, PLAYLIST_ID),
    ).resolves.toBeDefined();
  });
});
