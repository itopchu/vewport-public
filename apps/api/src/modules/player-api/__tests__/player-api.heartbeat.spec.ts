import 'reflect-metadata';
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import type { Request } from 'express';
import { ScreenStatus } from '@vewport/shared-types';
import {
  SCREEN_NOW_PLAYING_CHANNEL,
  type ScreenNowPlayingMessage,
} from '../../../redis/redis.constants';
import type {
  RecordedPresenceBeat,
  ScreenPresenceBeat,
} from '../../screens/gateways/screen-presence.service';
import { PlayerApiController } from '../player-api.controller';
import type { HeartbeatDto } from '../dto/heartbeat.dto';
import type { Screen } from '../../screens/entities/screen.entity';

/**
 * Targeted unit tests for `POST /v1/player/heartbeat` (Phase 4.4 HTTP-heartbeat
 * hygiene + the Phase 3.3 remainder).
 *
 * The endpoint must persist liveness via a TARGETED `update()` of exactly the
 * heartbeat-owned columns (lastSeenAt, status, lastIp, userAgent, metadata) —
 * NEVER a full-entity `save(screen)`, which rewrites every column from this
 * request's snapshot and clobbers anything written concurrently (the
 * snapshot-clobber bug class the WS gateway's onHeartbeat already guards
 * against). The jsonb `metadata` column keeps read-merge-write semantics
 * scoped to that ONE column, is omitted from the patch entirely when the
 * beat carries no non-playhead deviceInfo, and NEVER contains the `playhead`
 * key — the sample rides Redis presence (Phase 3.3 remainder).
 *
 * Decimation (Phase 3.3 remainder): the DB write runs on K = 2 cadence
 * derived from the presence beat counter (beats 1, 3, 5, …), immediately on
 * a status transition, and FAILS OPEN (writes) whenever the presence store
 * couldn't supply decimation state. Every accepted beat publishes a
 * `screen:now-playing` message on the Redis bridge channel (4.1, API side).
 */

/** The five columns the HTTP heartbeat owns — nothing more, nothing less. */
const OWNED_COLUMNS = [
  'lastIp',
  'lastSeenAt',
  'metadata',
  'status',
  'userAgent',
] as const;

interface ScreenRepoSpy {
  update: jest.Mock;
  save: jest.Mock;
}

function makeScreenRepo(overrides: Partial<ScreenRepoSpy> = {}): ScreenRepoSpy {
  return {
    update: jest.fn(async () => ({ affected: 1 })),
    save: jest.fn(async () => {
      throw new Error('heartbeat must never full-entity save() the screen');
    }),
    ...overrides,
  };
}

function presenceBeat(
  overrides: Partial<ScreenPresenceBeat> = {},
): ScreenPresenceBeat {
  return {
    lastSeenAt: new Date().toISOString(),
    status: ScreenStatus.ONLINE,
    beats: 1,
    playhead: null,
    ...overrides,
  };
}

function beatResult(
  overrides: Partial<RecordedPresenceBeat> = {},
): RecordedPresenceBeat {
  return {
    current: presenceBeat(),
    previous: null,
    itemChanged: false,
    persisted: true,
    ...overrides,
  };
}

interface Rig {
  controller: PlayerApiController;
  repo: ScreenRepoSpy;
  recordBeat: jest.Mock;
  publish: jest.Mock;
}

function makeRig(repo: ScreenRepoSpy = makeScreenRepo()): Rig {
  const recordBeat = jest.fn(async () => beatResult());
  const publish = jest.fn(async () => 0);
  const controller = new PlayerApiController(
    {} as never, // pairingService
    repo as unknown as never, // screenRepo
    {} as never, // organizationRepo
    {} as never, // screensService
    {} as never, // configBuilder
    {} as never, // payloadSigner
    {} as never, // mediaTokenService
    {} as never, // pairingBurstAlert
    {} as never, // enrollmentTokens
    {} as never, // screenQuota
    {} as never, // tilePlayer
    { recordBeat } as unknown as never, // presence (Phase 3.3 remainder)
    { publish } as unknown as never, // redis (4.1 now-playing bridge)
  );
  return { controller, repo, recordBeat, publish };
}

function makeReq(): Request {
  return {
    headers: { 'user-agent': 'PlayerTV/1.0' },
    ip: '203.0.113.7',
  } as unknown as Request;
}

function makeScreen(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'screen-1',
    organizationId: 'org-1',
    status: ScreenStatus.OFFLINE,
    lastSeenAt: null,
    lastIp: null,
    userAgent: null,
    metadata: { existing: 'kept', appVersion: '1.0.0' },
    ...overrides,
  } as unknown as Screen;
}

describe('PlayerApiController.heartbeat — Phase 4.4 targeted-update hygiene', () => {
  it('persists via update() with EXACTLY the owned columns and never calls save()', async () => {
    const { controller, repo } = makeRig();
    const screen = makeScreen();

    const res = await controller.heartbeat(makeReq(), screen, {
      status: ScreenStatus.ONLINE,
      deviceInfo: { appVersion: '2.0.0' },
    } as HeartbeatDto);

    expect(res.success).toBe(true);
    expect(res.data.accepted).toBe(true);
    expect(typeof res.data.serverTime).toBe('string');

    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledTimes(1);
    const [where, patch] = repo.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    // Tenant-scoped, token-bound row — mirrors the WS gateway's targeted path.
    expect(where).toEqual({ id: 'screen-1', organizationId: 'org-1' });
    // Exactly the owned columns — a sixth column here means a clobber risk.
    expect(Object.keys(patch).sort()).toEqual([...OWNED_COLUMNS]);
    expect(patch).toEqual({
      lastSeenAt: expect.any(Date),
      status: ScreenStatus.ONLINE,
      lastIp: '203.0.113.7',
      userAgent: 'PlayerTV/1.0',
      // Read-merge-write scoped to the jsonb column: fresh keys win, existing
      // keys survive.
      metadata: { existing: 'kept', appVersion: '2.0.0' },
    });
  });

  it('omits metadata from the patch entirely when the beat carries no deviceInfo', async () => {
    const { controller, repo } = makeRig();

    await controller.heartbeat(makeReq(), makeScreen(), {} as HeartbeatDto);

    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledTimes(1);
    const [, patch] = repo.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch).not.toHaveProperty('metadata');
    // Status defaults to ONLINE server-side when the player omits it.
    expect(patch.status).toBe(ScreenStatus.ONLINE);
    expect(Object.keys(patch).sort()).toEqual(
      OWNED_COLUMNS.filter((c) => c !== 'metadata'),
    );
  });

  it('merges deviceInfo onto a screen whose metadata is null', async () => {
    const { controller, repo } = makeRig();
    const screen = makeScreen({ metadata: null } as unknown as Partial<Screen>);

    await controller.heartbeat(makeReq(), screen, {
      deviceInfo: { os: 'tizen' },
    } as HeartbeatDto);

    const [, patch] = repo.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch.metadata).toEqual({ os: 'tizen' });
  });

  it('rejects an oversized deviceInfo with 400 before touching the repository or presence', async () => {
    const { controller, repo, recordBeat, publish } = makeRig();

    await expect(
      controller.heartbeat(makeReq(), makeScreen(), {
        deviceInfo: { blob: 'x'.repeat(5 * 1024) },
      } as HeartbeatDto),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
    expect(recordBeat).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('surfaces a persistence failure as a typed 500 (never swallowed)', async () => {
    const { controller } = makeRig(
      makeScreenRepo({
        update: jest.fn(async () => {
          throw new Error('connection reset');
        }),
      }),
    );

    await expect(
      controller.heartbeat(makeReq(), makeScreen(), {} as HeartbeatDto),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});

describe('PlayerApiController.heartbeat — Phase 3.3 remainder (presence + decimation + now-playing)', () => {
  const PLAYHEAD = {
    itemId: 'item-1',
    index: 0,
    elapsedMs: 43_400,
    lastAdvanceAtMs: 1_700_000_000_000,
  };

  it('splits playhead OUT of the jsonb merge and hands it raw to presence', async () => {
    const { controller, repo, recordBeat } = makeRig();
    const screen = makeScreen();

    await controller.heartbeat(makeReq(), screen, {
      status: ScreenStatus.ONLINE,
      deviceInfo: { appVersion: '2.0.0', playhead: PLAYHEAD },
    } as unknown as HeartbeatDto);

    expect(recordBeat).toHaveBeenCalledWith('org-1', 'screen-1', {
      at: expect.any(Date),
      status: ScreenStatus.ONLINE,
      playhead: PLAYHEAD,
    });
    const [, patch] = repo.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch.metadata as Record<string, unknown>).not.toHaveProperty(
      'playhead',
    );
    expect((patch.metadata as Record<string, unknown>).appVersion).toBe('2.0.0');
  });

  it('a beat whose deviceInfo carries ONLY playhead patches no metadata at all', async () => {
    const { controller, repo } = makeRig();

    await controller.heartbeat(makeReq(), makeScreen(), {
      deviceInfo: { playhead: null },
    } as unknown as HeartbeatDto);

    const [, patch] = repo.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch).not.toHaveProperty('metadata');
  });

  it('K=2 decimation off the presence counter: even steady beats skip the DB, odd beats write', async () => {
    const { controller, repo, recordBeat } = makeRig();
    const screen = makeScreen();

    // Beat 2 (steady): previous known, same status, even counter → skip.
    recordBeat.mockResolvedValueOnce(
      beatResult({
        previous: presenceBeat({ beats: 1 }),
        current: presenceBeat({ beats: 2 }),
      }),
    );
    await controller.heartbeat(makeReq(), screen, {
      status: ScreenStatus.ONLINE,
    } as HeartbeatDto);
    expect(repo.update).not.toHaveBeenCalled();

    // Beat 3 (steady): odd counter → keepalive write.
    recordBeat.mockResolvedValueOnce(
      beatResult({
        previous: presenceBeat({ beats: 2 }),
        current: presenceBeat({ beats: 3 }),
      }),
    );
    await controller.heartbeat(makeReq(), screen, {
      status: ScreenStatus.ONLINE,
    } as HeartbeatDto);
    expect(repo.update).toHaveBeenCalledTimes(1);
  });

  it('a status TRANSITION writes immediately, even on an even (skip) beat', async () => {
    const { controller, repo, recordBeat } = makeRig();

    recordBeat.mockResolvedValueOnce(
      beatResult({
        previous: presenceBeat({ beats: 1, status: ScreenStatus.ONLINE }),
        current: presenceBeat({ beats: 2, status: ScreenStatus.ERROR }),
      }),
    );
    await controller.heartbeat(makeReq(), makeScreen(), {
      status: ScreenStatus.ERROR,
    } as HeartbeatDto);

    expect(repo.update).toHaveBeenCalledTimes(1);
    const [, patch] = repo.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch.status).toBe(ScreenStatus.ERROR);
  });

  it('FAILS OPEN to a DB write when presence could not persist or supply the previous beat', async () => {
    const { controller, repo, recordBeat } = makeRig();

    // Unpersisted presence beat (Redis down) on an even counter → still write.
    recordBeat.mockResolvedValueOnce(
      beatResult({
        previous: presenceBeat({ beats: 1 }),
        current: presenceBeat({ beats: 2 }),
        persisted: false,
      }),
    );
    await controller.heartbeat(makeReq(), makeScreen(), {} as HeartbeatDto);
    expect(repo.update).toHaveBeenCalledTimes(1);

    // Unknown previous beat (first beat / unreadable) → write.
    recordBeat.mockResolvedValueOnce(beatResult({ previous: null }));
    await controller.heartbeat(makeReq(), makeScreen(), {} as HeartbeatDto);
    expect(repo.update).toHaveBeenCalledTimes(2);
  });

  it('publishes screen:now-playing on EVERY accepted beat — including DB-skip beats — with the contract shape', async () => {
    const { controller, repo, recordBeat, publish } = makeRig();

    // A DB-skip beat with a live playhead and an item advance.
    recordBeat.mockResolvedValueOnce(
      beatResult({
        previous: presenceBeat({ beats: 1 }),
        current: presenceBeat({ beats: 2, playhead: PLAYHEAD }),
        itemChanged: true,
      }),
    );
    await controller.heartbeat(makeReq(), makeScreen(), {} as HeartbeatDto);

    expect(repo.update).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(1);
    const [channel, raw] = publish.mock.calls[0] as [string, string];
    expect(channel).toBe(SCREEN_NOW_PLAYING_CHANNEL);
    const message = JSON.parse(raw) as ScreenNowPlayingMessage;
    expect(message).toEqual({
      orgId: 'org-1',
      event: {
        screenId: 'screen-1',
        playhead: {
          itemId: 'item-1',
          positionSeconds: 43,
          durationSeconds: null,
        },
        itemChanged: true,
        at: expect.any(String),
      },
    });
  });

  it('a publish failure never fails an otherwise-recorded heartbeat', async () => {
    const { controller, publish } = makeRig();
    publish.mockRejectedValueOnce(new Error('redis gone'));

    const res = await controller.heartbeat(
      makeReq(),
      makeScreen(),
      {} as HeartbeatDto,
    );
    expect(res.data.accepted).toBe(true);
  });
});
