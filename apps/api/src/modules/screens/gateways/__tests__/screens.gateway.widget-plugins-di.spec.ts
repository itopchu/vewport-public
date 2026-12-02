import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ScreenStatus } from '@vewport/shared-types';
import type { Namespace, Server } from 'socket.io';
import { SignalsModule } from '../../../../common/signals/signals.module';
import { WidgetPlugin } from '../../../media/entities/widget-plugin.entity';
import { MediaUrlSigner } from '../../../media/services/media-url-signer.service';
import { WidgetBundlePreparationService } from '../../../media/services/widget-bundle-preparation.service';
import { WidgetBundleStorageService } from '../../../media/services/widget-bundle-storage.service';
import { WidgetPluginsService } from '../../../media/services/widget-plugins.service';
import { OrganizationsService } from '../../../organizations/organizations.service';
import { UsersService } from '../../../users/users.service';
import { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import { Screen } from '../../entities/screen.entity';
import { PlayerConfigEtagCacheService } from '../../services/player-config-etag-cache.service';
import { PreviewSessionService } from '../../services/preview-session.service';
import { DashboardGateway } from '../dashboard.gateway';
import { ScreenPresenceService } from '../screen-presence.service';
import { screenRoom } from '../screen-room.util';
import { ScreensGateway } from '../screens.gateway';

const ORG = '11111111-1111-4111-8111-111111111111';
const PLUGIN = '22222222-2222-4222-8222-222222222222';
const SCREEN = '33333333-3333-4333-8333-333333333333';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(accept => { resolve = accept; });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
}

describe('Widget catalogue refresh through Nest dependency injection', () => {
  beforeEach(() => { jest.useFakeTimers({ doNotFake: ['setImmediate'] }); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('injects the shared signal and ETag cache so committed removal invalidates before nudging an owned online screen', async () => {
    const committed = deferred();
    const epoch = deferred();
    const invalidated = deferred();
    const remove = jest.fn(async (_orgId: string, _pluginId: string): Promise<void> => {
      await committed.promise;
    });
    const bumpOrgEpoch = jest.fn((_orgId: string): Promise<void> => epoch.promise);
    const invalidateScreen = jest.fn((_screenId: string): Promise<void> => invalidated.promise);
    const findScreens = jest.fn(async () => [{ id: SCREEN }]);
    const findTiles = jest.fn(async () => []);
    const events: Array<{ namespace: string; room: string; event: string; payload: unknown }> = [];
    const root = {} as Server;
    const namespace = {
      name: '/screens',
      server: root,
      use: jest.fn(),
      to: (room: string) => ({
        emit: (event: string, payload: unknown): void => {
          events.push({ namespace: '/screens', room, event, payload });
        },
      }),
    } as unknown as Namespace;
    const config = { get: (key: string): unknown => {
      if (key === 'JWT_SECRET') return 'synthetic-widget-catalogue-di-secret';
      if (key === 'MAX_TOKEN_AGE_DAYS' || key === 'PLAYER_HEARTBEAT_INTERVAL_SECONDS') return 30;
      return false;
    } };
    let module: TestingModule | undefined;
    try {
      module = await Test.createTestingModule({
        imports: [SignalsModule],
        providers: [
          WidgetPluginsService,
          ScreensGateway,
          { provide: getRepositoryToken(WidgetPlugin), useValue: {} },
          { provide: WidgetBundleStorageService, useValue: { remove } },
          { provide: MediaUrlSigner, useValue: {} },
          { provide: WidgetBundlePreparationService, useValue: {} },
          { provide: getRepositoryToken(Screen), useValue: { find: findScreens } },
          { provide: getRepositoryToken(ScreenHeartbeat), useValue: {} },
          { provide: getRepositoryToken(VideoWallTile), useValue: { find: findTiles } },
          { provide: ScreenPresenceService, useValue: {} },
          { provide: PreviewSessionService, useValue: { onSessionEnded: jest.fn(() => jest.fn()) } },
          { provide: OrganizationsService, useValue: {} },
          { provide: UsersService, useValue: {} },
          { provide: DashboardGateway, useValue: {} },
          { provide: ConfigService, useValue: config },
          { provide: PlayerConfigEtagCacheService, useValue: { bumpOrgEpoch, invalidateScreen } },
        ],
      }).compile();
      const producer = module.get(WidgetPluginsService);
      const gateway = module.get(ScreensGateway);
      gateway.server = namespace as unknown as Server;
      gateway.afterInit(namespace);

      const removing = producer.remove(ORG, PLUGIN);
      expect(remove).toHaveBeenCalledWith(ORG, PLUGIN);
      await flushMicrotasks();
      expect(bumpOrgEpoch).not.toHaveBeenCalled();
      expect(findScreens).not.toHaveBeenCalled();
      expect(findTiles).not.toHaveBeenCalled();

      committed.resolve();
      await removing;
      expect(bumpOrgEpoch).toHaveBeenCalledTimes(1);
      expect(bumpOrgEpoch).toHaveBeenCalledWith(ORG);
      expect(findScreens).not.toHaveBeenCalled();
      expect(findTiles).not.toHaveBeenCalled();
      expect(events).toEqual([]);

      epoch.resolve();
      await flushMicrotasks();
      expect(findScreens).toHaveBeenCalledTimes(1);
      expect(findScreens).toHaveBeenCalledWith({
        where: { organizationId: ORG, status: ScreenStatus.ONLINE },
        select: { id: true },
      });
      expect(findTiles).toHaveBeenCalledTimes(1);
      expect(findTiles).toHaveBeenCalledWith({
        where: { organizationId: ORG, status: 'online' },
        select: { videoWallId: true },
      });
      expect(invalidateScreen).toHaveBeenCalledTimes(1);
      expect(invalidateScreen).toHaveBeenCalledWith(SCREEN);
      expect(events).toEqual([]);

      invalidated.resolve();
      await flushMicrotasks();
      expect(events).toEqual([
        { namespace: '/screens', room: screenRoom(SCREEN), event: 'config:updated', payload: { screenId: SCREEN } },
      ]);
    } finally {
      committed.resolve();
      epoch.resolve();
      invalidated.resolve();
      await flushMicrotasks();
      await module?.close();
    }
  });
});
