import type { Repository } from 'typeorm';
import { ScheduleContentType } from '@vewport/shared-types';
import type { ResolvedPlaylist, Zone } from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import { VideoWall } from '../../video-walls/entities/video-wall.entity';
import { ScreensService } from '../screens.service';
import { ScreensGateway } from '../gateways/screens.gateway';

/**
 * ITEM 6 / GAP 1 — `notifyPlaylistUpdated` must fan out to EVERY screen whose
 * resolved content includes the playlist, not just screens whose
 * `currentPlaylistId` points at it. A playlist reaches a SCREEN through two
 * content arms (mirroring `resolveActiveContentForScreen`):
 *   1. a schedule (direct or via group) targeting the screen with
 *      content_type='playlist' + content_id=playlist,
 *   2. the screen's own `currentPlaylistId`.
 *
 * It ALSO reaches every video wall whose content windows play it — but since
 * the P7 cutover wall panels are wall-native TILES, not screens, so walls are
 * notified with ONE `config:updated` per wall room (the F1 `wallIds` arm),
 * never per-device.
 *
 * Before the fix only the direct arm was targeted, so a design edit (which
 * propagates design → composition → playlist → notifyPlaylistUpdated) never
 * reached schedule-bound screens — they kept the OLD design.
 */
describe('ScreensService.notifyPlaylistUpdated — multi-arm fan-out (ITEM 6)', () => {
  const ORG_ID = 'org-1';
  const PLAYLIST_ID = '22222222-2222-4222-8222-222222222222';
  const DIRECT_SCREEN = 'aaaaaaaa-1111-4111-8111-111111111111';
  const SCHEDULE_SCREEN = 'bbbbbbbb-2222-4222-8222-222222222222';
  const WALL_ID = 'dddddddd-4444-4444-8444-444444444444';

  const RESOLVED_PLAYLIST: ResolvedPlaylist = {
    id: PLAYLIST_ID,
    name: 'Morning loop',
    items: [],
  } as unknown as ResolvedPlaylist;

  interface Harness {
    svc: ScreensService;
    emitContentUpdated: jest.Mock;
    emitScreenContent: jest.Mock;
    emitConfigUpdatedToWall: jest.Mock;
    managerQuery: jest.Mock;
  }

  /**
   * Build a harness wired for the fan-out path. `directScreenIds` is the set
   * of screens matched by `currentPlaylistId`, `scheduleScreenIds` is what the
   * raw schedule query returns, and `wall` is the (single) video wall in the
   * org — reached only through the F1 wall-room push (its panels are tiles,
   * not screens).
   */
  function makeHarness(opts: {
    directScreenIds: string[];
    scheduleScreenIds: string[];
    wall: VideoWall | null;
  }): Harness {
    const emitContentUpdated = jest.fn((): void => undefined);
    const emitScreenContent = jest.fn((): void => undefined);
    const emitConfigUpdatedToWall = jest.fn((): void => undefined);
    const gateway = {
      emitContentUpdated,
      emitScreenContent,
      emitConfigUpdatedToWall,
    } as unknown as ScreensGateway;

    // Raw query used by collectScreensShowingPlaylist's schedule arm.
    const managerQuery = jest.fn(async () =>
      opts.scheduleScreenIds.map((id) => ({ id })),
    );

    const screenRepo = {
      manager: { query: managerQuery },
      createQueryBuilder: jest.fn(() => {
        let screenId = DIRECT_SCREEN;
        const qb = {
          leftJoin: () => qb, addSelect: () => qb,
          where: (_query: string, params: { id: string }) => { screenId = params.id; return qb; },
          andWhere: () => qb,
          getRawAndEntities: async () => ({
            entities: [Object.assign(new Screen(), { id: screenId, organizationId: ORG_ID, enabled: true,
              currentPlaylistId: opts.directScreenIds.includes(screenId) ? PLAYLIST_ID : null })],
            raw: [{ s_currentPlaylistName: opts.directScreenIds.includes(screenId) ? RESOLVED_PLAYLIST.name : null }],
          }),
        };
        return qb;
      }),
      // The only `find` in this path is the `currentPlaylistId` arm.
      find: jest.fn(async (args: { where: Record<string, unknown> }) => {
        const where = args.where;
        if (where['currentPlaylistId'] === PLAYLIST_ID) {
          return opts.directScreenIds.map((id) => ({ id }));
        }
        return [];
      }),
      // `findOne` backs resolveActiveContentForScreen — return a screen whose
      // shape directs the resolver to the right arm.
      findOne: jest.fn(async (args: { where: { id: string } }) => {
        const id = args.where.id;
        const s = new Screen();
        s.id = id;
        s.organizationId = ORG_ID;
        s.enabled = true;
        s.emergencyOverrideUrl = null;
        s.currentPlaylistId = PLAYLIST_ID;
        return s;
      }),
    };

    const videoWallRepo = {
      // `find` (the F1 wall-window collection) returns all walls in the org.
      find: jest.fn(async () => (opts.wall ? [opts.wall] : [])),
    };

    const playlistsLookup = {
      findOne: jest.fn(async () => ({ id: PLAYLIST_ID, name: RESOLVED_PLAYLIST.name })),
      resolveForPlayer: jest.fn(async () => RESOLVED_PLAYLIST),
    };

    const schedulesLookup = {
      // A schedule-bound screen has a candidate; everything else none. The
      // resolver below decides the winner.
      findCandidatesForScreen: jest.fn(
        async (_org: string, screenId: string) =>
          opts.scheduleScreenIds.includes(screenId)
            ? [
                {
                  id: 'sched-1',
                  contentType: ScheduleContentType.PLAYLIST,
                  contentId: PLAYLIST_ID,
                },
              ]
            : [],
      ),
    };

    const scheduleResolver = {
      resolveActive: jest.fn((candidates: Array<{ id: string }>) =>
        candidates.length > 0
          ? {
              winning: {
                id: 'sched-1',
                contentType: ScheduleContentType.PLAYLIST,
                contentId: PLAYLIST_ID,
              },
              nextBoundaryAt: null,
            }
          : { winning: null, nextBoundaryAt: null },
      ),
    };

    const config = { get: jest.fn(() => false) };

    const svc = new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      videoWallRepo as unknown as Repository<VideoWall>,
      { findById: jest.fn() } as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      gateway,
      playlistsLookup as never,
      schedulesLookup as never,
      scheduleResolver as never,
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      config as never,
      {} as never, // alertRepo (P2)
    );

    return {
      svc,
      emitContentUpdated,
      emitScreenContent,
      emitConfigUpdatedToWall,
      managerQuery,
    };
  }

  function buildWall(zones: Zone[]): VideoWall {
    const w = new VideoWall();
    w.id = WALL_ID;
    w.organizationId = ORG_ID;
    w.zones = zones;
    w.virtualW = 1920;
    w.virtualH = 1080;
    w.createdAt = new Date('2026-05-18T00:00:00.000Z');
    return w;
  }

  it('targets currentPlaylistId screens (direct arm)', async () => {
    const h = makeHarness({
      directScreenIds: [DIRECT_SCREEN],
      scheduleScreenIds: [],
      wall: null,
    });

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    expect(h.emitContentUpdated).toHaveBeenCalledTimes(1);
    expect(h.emitContentUpdated.mock.calls[0][0]).toBe(DIRECT_SCREEN);
  });

  it('also targets schedule-bound screens (schedule arm)', async () => {
    const h = makeHarness({
      directScreenIds: [],
      scheduleScreenIds: [SCHEDULE_SCREEN],
      wall: null,
    });

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    const targeted = h.emitContentUpdated.mock.calls.map((c) => c[0]);
    expect(targeted).toContain(SCHEDULE_SCREEN);
  });

  it('de-duplicates a screen reachable through more than one arm', async () => {
    // DIRECT_SCREEN is matched by both currentPlaylistId AND a schedule.
    const h = makeHarness({
      directScreenIds: [DIRECT_SCREEN],
      scheduleScreenIds: [DIRECT_SCREEN],
      wall: null,
    });

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    const targeted = h.emitContentUpdated.mock.calls.map((c) => c[0]);
    expect(targeted.filter((id) => id === DIRECT_SCREEN)).toHaveLength(1);
  });

  it('no-ops when no screen or wall shows the playlist', async () => {
    const h = makeHarness({
      directScreenIds: [],
      scheduleScreenIds: [],
      wall: null,
    });

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    expect(h.emitContentUpdated).not.toHaveBeenCalled();
    expect(h.emitConfigUpdatedToWall).not.toHaveBeenCalled();
  });

  it('F1: a wall with a matching content window gets ONE wall-room config push (tiles are not screens)', async () => {
    const wall = buildWall([
      {
        id: 'z1',
        name: 'Main',
        rect: { x: 0, y: 0, w: 1920, h: 1080 },
        playlistId: PLAYLIST_ID,
      },
    ]);
    const h = makeHarness({
      directScreenIds: [],
      scheduleScreenIds: [],
      wall,
    });

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    // No screens are targeted — the wall's panels are tiles, reached ONLY
    // through the wall room since the P7 cutover.
    expect(h.emitContentUpdated).not.toHaveBeenCalled();
    expect(h.emitConfigUpdatedToWall).toHaveBeenCalledTimes(1);
    expect(h.emitConfigUpdatedToWall).toHaveBeenCalledWith(WALL_ID);
  });

  it('F1: the wall-room push coexists with the direct screen arm', async () => {
    const wall = buildWall([
      {
        id: 'z1',
        name: 'Main',
        rect: { x: 0, y: 0, w: 1920, h: 1080 },
        playlistId: PLAYLIST_ID,
      },
    ]);
    const h = makeHarness({
      directScreenIds: [DIRECT_SCREEN],
      scheduleScreenIds: [],
      wall,
    });

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    // The per-screen content push fires exactly as before…
    const targeted = h.emitContentUpdated.mock.calls.map((c) => c[0]);
    expect(targeted).toContain(DIRECT_SCREEN);
    // …and the wall room gets exactly one F1 push for the tiles.
    expect(h.emitConfigUpdatedToWall).toHaveBeenCalledTimes(1);
    expect(h.emitConfigUpdatedToWall).toHaveBeenCalledWith(WALL_ID);
  });

  it('F1: a wall whose windows do NOT include the playlist gets no wall-room push', async () => {
    const wall = buildWall([
      {
        id: 'z1',
        name: 'Main',
        rect: { x: 0, y: 0, w: 1920, h: 1080 },
        playlistId: 'ffffffff-9999-4999-8999-999999999999',
      },
    ]);
    const h = makeHarness({
      directScreenIds: [DIRECT_SCREEN],
      scheduleScreenIds: [],
      wall,
    });

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    expect(h.emitConfigUpdatedToWall).not.toHaveBeenCalled();
    // Direct arm untouched.
    expect(h.emitContentUpdated).toHaveBeenCalledTimes(1);
  });

  it('scopes every query to the org (tenant isolation)', async () => {
    const h = makeHarness({
      directScreenIds: [DIRECT_SCREEN],
      scheduleScreenIds: [SCHEDULE_SCREEN],
      wall: null,
    });

    await h.svc.notifyPlaylistUpdated(ORG_ID, PLAYLIST_ID, 'playlist-updated');

    // The schedule raw query passes orgId as the first bind param.
    expect(h.managerQuery).toHaveBeenCalledTimes(1);
    const params = h.managerQuery.mock.calls[0][1] as unknown[];
    expect(params[0]).toBe(ORG_ID);
    expect(params[1]).toBe(ScheduleContentType.PLAYLIST);
    expect(params[2]).toBe(PLAYLIST_ID);
  });
});

/**
 * ADR 181 follow-up — editing the org DEFAULT playlist must reach screens
 * currently in a schedule GAP (enabled, no assigned currentPlaylistId), which
 * play it via resolver tier 2.5. Their content identity is unchanged by an item
 * edit, so the ticker never re-pushes; `notifyPlaylistUpdated` covers them
 * explicitly — even when the playlist has NO other (direct/schedule/wall)
 * binding — with `content:updated` ONLY (not the `screen:content` FK event,
 * since the gap screen's currentPlaylistId FK is genuinely null).
 */
describe('ScreensService.notifyPlaylistUpdated — schedule-gap default fan-out (ADR 181)', () => {
  const ORG_ID = 'org-1';
  const DEFAULT_PL = '22222222-2222-4222-8222-222222222222';
  const GAP_SCREEN = 'cccccccc-3333-4333-8333-333333333333';

  const RESOLVED_DEFAULT: ResolvedPlaylist = {
    id: DEFAULT_PL,
    name: 'Filler loop',
    items: [],
  } as unknown as ResolvedPlaylist;

  function makeHarness(orgDefault: string | null) {
    const emitContentUpdated = jest.fn((): void => undefined);
    const emitScreenContent = jest.fn((): void => undefined);
    const gateway = {
      emitContentUpdated,
      emitScreenContent,
      emitConfigUpdatedToWall: jest.fn((): void => undefined),
    } as unknown as ScreensGateway;

    const screenRepo = {
      manager: { query: jest.fn(async () => [] as Array<{ id: string }>) },
      find: jest.fn(async (args: { where: Record<string, unknown> }) => {
        const where = args.where;
        // The gap-candidate query — enabled + currentPlaylistId IS NULL.
        if ('enabled' in where) return [{ id: GAP_SCREEN }];
        // The direct currentPlaylistId arm — no screen is directly bound.
        return [] as Array<{ id: string }>;
      }),
      findOne: jest.fn(async (args: { where: { id: string } }) => {
        const s = new Screen();
        s.id = args.where.id;
        s.organizationId = ORG_ID;
        s.enabled = true;
        s.moderationDisabledAt = null;
        s.emergencyOverrideUrl = null;
        s.emergencyOverrideAlertId = null;
        s.currentPlaylistId = null; // in a GAP
        return s;
      }),
    };

    const videoWallRepo = { find: jest.fn(async () => [] as unknown[]) };
    const organizations = {
      findById: jest.fn(async () => ({
        id: ORG_ID,
        suspendedAt: null,
        settings: {},
        defaultContentPlaylistId: orgDefault,
      })),
    };
    const playlistsLookup = {
      findOne: jest.fn(async () => ({ id: DEFAULT_PL, name: RESOLVED_DEFAULT.name })),
      resolveForPlayer: jest.fn(async () => RESOLVED_DEFAULT),
    };
    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => [] as unknown[]),
    };
    const scheduleResolver = {
      resolveActive: jest.fn(() => ({ winning: null, nextBoundaryAt: null })),
    };
    const config = { get: jest.fn(() => false) };

    const svc = new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      videoWallRepo as unknown as Repository<VideoWall>,
      organizations as never,
      {} as never,
      {} as never,
      gateway,
      playlistsLookup as never,
      schedulesLookup as never,
      scheduleResolver as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      config as never,
      {} as never,
    );
    return { svc, emitContentUpdated, emitScreenContent };
  }

  it('pushes content:updated to a gap screen when the org DEFAULT playlist is edited (no other binding)', async () => {
    const h = makeHarness(DEFAULT_PL);

    await h.svc.notifyPlaylistUpdated(ORG_ID, DEFAULT_PL, 'playlist-updated');

    const targeted = (h.emitContentUpdated.mock.calls as unknown[][]).map(
      (c) => c[0],
    );
    expect(targeted).toContain(GAP_SCREEN);
    // Gap screens get ONLY the player payload — never the dashboard FK event
    // (their currentPlaylistId FK is genuinely null).
    expect(h.emitScreenContent).not.toHaveBeenCalled();
  });

  it('does NOT touch gap screens when the edited playlist is not the org default', async () => {
    // Org default is a DIFFERENT playlist, so editing DEFAULT_PL reaches nobody.
    const h = makeHarness('99999999-9999-4999-8999-999999999999');

    await h.svc.notifyPlaylistUpdated(ORG_ID, DEFAULT_PL, 'playlist-updated');

    expect(h.emitContentUpdated).not.toHaveBeenCalled();
  });
});
