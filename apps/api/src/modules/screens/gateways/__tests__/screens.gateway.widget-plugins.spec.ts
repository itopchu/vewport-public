import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import { ScreenStatus } from '@vewport/shared-types';
import type { Namespace, Server } from 'socket.io';
import type { FindManyOptions, Repository } from 'typeorm';
import type { EnvConfig } from '../../../../config/app.config';
import { WidgetPluginsChangedSignalService } from '../../../../common/signals/widget-plugins-changed-signal.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UsersService } from '../../../users/users.service';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { PlayerConfigEtagCacheService } from '../../services/player-config-etag-cache.service';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type { DashboardGateway } from '../dashboard.gateway';
import type { ScreenPresenceService } from '../screen-presence.service';
import { screenRoom, videoWallRoom } from '../screen-room.util';
import { ScreensGateway } from '../screens.gateway';

const ORG = '11111111-1111-4111-8111-111111111111';
const FOREIGN_ORG = '22222222-2222-4222-8222-222222222222';
const SCREEN = '33333333-3333-4333-8333-333333333333';
const WALL_A = '44444444-4444-4444-8444-444444444444';
const WALL_B = '55555555-5555-4555-8555-555555555555';

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
}

interface RecordedEmit {
  namespace: string;
  room: string;
  event: string;
  payload: unknown;
}

const liveGateways: ScreensGateway[] = [];

function buildGateway() {
  const events: RecordedEmit[] = [];
  const signal = new WidgetPluginsChangedSignalService();
  const rows: Array<Pick<Screen, 'id' | 'organizationId' | 'status'>> = [
    { id: SCREEN, organizationId: ORG, status: ScreenStatus.ONLINE },
    { id: 'owned-offline', organizationId: ORG, status: ScreenStatus.OFFLINE },
    { id: 'foreign-online', organizationId: FOREIGN_ORG, status: ScreenStatus.ONLINE },
  ];
  const tiles: Array<Pick<VideoWallTile, 'videoWallId' | 'organizationId' | 'status'>> = [
    { videoWallId: WALL_A, organizationId: ORG, status: 'online' },
    { videoWallId: WALL_A, organizationId: ORG, status: 'online' },
    { videoWallId: WALL_B, organizationId: ORG, status: 'online' },
    { videoWallId: 'owned-offline-wall', organizationId: ORG, status: 'offline' },
    { videoWallId: 'foreign-online-wall', organizationId: FOREIGN_ORG, status: 'online' },
  ];
  const findScreens = jest.fn(async (options: FindManyOptions<Screen>) => {
    const where = options.where;
    if (!where || Array.isArray(where)) return [];
    return rows.filter(row => row.organizationId === where.organizationId && row.status === where.status).map(row => ({ id: row.id }));
  });
  const findTiles = jest.fn(async (options: FindManyOptions<VideoWallTile>) => {
    const where = options.where;
    if (!where || Array.isArray(where)) return [];
    return tiles.filter(row => row.organizationId === where.organizationId && row.status === where.status).map(row => ({ videoWallId: row.videoWallId }));
  });
  const bumpOrgEpoch = jest.fn(async (_orgId: string): Promise<void> => undefined);
  const invalidateScreen = jest.fn(async (_screenId: string): Promise<void> => undefined);
  const cache = { bumpOrgEpoch, invalidateScreen } as unknown as PlayerConfigEtagCacheService;
  const previewUnsubscribe = jest.fn();
  const preview = { onSessionEnded: jest.fn((_listener: unknown) => previewUnsubscribe) } as unknown as PreviewSessionService;
  const to = (namespace: string, room: string) => ({
    emit(event: string, payload: unknown): void { events.push({ namespace, room, event, payload }); },
  });
  const root = { of: (namespace: string) => ({ to: (room: string) => to(namespace, room) }) } as unknown as Server;
  const namespace = {
    name: '/screens', server: root, use: jest.fn(),
    to: (room: string) => to('/screens', room),
  } as unknown as Namespace;
  const config = { get: (key: string): unknown => {
    if (key === 'JWT_SECRET') return 'synthetic-widget-catalogue-secret';
    if (key === 'MAX_TOKEN_AGE_DAYS' || key === 'PLAYER_HEARTBEAT_INTERVAL_SECONDS') return 30;
    return false;
  } } as unknown as ConfigService<EnvConfig, true>;
  const gateway = new ScreensGateway(
    { find: findScreens } as unknown as Repository<Screen>,
    {} as Repository<ScreenHeartbeat>,
    {} as ScreenPresenceService,
    preview,
    {} as OrganizationsService,
    {} as UsersService,
    {} as DashboardGateway,
    config,
    undefined, // webhooks
    undefined, // payload signer
    undefined, // kiosk
    { find: findTiles } as unknown as Repository<VideoWallTile>,
    undefined, // Redis session-revocation subscriber
    undefined, // video-wall wake signal
    cache,
    signal,
  );
  const logError = jest.fn((_message: string, _stack?: string): void => undefined);
  Object.defineProperty(gateway, 'logger', { value: { log: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: logError } });
  gateway.server = namespace as unknown as Server;
  liveGateways.push(gateway);
  gateway.afterInit(namespace);
  return { gateway, signal, namespace, events, findScreens, findTiles, bumpOrgEpoch, invalidateScreen, logError, previewUnsubscribe };
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
});

afterEach(async () => {
  for (const gateway of liveGateways.splice(0)) await gateway.onModuleDestroy();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('ScreensGateway widget catalogue refresh signal', () => {
  it.each(['epoch', 'screen-invalidation'] as const)('does not resume an in-flight %s refresh after shutdown', async phase => {
    const rig = buildGateway();
    const pending = deferred();
    if (phase === 'epoch') rig.bumpOrgEpoch.mockReturnValueOnce(pending.promise);
    else rig.invalidateScreen.mockReturnValueOnce(pending.promise);
    rig.signal.notifyChanged(ORG); await flushMicrotasks();
    await rig.gateway.onModuleDestroy();
    const eventsBefore = rig.events.length;
    pending.resolve(); await flushMicrotasks();
    expect(rig.events).toHaveLength(eventsBefore);
    if (phase === 'epoch') {
      expect(rig.findScreens).not.toHaveBeenCalled();
      expect(rig.findTiles).not.toHaveBeenCalled();
    }
  });

  it('waits for the org epoch, queries only owned ONLINE devices, deduplicates walls, and waits for each screen invalidation', async () => {
    const rig = buildGateway();
    const epoch = deferred(), invalidation = deferred();
    rig.bumpOrgEpoch.mockReturnValueOnce(epoch.promise);
    rig.invalidateScreen.mockReturnValueOnce(invalidation.promise);

    rig.signal.notifyChanged(ORG);
    expect(rig.bumpOrgEpoch).toHaveBeenCalledWith(ORG);
    expect(rig.findScreens).not.toHaveBeenCalled();
    expect(rig.findTiles).not.toHaveBeenCalled();
    expect(rig.events).toEqual([]);

    epoch.resolve(); await flushMicrotasks();
    expect(rig.findScreens).toHaveBeenCalledTimes(1);
    expect(rig.findScreens).toHaveBeenCalledWith({ where: { organizationId: ORG, status: ScreenStatus.ONLINE }, select: { id: true } });
    expect(rig.findTiles).toHaveBeenCalledTimes(1);
    expect(rig.findTiles).toHaveBeenCalledWith({ where: { organizationId: ORG, status: 'online' }, select: { videoWallId: true } });
    expect(rig.invalidateScreen).toHaveBeenCalledTimes(1);
    expect(rig.invalidateScreen).toHaveBeenCalledWith(SCREEN);
    expect(rig.events.some(event => event.room === screenRoom(SCREEN))).toBe(false);

    invalidation.resolve(); await flushMicrotasks();
    expect(rig.events).toHaveLength(3);
    expect(rig.events).toEqual(expect.arrayContaining([
      { namespace: '/screens', room: videoWallRoom(WALL_A), event: 'config:updated', payload: { videoWallId: WALL_A } },
      { namespace: '/screens', room: videoWallRoom(WALL_B), event: 'config:updated', payload: { videoWallId: WALL_B } },
      { namespace: '/screens', room: screenRoom(SCREEN), event: 'config:updated', payload: { screenId: SCREEN } },
    ]));
    expect(rig.logError).not.toHaveBeenCalled();
  });

  it.each(['epoch', 'query', 'screen-invalidation'] as const)('catches and logs an asynchronous %s failure without an unhandled rejection or stale screen nudge', async phase => {
    const rig = buildGateway();
    const failure = new Error('Synthetic catalogue ' + phase + ' failure');
    if (phase === 'epoch') rig.bumpOrgEpoch.mockRejectedValueOnce(failure);
    if (phase === 'query') rig.findScreens.mockRejectedValueOnce(failure);
    if (phase === 'screen-invalidation') rig.invalidateScreen.mockRejectedValueOnce(failure);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      expect(() => rig.signal.notifyChanged(ORG)).not.toThrow();
      await flushMicrotasks();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      expect(rig.logError).toHaveBeenCalledWith(
        phase === 'screen-invalidation' ? 'Player config invalidation failed' : 'Widget catalogue player refresh failed',
        failure.stack,
      );
      expect(rig.events.some(event => event.room === screenRoom(SCREEN))).toBe(false);
      if (phase !== 'screen-invalidation') expect(rig.events).toEqual([]);
      if (phase === 'epoch') {
        expect(rig.findScreens).not.toHaveBeenCalled();
        expect(rig.findTiles).not.toHaveBeenCalled();
      }
    } finally { process.off('unhandledRejection', onUnhandled); }
  });

  it('does not accumulate catalogue subscriptions on reinit and stops observing the signal on destroy', async () => {
    const rig = buildGateway();
    rig.gateway.afterInit(rig.namespace);
    rig.signal.notifyChanged(ORG); await flushMicrotasks();
    expect(rig.bumpOrgEpoch).toHaveBeenCalledTimes(1);
    expect(rig.findScreens).toHaveBeenCalledTimes(1);
    expect(rig.findTiles).toHaveBeenCalledTimes(1);
    await rig.gateway.onModuleDestroy();
    const eventsBefore = rig.events.length;
    rig.bumpOrgEpoch.mockClear(); rig.findScreens.mockClear(); rig.findTiles.mockClear();
    rig.signal.notifyChanged(ORG); await flushMicrotasks();
    expect(rig.bumpOrgEpoch).not.toHaveBeenCalled();
    expect(rig.findScreens).not.toHaveBeenCalled();
    expect(rig.findTiles).not.toHaveBeenCalled();
    expect(rig.events).toHaveLength(eventsBefore);
    expect(rig.previewUnsubscribe).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});
