import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Socket } from 'socket.io';
import { ScreenStatus } from '@vewport/shared-types';
import { ScreensGateway } from '../screens.gateway';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type {
  RecordedPresenceBeat,
  ScreenPresenceService,
} from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UsersService } from '../../../users/users.service';
import type { DashboardGateway } from '../dashboard.gateway';

/**
 * WS heartbeat persistence contract (Phase 3.3 remainder + the historical
 * "screen preview breaks again" regression guard).
 *
 * Contract under test (onHeartbeat, screen path):
 *   - Persistence is a TARGETED `repo.update(...)` of only the
 *     heartbeat-owned columns — never a full-entity `save(screen)`, which
 *     would write the socket-bound entity's stale snapshot_* columns back
 *     and wipe an out-of-band snapshot commit.
 *   - K = 2 DB decimation: steady-state beats write on beats 1, 3, 5, …
 *     and SKIP beats 2, 4, …; a status TRANSITION always writes
 *     immediately. Presence recordBeat runs on EVERY beat regardless.
 *   - The `playhead` key is split OUT of deviceInfo before the jsonb merge:
 *     it rides Redis presence and never re-enters `screens.metadata`.
 *   - Every accepted beat emits `screen:now-playing` to the org dashboard
 *     room via the DashboardGateway, carrying the presence-built playhead +
 *     the itemChanged flag (Performance Plan 4.1, API side).
 */
describe('ScreensGateway — heartbeat persistence (Phase 3.3 remainder)', () => {
  const SCREEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ORG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  function makeScreen(): Screen {
    return {
      id: SCREEN_ID,
      organizationId: ORG_ID,
      status: ScreenStatus.OFFLINE,
      lastSeenAt: null,
      metadata: {},
      // Stale snapshot columns as captured at connect — a full save() of this
      // object is exactly what must NOT happen on heartbeat.
      snapshotState: null,
      snapshotKey: null,
      snapshotUpdatedAt: null,
      snapshotContentHash: null,
    } as unknown as Screen;
  }

  function beatResult(
    overrides: Partial<RecordedPresenceBeat> = {},
  ): RecordedPresenceBeat {
    return {
      current: {
        lastSeenAt: new Date().toISOString(),
        status: 'online',
        beats: 1,
        playhead: null,
      },
      previous: null,
      itemChanged: false,
      persisted: true,
      ...overrides,
    };
  }

  interface Rig {
    gateway: ScreensGateway;
    update: jest.Mock;
    screenSave: jest.Mock;
    recordBeat: jest.Mock;
    emitScreenNowPlaying: jest.Mock;
  }

  function buildGateway(): Rig {
    const update = jest.fn().mockResolvedValue({ affected: 1 });
    const screenSave = jest.fn().mockResolvedValue({});
    const screenRepo = {
      update,
      save: screenSave,
    } as unknown as Repository<Screen>;
    const heartbeatRepo = {
      save: jest.fn().mockResolvedValue({}),
    } as unknown as Repository<ScreenHeartbeat>;
    const recordBeat = jest.fn().mockResolvedValue(beatResult());
    const presence = {
      markOnline: jest.fn().mockResolvedValue(undefined),
      recordBeat,
    } as unknown as ScreenPresenceService;
    const emitScreenNowPlaying = jest.fn();
    const dashboardGateway = {
      emitScreenNowPlaying,
    } as unknown as DashboardGateway;
    const gateway = new ScreensGateway(
      screenRepo,
      heartbeatRepo,
      presence,
      {} as unknown as PreviewSessionService,
      {} as unknown as OrganizationsService,
      {} as unknown as UsersService,
      dashboardGateway,
      { get: (): unknown => undefined } as unknown as ConfigService<
        Record<string, unknown>,
        true
      >,
      undefined, // webhooks (@Optional)
      undefined, // payloadSigner (@Optional)
      undefined, // kiosk (@Optional)
      {} as unknown as Repository<VideoWallTile>,
    );
    // emitStatus broadcasts over the WS server, which isn't stood up here.
    (gateway as unknown as { emitStatus: () => void }).emitStatus = jest.fn();
    return { gateway, update, screenSave, recordBeat, emitScreenNowPlaying };
  }

  function makeClient(screen: Screen): Socket {
    return {
      id: 'sock-1',
      data: { screen, role: 'player' },
    } as unknown as Socket;
  }

  it('writes only status + lastSeenAt via a targeted update, never the snapshot columns', async () => {
    const { gateway, update, screenSave } = buildGateway();
    const client = makeClient(makeScreen());

    const ack = await gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(ack).toEqual({ accepted: true, serverTime: expect.any(String) });

    expect(update).toHaveBeenCalledTimes(1);
    const [criteria, patch] = update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(criteria).toEqual({ id: SCREEN_ID });
    expect(patch).toHaveProperty('status', ScreenStatus.ONLINE);
    expect(patch).toHaveProperty('lastSeenAt');
    // No deviceInfo reported -> metadata is not touched either.
    expect(patch).not.toHaveProperty('metadata');
    // CRUCIAL: the snapshot columns are owned by the commit path and must
    // never appear in a heartbeat write, or they would clobber a fresh frame.
    expect(patch).not.toHaveProperty('snapshotState');
    expect(patch).not.toHaveProperty('snapshotKey');
    expect(patch).not.toHaveProperty('snapshotUpdatedAt');
    expect(patch).not.toHaveProperty('snapshotContentHash');
    // And the full-entity save() (which WOULD clobber) must not be used.
    expect(screenSave).not.toHaveBeenCalled();
  });

  it('persists merged device metadata only when the heartbeat reports it (still no snapshot columns)', async () => {
    const { gateway, update, screenSave } = buildGateway();
    const client = makeClient(makeScreen());

    await gateway.onHeartbeat(client, {
      status: ScreenStatus.ONLINE,
      deviceInfo: { appVersion: '1.2.3' },
    });

    const [, patch] = update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch).toHaveProperty('metadata');
    expect((patch.metadata as Record<string, unknown>).appVersion).toBe('1.2.3');
    expect(patch).not.toHaveProperty('snapshotState');
    expect(screenSave).not.toHaveBeenCalled();
  });

  it('splits playhead OUT of the jsonb merge: metadata keeps the other keys, never the sample', async () => {
    const { gateway, update, recordBeat } = buildGateway();
    const client = makeClient(makeScreen());
    const playhead = {
      itemId: 'item-1',
      index: 0,
      elapsedMs: 5_000,
      lastAdvanceAtMs: 1_700_000_000_000,
    };

    await gateway.onHeartbeat(client, {
      status: ScreenStatus.ONLINE,
      deviceInfo: { appVersion: '1.2.3', playhead },
    });

    const [, patch] = update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect((patch.metadata as Record<string, unknown>).appVersion).toBe('1.2.3');
    expect(patch.metadata as Record<string, unknown>).not.toHaveProperty(
      'playhead',
    );
    // The sample went to presence instead — raw off the wire.
    expect(recordBeat).toHaveBeenCalledWith(ORG_ID, SCREEN_ID, {
      at: expect.any(Date),
      status: ScreenStatus.ONLINE,
      playhead,
    });
  });

  it('a beat whose deviceInfo carries ONLY playhead patches no metadata at all', async () => {
    const { gateway, update } = buildGateway();
    const client = makeClient(makeScreen());

    await gateway.onHeartbeat(client, {
      status: ScreenStatus.ONLINE,
      deviceInfo: { playhead: null },
    });

    const [, patch] = update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch).not.toHaveProperty('metadata');
  });

  it('K=2 decimation: beats 1/3/5 write, beats 2/4 skip — presence records EVERY beat', async () => {
    const { gateway, update, recordBeat } = buildGateway();
    const client = makeClient(makeScreen());

    const expectedWrites = [1, 1, 2, 2, 3];
    for (let beatNo = 1; beatNo <= 5; beatNo += 1) {
      await gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
      expect(update).toHaveBeenCalledTimes(expectedWrites[beatNo - 1]);
      expect(recordBeat).toHaveBeenCalledTimes(beatNo);
    }
  });

  it('a status TRANSITION writes the DB immediately, even on a skip beat', async () => {
    const { gateway, update } = buildGateway();
    const client = makeClient(makeScreen());

    await gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE }); // beat 1 → write
    expect(update).toHaveBeenCalledTimes(1);
    await gateway.onHeartbeat(client, { status: ScreenStatus.ERROR }); // beat 2, transition → write
    expect(update).toHaveBeenCalledTimes(2);
    const [, patch] = update.mock.calls[1] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch.status).toBe(ScreenStatus.ERROR);
    await gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE }); // beat 3, transition (and K-beat) → write
    expect(update).toHaveBeenCalledTimes(3);
    await gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE }); // beat 4, steady skip
    expect(update).toHaveBeenCalledTimes(3);
  });

  it('emits screen:now-playing on EVERY accepted beat with the contract shape, itemChanged flipping per presence', async () => {
    const { gateway, recordBeat, emitScreenNowPlaying } = buildGateway();
    const client = makeClient(makeScreen());

    recordBeat.mockResolvedValueOnce(
      beatResult({
        itemChanged: true,
        current: {
          lastSeenAt: new Date().toISOString(),
          status: 'online',
          beats: 1,
          playhead: {
            itemId: 'item-1',
            index: 0,
            elapsedMs: 43_400,
            lastAdvanceAtMs: 1_700_000_000_000,
          },
        },
      }),
    );
    await gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(emitScreenNowPlaying).toHaveBeenCalledTimes(1);
    expect(emitScreenNowPlaying).toHaveBeenLastCalledWith(ORG_ID, {
      screenId: SCREEN_ID,
      playhead: {
        itemId: 'item-1',
        positionSeconds: 43,
        durationSeconds: null,
      },
      itemChanged: true,
      at: expect.any(String),
    });

    // Steady beat: null playhead tombstone, unchanged item — still emits.
    await gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(emitScreenNowPlaying).toHaveBeenCalledTimes(2);
    expect(emitScreenNowPlaying).toHaveBeenLastCalledWith(ORG_ID, {
      screenId: SCREEN_ID,
      playhead: null,
      itemChanged: false,
      at: expect.any(String),
    });
  });

  it('a broken now-playing emit never fails the ack contract', async () => {
    const { gateway, emitScreenNowPlaying } = buildGateway();
    emitScreenNowPlaying.mockImplementation(() => {
      throw new Error('namespace not ready');
    });
    const client = makeClient(makeScreen());

    const ack = await gateway.onHeartbeat(client, { status: ScreenStatus.ONLINE });
    expect(ack).toEqual({ accepted: true, serverTime: expect.any(String) });
  });
});
