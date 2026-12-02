import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Server, Socket } from 'socket.io';
import { ScreenStatus, TILE_STATUS_EVENT } from '@vewport/shared-types';
import { HEARTBEAT_TRAIL_SAMPLING_FACTOR } from '../../../../config/app.config';
import { ScreensGateway } from '../screens.gateway';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type { ScreenPresenceService } from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UsersService } from '../../../users/users.service';
import type { DashboardGateway } from '../dashboard.gateway';

/**
 * Phase 3.3 (docs/PERFORMANCE_PLAN.md) — heartbeat fan-out decimation.
 *
 * Contract under test (onHeartbeat / onTileHeartbeat):
 *   - An unchanged-status beat broadcasts NOTHING (either namespace) and
 *     writes NO trail row.
 *   - Every 4th beat still broadcasts (keepalive, dual-namespace) and still
 *     INSERTs a `screen_heartbeats` row (sampled trail).
 *   - A status TRANSITION broadcasts + inserts immediately, on both
 *     namespaces, regardless of the beat counter.
 *   - Phase 3.3 remainder: the targeted screens UPDATE is K = 2 decimated
 *     (write beats 1, 3, 5, …; transitions write immediately) — Redis
 *     presence, recorded every beat, is the fresh store.
 */
describe('ScreensGateway — heartbeat fan-out decimation (Phase 3.3)', () => {
  const SCREEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ORG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const TILE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const WALL_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  function makeScreen(): Screen {
    return {
      id: SCREEN_ID,
      organizationId: ORG_ID,
      status: ScreenStatus.ONLINE,
      lastSeenAt: null,
      metadata: {},
    } as unknown as Screen;
  }

  function makeTile(): VideoWallTile {
    return {
      id: TILE_ID,
      videoWallId: WALL_ID,
      organizationId: ORG_ID,
      status: 'online',
      lastSeenAt: null,
    } as unknown as VideoWallTile;
  }

  interface Rig {
    gateway: ScreensGateway;
    screenUpdate: jest.Mock;
    trailSave: jest.Mock;
    screensNamespaceEmit: jest.Mock;
    dashboardNamespaceEmit: jest.Mock;
  }

  function buildGateway(): Rig {
    const screenUpdate = jest.fn().mockResolvedValue({ affected: 1 });
    const screenRepo = {
      update: screenUpdate,
      save: jest.fn().mockResolvedValue({}),
    } as unknown as Repository<Screen>;
    const trailSave = jest.fn().mockResolvedValue({});
    const heartbeatRepo = {
      save: trailSave,
    } as unknown as Repository<ScreenHeartbeat>;
    const tileRepo = {
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    } as unknown as Repository<VideoWallTile>;
    const presence = {
      markOnline: jest.fn().mockResolvedValue(undefined),
      recordBeat: jest.fn().mockResolvedValue({
        current: {
          lastSeenAt: new Date().toISOString(),
          status: 'online',
          beats: 1,
          playhead: null,
        },
        previous: null,
        itemChanged: false,
        persisted: true,
      }),
    } as unknown as ScreenPresenceService;
    const configValues: Record<string, unknown> = {
      JWT_SECRET: 'x'.repeat(32),
      MAX_TOKEN_AGE_DAYS: 90,
      KIOSK_ENABLED: false,
      PLAYER_HEARTBEAT_INTERVAL_SECONDS: 30,
    };
    const gateway = new ScreensGateway(
      screenRepo,
      heartbeatRepo,
      presence,
      {} as unknown as PreviewSessionService,
      {} as unknown as OrganizationsService,
      {} as unknown as UsersService,
      // 4.1 — every accepted beat pushes screen:now-playing through here;
      // stubbed so this spec stays focused on the status fan-out decimation.
      { emitScreenNowPlaying: jest.fn() } as unknown as DashboardGateway,
      {
        get: (key: string): unknown => configValues[key],
      } as unknown as ConfigService<Record<string, unknown>, true>,
      undefined, // webhooks (@Optional)
      undefined, // payloadSigner (@Optional)
      undefined, // kiosk (@Optional)
      tileRepo,
    );
    // Stand up BOTH namespaces so the dual fan-out itself is under test —
    // emitStatus/emitTileStatus must reach /screens AND /dashboard.
    const screensNamespaceEmit = jest.fn();
    const dashboardNamespaceEmit = jest.fn();
    gateway.server = {
      to: jest.fn(() => ({ emit: screensNamespaceEmit })),
    } as unknown as Server;
    (gateway as unknown as { rootServer: unknown }).rootServer = {
      of: jest.fn(() => ({
        to: jest.fn(() => ({ emit: dashboardNamespaceEmit })),
      })),
    };
    return {
      gateway,
      screenUpdate,
      trailSave,
      screensNamespaceEmit,
      dashboardNamespaceEmit,
    };
  }

  /** A player socket as the CONNECT path leaves it: fan-out state seeded ONLINE. */
  function makeConnectedPlayerClient(screen: Screen): Socket {
    return {
      id: 'sock-player-1',
      data: {
        screen,
        role: 'player',
        heartbeatFanout: {
          beats: 0,
          lastBroadcastStatus: ScreenStatus.ONLINE,
          lastTrailStatus: null,
          lastDbStatus: ScreenStatus.ONLINE,
        },
      },
    } as unknown as Socket;
  }

  function makeConnectedTileClient(tile: VideoWallTile): Socket {
    return {
      id: 'sock-tile-1',
      data: {
        tile,
        role: 'tile',
        heartbeatFanout: {
          beats: 0,
          lastBroadcastStatus: 'online',
          lastTrailStatus: null,
          lastDbStatus: 'online',
        },
      },
    } as unknown as Socket;
  }

  it('does not broadcast on an unchanged-status beat, but broadcasts the 4th beat on BOTH namespaces', async () => {
    const rig = buildGateway();
    const client = makeConnectedPlayerClient(makeScreen());

    // Beats 1-3: status unchanged since the connect broadcast → silence.
    for (let i = 0; i < 3; i++) {
      const ack = await rig.gateway.onHeartbeat(client, {
        status: ScreenStatus.ONLINE,
      });
      expect(ack).toEqual({ accepted: true, serverTime: expect.any(String) });
    }
    expect(rig.screensNamespaceEmit).not.toHaveBeenCalled();
    expect(rig.dashboardNamespaceEmit).not.toHaveBeenCalled();

    // Beat 4: keepalive — one emit into EACH namespace.
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(rig.screensNamespaceEmit).toHaveBeenCalledTimes(1);
    expect(rig.dashboardNamespaceEmit).toHaveBeenCalledTimes(1);
    expect(rig.screensNamespaceEmit).toHaveBeenCalledWith(
      'screen:status',
      expect.objectContaining({ screenId: SCREEN_ID, status: ScreenStatus.ONLINE }),
    );
    expect(rig.dashboardNamespaceEmit).toHaveBeenCalledWith(
      'screen:status',
      expect.objectContaining({ screenId: SCREEN_ID, status: ScreenStatus.ONLINE }),
    );
  });

  it('broadcasts a status TRANSITION immediately on both namespaces (no waiting for the keepalive)', async () => {
    const rig = buildGateway();
    const client = makeConnectedPlayerClient(makeScreen());

    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(rig.screensNamespaceEmit).not.toHaveBeenCalled();

    // Beat 2 flips to ERROR — must emit NOW, not on beat 4.
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ERROR });
    expect(rig.screensNamespaceEmit).toHaveBeenCalledTimes(1);
    expect(rig.dashboardNamespaceEmit).toHaveBeenCalledTimes(1);
    expect(rig.screensNamespaceEmit).toHaveBeenCalledWith(
      'screen:status',
      expect.objectContaining({ status: ScreenStatus.ERROR }),
    );

    // Beat 3 recovers to ONLINE — another immediate transition emit.
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(rig.screensNamespaceEmit).toHaveBeenCalledTimes(2);
    expect(rig.screensNamespaceEmit).toHaveBeenLastCalledWith(
      'screen:status',
      expect.objectContaining({ status: ScreenStatus.ONLINE }),
    );
  });

  it('samples the trail INSERT: first beat (trail transition) + every Nth beat, plus on status transitions', async () => {
    const rig = buildGateway();
    const client = makeConnectedPlayerClient(makeScreen());
    expect(HEARTBEAT_TRAIL_SAMPLING_FACTOR).toBe(4);

    // Beat 1: lastTrailStatus is null → counts as a trail transition → row.
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(rig.trailSave).toHaveBeenCalledTimes(1);

    // Beats 2-3: sampled out.
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(rig.trailSave).toHaveBeenCalledTimes(1);

    // Beat 4: Nth-beat sample → row.
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(rig.trailSave).toHaveBeenCalledTimes(2);

    // Beat 5: status transition → immediate row despite the counter.
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ERROR });
    expect(rig.trailSave).toHaveBeenCalledTimes(3);
    expect(rig.trailSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ screenId: SCREEN_ID }),
    );
  });

  it('K=2-decimates the targeted screens UPDATE: 5 steady beats → writes on 1/3/5 only', async () => {
    const rig = buildGateway();
    const client = makeConnectedPlayerClient(makeScreen());

    for (let i = 0; i < 5; i++) {
      await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    }
    expect(rig.screenUpdate).toHaveBeenCalledTimes(3);
  });

  it('a status transition writes the DB immediately even on a skip beat (decimation never delays it)', async () => {
    const rig = buildGateway();
    const client = makeConnectedPlayerClient(makeScreen());

    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE }); // beat 1 → write
    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ERROR }); // beat 2 → transition write
    expect(rig.screenUpdate).toHaveBeenCalledTimes(2);
    const [, patch] = rig.screenUpdate.mock.calls[1] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch.status).toBe(ScreenStatus.ERROR);
  });

  it('decimates tile heartbeat broadcasts identically (keepalive on the 4th beat, both namespaces)', async () => {
    const rig = buildGateway();
    const client = makeConnectedTileClient(makeTile());

    for (let i = 0; i < 3; i++) {
      const ack = await rig.gateway.onHeartbeat(client, undefined);
      expect(ack).toEqual({ accepted: true, serverTime: expect.any(String) });
    }
    expect(rig.screensNamespaceEmit).not.toHaveBeenCalled();
    expect(rig.dashboardNamespaceEmit).not.toHaveBeenCalled();

    await rig.gateway.onHeartbeat(client, undefined);
    expect(rig.screensNamespaceEmit).toHaveBeenCalledTimes(1);
    expect(rig.dashboardNamespaceEmit).toHaveBeenCalledTimes(1);
    expect(rig.screensNamespaceEmit).toHaveBeenCalledWith(
      TILE_STATUS_EVENT,
      expect.objectContaining({ tileId: TILE_ID, videoWallId: WALL_ID, status: 'online' }),
    );
  });

  it('an UNSEEDED socket (no connect state) treats its first beat as a transition — over-emits, never suppresses', async () => {
    const rig = buildGateway();
    const client = {
      id: 'sock-player-2',
      data: { screen: makeScreen(), role: 'player' },
    } as unknown as Socket;

    await rig.gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(rig.screensNamespaceEmit).toHaveBeenCalledTimes(1);
    expect(rig.dashboardNamespaceEmit).toHaveBeenCalledTimes(1);
    expect(rig.trailSave).toHaveBeenCalledTimes(1);
  });
});
