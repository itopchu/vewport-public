import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Socket } from 'socket.io';
import { ScreensGateway } from '../screens.gateway';
import { hashToken } from '../../../../common/tokens/screen-token.util';
import { videoWallRoom } from '../screen-room.util';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type { ScreenPresenceService } from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UsersService } from '../../../users/users.service';
import type { DashboardGateway } from '../dashboard.gateway';

/**
 * Video-wall "full fork" — the /screens WS gateway authenticates wall TILE
 * tokens in addition to screen tokens. Always live since the P7 cutover (the
 * pre-cutover `VIDEOWALL_TILES` dark gate was removed with the legacy
 * screen-binding model). A tile reuses the EXACT player handshake
 * (`auth.token` + `auth.screenSlug`) but its token resolves to a
 * `video_wall_tiles` row.
 *
 * These specs drive `authenticatePlayer` (and the tile connect handler)
 * directly through the private-method cast, mirroring the token-age / slug-bind
 * specs. The overriding constraints:
 *   - SCREEN tokens keep authenticating as role 'player' (screen path first —
 *     the tile lookup only runs when no screen matched the token).
 *   - the SAME slug-bind + token-age policy applies to tiles.
 */
describe('ScreensGateway — video-wall tile authentication', () => {
  const TILE_RAW_TOKEN = 'rawtiletoken-phase4-fixture-must-be-base64url-len-pad-xx';
  const TILE_TOKEN_HASH = hashToken(TILE_RAW_TOKEN);
  const SCREEN_RAW_TOKEN = 'rawscreentoken-phase4-fixture-base64url-length-pad-abcdef';
  const SCREEN_TOKEN_HASH = hashToken(SCREEN_RAW_TOKEN);

  const TILE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const WALL_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const ORG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const TILE_SLUG = 'wall-a-tile-1';

  const SCREEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const SCREEN_SLUG = 'lobby-1';

  const MAX_AGE_DAYS = 90;
  const NOW = new Date('2026-07-01T12:00:00.000Z');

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
      slug: TILE_SLUG,
      tokenHash: TILE_TOKEN_HASH,
      tokenIssuedAt: new Date(NOW.getTime()),
      status: 'pairing',
      ...overrides,
    } as unknown as VideoWallTile;
  }

  function makeScreen(): Screen {
    return {
      id: SCREEN_ID,
      organizationId: ORG_ID,
      slug: SCREEN_SLUG,
      tokenHash: SCREEN_TOKEN_HASH,
      tokenIssuedAt: new Date(NOW.getTime()),
      status: 'online',
    } as unknown as Screen;
  }

  /**
   * Screen repo that resolves ONLY the screen fixture by its token hash. A tile
   * token hash returns null (no matching screen), which is exactly what pushes
   * `authenticatePlayer` into the tile branch.
   */
  function makeScreenRepo(screen: Screen | null): Repository<Screen> {
    return {
      async findOne(args: {
        where: { tokenHash?: string };
      }): Promise<Screen | null> {
        if (!screen) return null;
        if (args.where.tokenHash && args.where.tokenHash !== screen.tokenHash) {
          return null;
        }
        return screen;
      },
    } as unknown as Repository<Screen>;
  }

  interface TileRepoStub {
    repo: Repository<VideoWallTile>;
    updates: Array<{
      where: { id?: string };
      set: Partial<VideoWallTile>;
    }>;
  }

  function makeTileRepo(tile: VideoWallTile | null): TileRepoStub {
    const updates: TileRepoStub['updates'] = [];
    const repo = {
      async findOne(args: {
        where: { tokenHash?: string };
      }): Promise<VideoWallTile | null> {
        if (!tile) return null;
        if (args.where.tokenHash && args.where.tokenHash !== tile.tokenHash) {
          return null;
        }
        return tile;
      },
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
        if (key === 'MAX_TOKEN_AGE_DAYS') return MAX_AGE_DAYS;
        return undefined;
      },
    } as unknown as ConfigService<Record<string, unknown>, true>;
  }

  function buildGateway(
    screenRepo: Repository<Screen>,
    tileRepo: Repository<VideoWallTile>,
  ): ScreensGateway {
    return new ScreensGateway(
      screenRepo,
      {} as unknown as Repository<ScreenHeartbeat>,
      {} as unknown as ScreenPresenceService,
      {} as unknown as PreviewSessionService,
      {} as unknown as OrganizationsService,
      {} as unknown as UsersService,
      {} as unknown as DashboardGateway,
      makeConfig(),
      undefined, // webhooks (@Optional)
      undefined, // payloadSigner (@Optional)
      undefined, // kiosk (@Optional)
      tileRepo,
    );
  }

  function makeSocket(auth: Record<string, unknown>): Socket {
    return {
      id: 'sock-1',
      data: {} as Record<string, unknown>,
      handshake: {
        auth,
        headers: { 'user-agent': 'jest-fixture' },
        query: {},
        address: '203.0.113.7',
      },
    } as unknown as Socket;
  }

  async function callAuth(
    gateway: ScreensGateway,
    client: Socket,
  ): Promise<void> {
    const fn = (
      gateway as unknown as { authenticatePlayer(c: Socket): Promise<void> }
    ).authenticatePlayer.bind(gateway);
    await fn(client);
  }

  async function callConnect(
    gateway: ScreensGateway,
    client: Socket,
  ): Promise<void> {
    const fn = (
      gateway as unknown as { handleConnection(c: Socket): Promise<void> }
    ).handleConnection.bind(gateway);
    await fn(client);
  }

  it('valid tile token + matching slug → authenticates as role tile', async () => {
    const tile = makeTile();
    const { repo: tileRepo } = makeTileRepo(tile);
    const gateway = buildGateway(makeScreenRepo(null), tileRepo);
    const client = makeSocket({ token: TILE_RAW_TOKEN, screenSlug: TILE_SLUG });

    await expect(callAuth(gateway, client)).resolves.toBeUndefined();
    expect(client.data['role']).toBe('tile');
    expect(client.data['tile']).toBe(tile);
    // The screen slot is NOT set for a tile socket.
    expect(client.data['screen']).toBeUndefined();
  });

  it('valid tile token → connect joins the wall room and persists status online', async () => {
    const tile = makeTile();
    const { repo: tileRepo, updates } = makeTileRepo(tile);
    const gateway = buildGateway(makeScreenRepo(null), tileRepo);

    const joined: string[] = [];
    const client = makeSocket({ token: TILE_RAW_TOKEN, screenSlug: TILE_SLUG });
    (client as unknown as { join: (room: string) => Promise<void> }).join = async (
      room: string,
    ): Promise<void> => {
      joined.push(room);
    };

    await callAuth(gateway, client);
    await callConnect(gateway, client);

    expect(joined).toContain(videoWallRoom(WALL_ID));
    expect(updates).toHaveLength(1);
    // Tenant-scoped update WHERE (defense-in-depth): the tile's own id AND org.
    expect(updates[0]?.where).toEqual({ id: TILE_ID, organizationId: ORG_ID });
    expect(updates[0]?.set.status).toBe('online');
    expect(updates[0]?.set.lastSeenAt).toBeInstanceOf(Date);
  });

  it('tile socket sending kiosk:event → rejected (kiosk is screen-only, no undefined-screen crash)', async () => {
    const tile = makeTile();
    const { repo: tileRepo } = makeTileRepo(tile);
    const gateway = buildGateway(makeScreenRepo(null), tileRepo);
    const client = makeSocket({ token: TILE_RAW_TOKEN, screenSlug: TILE_SLUG });

    await callAuth(gateway, client);
    expect(client.data['role']).toBe('tile');

    // The shared ScreenTokenWsGuard admits a tile (for the heartbeat handler),
    // so a tile CAN reach onKioskEvent — which reads client.data.screen. It must
    // reject the tile up front rather than dereference an undefined screen.
    const ack = await (
      gateway as unknown as {
        onKioskEvent(
          c: Socket,
          p: unknown,
        ): Promise<{ accepted: boolean; reason?: string }>;
      }
    ).onKioskEvent(client, undefined);

    expect(ack.accepted).toBe(false);
    expect(ack.reason).toContain('tile');
  });

  it('valid tile token WITHOUT slug (legacy bundle) → still authenticates as tile', async () => {
    const tile = makeTile();
    const { repo: tileRepo } = makeTileRepo(tile);
    const gateway = buildGateway(makeScreenRepo(null), tileRepo);
    const client = makeSocket({ token: TILE_RAW_TOKEN });

    await expect(callAuth(gateway, client)).resolves.toBeUndefined();
    expect(client.data['role']).toBe('tile');
  });

  it('a SCREEN token authenticates as role player (tile slot untouched)', async () => {
    const screen = makeScreen();
    const tile = makeTile();
    const { repo: tileRepo } = makeTileRepo(tile);
    const gateway = buildGateway(makeScreenRepo(screen), tileRepo);
    const client = makeSocket({ token: SCREEN_RAW_TOKEN, screenSlug: SCREEN_SLUG });

    await expect(callAuth(gateway, client)).resolves.toBeUndefined();
    expect(client.data['role']).toBe('player');
    expect(client.data['screen']).toBe(screen);
    // The tile slot must be untouched on the screen path.
    expect(client.data['tile']).toBeUndefined();
  });

  it('tile token whose issued_at is NULL → policy violation', async () => {
    const tile = makeTile({ tokenIssuedAt: null });
    const { repo: tileRepo } = makeTileRepo(tile);
    const gateway = buildGateway(makeScreenRepo(null), tileRepo);
    const client = makeSocket({ token: TILE_RAW_TOKEN, screenSlug: TILE_SLUG });

    await expect(callAuth(gateway, client)).rejects.toThrow(/policy violation/i);
    expect(client.data['role']).toBeUndefined();
  });

  it('tile token older than MAX_TOKEN_AGE_DAYS → policy violation (1008)', async () => {
    const issuedAt = new Date(
      NOW.getTime() - (MAX_AGE_DAYS + 1) * 24 * 60 * 60 * 1000,
    );
    const tile = makeTile({ tokenIssuedAt: issuedAt });
    const { repo: tileRepo } = makeTileRepo(tile);
    const gateway = buildGateway(makeScreenRepo(null), tileRepo);
    const client = makeSocket({ token: TILE_RAW_TOKEN, screenSlug: TILE_SLUG });

    await expect(callAuth(gateway, client)).rejects.toThrow(/policy violation/i);
    await expect(callAuth(gateway, client)).rejects.toThrow(/1008/);
    expect(client.data['role']).toBeUndefined();
  });

  it('tile token with a MISMATCHED slug → Unauthorized', async () => {
    const tile = makeTile();
    const { repo: tileRepo } = makeTileRepo(tile);
    const gateway = buildGateway(makeScreenRepo(null), tileRepo);
    const client = makeSocket({
      token: TILE_RAW_TOKEN,
      screenSlug: 'some-other-tile',
    });

    await expect(callAuth(gateway, client)).rejects.toThrow(/unauthorized/i);
    expect(client.data['role']).toBeUndefined();
  });

  it('NO screen AND NO tile match → Unauthorized (unknown token)', async () => {
    const { repo: tileRepo } = makeTileRepo(null);
    const gateway = buildGateway(makeScreenRepo(null), tileRepo);
    const client = makeSocket({ token: TILE_RAW_TOKEN, screenSlug: TILE_SLUG });

    await expect(callAuth(gateway, client)).rejects.toThrow(/unauthorized/i);
    expect(client.data['role']).toBeUndefined();
  });
});
