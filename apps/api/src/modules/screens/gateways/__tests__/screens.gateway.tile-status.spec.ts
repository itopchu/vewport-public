import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Server, Socket } from 'socket.io';
import { ScreenStatus, TILE_STATUS_EVENT } from '@vewport/shared-types';
import { ScreensGateway } from '../screens.gateway';
import {
  orgStatusRoom,
  screenRoom,
  videoWallRoom,
} from '../screen-room.util';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type { ScreenPresenceService } from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UsersService } from '../../../users/users.service';
import type { DashboardGateway } from '../dashboard.gateway';

/**
 * Video-wall full fork — follow-ups F1 + F2 at the gateway layer.
 *
 * F1 — `emitConfigUpdatedToWall` must emit `config:updated` into the wall's
 * room (`videowall:<id>`, the room tiles join at connect) carrying
 * `{ videoWallId }`, while the per-screen `emitConfigUpdated` stays
 * byte-identical (`screen:<id>` room, `{ screenId }` payload).
 *
 * F2 — the tile connect / heartbeat / disconnect handlers must broadcast a
 * `tile:status` presence event to the org's status room on BOTH the /screens
 * namespace and the root server's /dashboard namespace — the exact
 * dual-namespace fan-out `screen:status` uses — and the SCREEN paths must not
 * grow a `tile:status` emit.
 */
describe('ScreensGateway — F1 wall-room config push + F2 tile:status presence', () => {
  const TILE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const WALL_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const ORG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const SCREEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const NOW = new Date('2026-07-04T12:00:00.000Z');

  interface RecordedEmit {
    room: string;
    event: string;
    payload: unknown;
  }

  interface EmitRecorder {
    /** Emits through `gateway.server` (the /screens namespace). */
    namespace: RecordedEmit[];
    /** Emits through `rootServer.of('/dashboard')`. */
    dashboard: RecordedEmit[];
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function makeTile(overrides: Partial<VideoWallTile> = {}): VideoWallTile {
    return {
      id: TILE_ID,
      videoWallId: WALL_ID,
      organizationId: ORG_ID,
      slug: 'wall-a-tile-1',
      status: 'pairing',
      lastSeenAt: null,
      ...overrides,
    } as unknown as VideoWallTile;
  }

  function makeScreen(): Screen {
    return {
      id: SCREEN_ID,
      organizationId: ORG_ID,
      name: 'Lobby',
      slug: 'lobby-1',
      status: ScreenStatus.OFFLINE,
    } as unknown as Screen;
  }

  interface TileRepoStub {
    repo: Repository<VideoWallTile>;
    updates: Array<{ where: { id?: string }; set: Partial<VideoWallTile> }>;
  }

  function makeTileRepo(): TileRepoStub {
    const updates: TileRepoStub['updates'] = [];
    const repo = {
      async update(
        where: { id?: string },
        set: Partial<VideoWallTile>,
      ): Promise<void> {
        updates.push({ where, set });
      },
    } as unknown as Repository<VideoWallTile>;
    return { repo, updates };
  }

  function makeConfig(): ConfigService<Record<string, unknown>, true> {
    return {
      get(key: string): unknown {
        if (key === 'JWT_SECRET') return 'unit-test-secret-which-is-32-bytes-long';
        if (key === 'MAX_TOKEN_AGE_DAYS') return 90;
        return undefined;
      },
    } as unknown as ConfigService<Record<string, unknown>, true>;
  }

  /**
   * Build the gateway with a recording `server` + `rootServer` so every
   * room-targeted emit lands in the {@link EmitRecorder}.
   */
  function buildGateway(opts: {
    tileRepo?: Repository<VideoWallTile>;
    screenRepo?: Repository<Screen>;
    presence?: ScreenPresenceService;
  }): { gateway: ScreensGateway; emits: EmitRecorder } {
    const gateway = new ScreensGateway(
      opts.screenRepo ?? ({} as unknown as Repository<Screen>),
      {} as unknown as Repository<ScreenHeartbeat>,
      opts.presence ?? ({} as unknown as ScreenPresenceService),
      {} as unknown as PreviewSessionService,
      {} as unknown as OrganizationsService,
      {} as unknown as UsersService,
      {} as unknown as DashboardGateway,
      makeConfig(),
      undefined, // webhooks (@Optional)
      undefined, // payloadSigner (@Optional)
      undefined, // kiosk (@Optional)
      opts.tileRepo ?? ({} as unknown as Repository<VideoWallTile>),
    );

    const emits: EmitRecorder = { namespace: [], dashboard: [] };
    const namespaceServer = {
      to(room: string) {
        return {
          emit(event: string, payload: unknown): void {
            emits.namespace.push({ room, event, payload });
          },
        };
      },
    } as unknown as Server;
    const rootServer = {
      of(_ns: string) {
        return {
          to(room: string) {
            return {
              emit(event: string, payload: unknown): void {
                emits.dashboard.push({ room, event, payload });
              },
            };
          },
        };
      },
    } as unknown as Server;

    gateway.server = namespaceServer;
    (gateway as unknown as { rootServer: Server }).rootServer = rootServer;
    return { gateway, emits };
  }

  function makeTileSocket(tile: VideoWallTile): Socket {
    return {
      id: 'sock-tile-1',
      data: { role: 'tile', tile } as Record<string, unknown>,
      async join(_room: string): Promise<void> {
        /* recorded per-test where relevant */
      },
    } as unknown as Socket;
  }

  // ---- F1 — emitConfigUpdatedToWall ---------------------------------------

  it('F1: emitConfigUpdatedToWall emits config:updated into the wall room with { videoWallId }', () => {
    const { gateway, emits } = buildGateway({});

    gateway.emitConfigUpdatedToWall(WALL_ID);

    expect(emits.namespace).toEqual([
      {
        room: videoWallRoom(WALL_ID),
        event: 'config:updated',
        payload: { videoWallId: WALL_ID },
      },
    ]);
    // The wall push is player-facing only — nothing goes to /dashboard.
    expect(emits.dashboard).toHaveLength(0);
  });

  it('F1: the per-screen emitConfigUpdated stays byte-identical (screen room, { screenId })', () => {
    const { gateway, emits } = buildGateway({});

    gateway.emitConfigUpdated(SCREEN_ID);

    expect(emits.namespace).toEqual([
      {
        room: screenRoom(SCREEN_ID),
        event: 'config:updated',
        payload: { screenId: SCREEN_ID },
      },
    ]);
    expect(emits.dashboard).toHaveLength(0);
  });

  // ---- F2 — emitTileStatus + tile handler broadcasts ----------------------

  it('F2: emitTileStatus fans to the org status room on BOTH namespaces (mirrors emitStatus)', () => {
    const { gateway, emits } = buildGateway({});
    const update = {
      tileId: TILE_ID,
      videoWallId: WALL_ID,
      status: 'online' as const,
      lastSeenAt: NOW.toISOString(),
    };

    gateway.emitTileStatus(ORG_ID, update);

    expect(emits.namespace).toEqual([
      { room: orgStatusRoom(ORG_ID), event: TILE_STATUS_EVENT, payload: update },
    ]);
    expect(emits.dashboard).toEqual([
      { room: orgStatusRoom(ORG_ID), event: TILE_STATUS_EVENT, payload: update },
    ]);
  });

  it('F2: tile CONNECT persists online and broadcasts tile:status online', async () => {
    const { repo: tileRepo, updates } = makeTileRepo();
    const { gateway, emits } = buildGateway({ tileRepo });
    const tile = makeTile();
    const client = makeTileSocket(tile);

    await (
      gateway as unknown as {
        handleTileConnect(c: Socket): Promise<void>;
      }
    ).handleTileConnect(client);

    expect(updates).toHaveLength(1);
    expect(updates[0]?.set.status).toBe('online');

    const tileEvents = emits.dashboard.filter((e) => e.event === TILE_STATUS_EVENT);
    expect(tileEvents).toEqual([
      {
        room: orgStatusRoom(ORG_ID),
        event: TILE_STATUS_EVENT,
        payload: {
          tileId: TILE_ID,
          videoWallId: WALL_ID,
          status: 'online',
          lastSeenAt: NOW.toISOString(),
        },
      },
    ]);
  });

  it('F2: tile HEARTBEAT keeps the ack contract and broadcasts tile:status online', async () => {
    const { repo: tileRepo } = makeTileRepo();
    const { gateway, emits } = buildGateway({ tileRepo });
    const tile = makeTile();
    const client = makeTileSocket(tile);

    const ack = await (
      gateway as unknown as {
        onTileHeartbeat(c: Socket): Promise<{ accepted: true; serverTime: string }>;
      }
    ).onTileHeartbeat(client);

    expect(ack).toEqual({ accepted: true, serverTime: NOW.toISOString() });
    const tileEvents = emits.dashboard.filter((e) => e.event === TILE_STATUS_EVENT);
    expect(tileEvents).toHaveLength(1);
    expect(tileEvents[0]?.payload).toEqual({
      tileId: TILE_ID,
      videoWallId: WALL_ID,
      status: 'online',
      lastSeenAt: NOW.toISOString(),
    });
  });

  it('F2: tile DISCONNECT broadcasts tile:status offline with the last known heartbeat time', async () => {
    const { repo: tileRepo } = makeTileRepo();
    const { gateway, emits } = buildGateway({ tileRepo });
    const tile = makeTile();
    const client = makeTileSocket(tile);

    // Connect first — it stamps the socket-bound row's lastSeenAt.
    await (
      gateway as unknown as { handleTileConnect(c: Socket): Promise<void> }
    ).handleTileConnect(client);
    emits.namespace.length = 0;
    emits.dashboard.length = 0;

    await (
      gateway as unknown as { handleTileDisconnect(c: Socket): Promise<void> }
    ).handleTileDisconnect(client);

    const tileEvents = emits.dashboard.filter((e) => e.event === TILE_STATUS_EVENT);
    expect(tileEvents).toEqual([
      {
        room: orgStatusRoom(ORG_ID),
        event: TILE_STATUS_EVENT,
        payload: {
          tileId: TILE_ID,
          videoWallId: WALL_ID,
          status: 'offline',
          lastSeenAt: NOW.toISOString(),
        },
      },
    ]);
  });

  it('F2: a broadcast throw never breaks the tile heartbeat ack', async () => {
    const { repo: tileRepo } = makeTileRepo();
    const { gateway } = buildGateway({ tileRepo });
    // Make every room emit throw.
    gateway.server = {
      to(): never {
        throw new Error('adapter down');
      },
    } as unknown as Server;

    const ack = await (
      gateway as unknown as {
        onTileHeartbeat(c: Socket): Promise<{ accepted: true; serverTime: string }>;
      }
    ).onTileHeartbeat(makeTileSocket(makeTile()));

    expect(ack.accepted).toBe(true);
  });

  // ---- Screen path untouched ----------------------------------------------

  it('SCREEN connect still emits screen:status (never tile:status) and joins only its own room', async () => {
    const screenUpdates: Array<Record<string, unknown>> = [];
    const screenRepo = {
      async update(
        where: Record<string, unknown>,
        set: Record<string, unknown>,
      ): Promise<void> {
        screenUpdates.push({ where, set });
      },
    } as unknown as Repository<Screen>;
    const presence = {
      async markOnline(): Promise<void> {
        /* no-op */
      },
    } as unknown as ScreenPresenceService;
    const { gateway, emits } = buildGateway({ screenRepo, presence });

    const joined: string[] = [];
    const screen = makeScreen();
    const client = {
      id: 'sock-screen-1',
      data: { role: 'player', screen } as Record<string, unknown>,
      async join(room: string): Promise<void> {
        joined.push(room);
      },
    } as unknown as Socket;

    await (
      gateway as unknown as { handlePlayerConnect(c: Socket): Promise<void> }
    ).handlePlayerConnect(client);

    // P7 screen path: only the screen's own room — the legacy wall-room join
    // died with the screen-binding model (tiles are the only wall members).
    expect(joined).toEqual([screenRoom(SCREEN_ID)]);
    expect(screenUpdates).toHaveLength(1);

    const events = [...emits.namespace, ...emits.dashboard].map((e) => e.event);
    expect(events).toContain('screen:status');
    expect(events).not.toContain(TILE_STATUS_EVENT);
  });
});
