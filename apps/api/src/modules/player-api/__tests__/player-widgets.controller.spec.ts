import 'reflect-metadata';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Repository } from 'typeorm';
import {
  SCREEN_SLUG_HEADER,
  type CalendarFeedData,
  type DataSourceData,
  type FxRateData,
  type RssFeedData,
  type SocialCardData,
  type WeatherData,
} from '@vewport/shared-types';
import { PlayerWidgetsController } from '../player-widgets.controller';
import { ScreenTokenGuard } from '../guards/screen-token.guard';
import { hashToken } from '../../../common/tokens/screen-token.util';
import type {
  RecorderTokenClaims,
  RecorderTokenService,
} from '../recorder-token.service';
import type { WidgetsService } from '../../widgets/widgets.service';
import type {
  DataSourcesService,
  ResolvedDataSource,
} from '../../data-sources/data-sources.service';
import { WidgetsController } from '../../widgets/widgets.controller';
import type { Screen } from '../../screens/entities/screen.entity';

/**
 * The player-scoped widget-data route group (SECURITY.md I-35). Two concerns:
 *  1. The controller DELEGATES to the shared WidgetsService and resolves the
 *     data-source org from the guard-bound screen (NEVER a header/param).
 *  2. It is behind ScreenTokenGuard (screen token only, no user JWT) and its
 *     class-level @AllowRecorderGrant() lets the read-only recorder grant reach
 *     it — proven with the REAL Reflector reading the real class metadata.
 */
describe('PlayerWidgetsController — delegation + data-source org resolution', () => {
  const ORG_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const DS_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  function makeScreen(): Screen {
    return { id: 'screen-1', organizationId: ORG_ID, slug: 'lobby-1' } as unknown as Screen;
  }

  function makeWidgets(): {
    widgets: WidgetsService;
    getDataSource: jest.Mock;
    buildSpecRequest: jest.Mock;
    resolveGetDataSource: () => jest.Mock;
  } {
    const getDataSource = jest.fn(async () => ({ columns: [], rows: [] }) as unknown as DataSourceData);
    const buildSpecRequest = jest.fn((spec: string) => ({ config: { kind: 'csv', url: 'x' }, cacheKey: 'spec:' + spec }));
    const widgets = {
      getWeather: jest.fn(async () => ({ temperature: 21 }) as unknown as WeatherData),
      getFxRate: jest.fn(async () => ({ base: 'EUR', quote: 'USD', rate: 1.1 }) as unknown as FxRateData),
      getRssFeed: jest.fn(async () => ({ items: [] }) as unknown as RssFeedData),
      getSocialCard: jest.fn(async () => ({ url: 'u' }) as unknown as SocialCardData),
      getCalendarFeed: jest.fn(async () => ({ events: [] }) as unknown as CalendarFeedData),
      getDataSource,
      buildSpecRequest,
    };
    return {
      widgets: widgets as unknown as WidgetsService,
      getDataSource,
      buildSpecRequest,
      resolveGetDataSource: () => getDataSource,
    };
  }

  function makeDataSources(resolved: ResolvedDataSource): {
    dataSources: DataSourcesService;
    resolve: jest.Mock;
  } {
    const resolve = jest.fn(async () => resolved);
    return {
      dataSources: { resolve } as unknown as DataSourcesService,
      resolve,
    };
  }

  it('weather delegates to WidgetsService.getWeather and wraps the success envelope', async () => {
    const { widgets } = makeWidgets();
    const { dataSources } = makeDataSources({ config: { kind: 'csv', url: 'x' } });
    const controller = new PlayerWidgetsController(widgets, dataSources);

    const res = await controller.weather({ latitude: 41, longitude: 29, units: 'metric' });

    expect(widgets.getWeather).toHaveBeenCalledWith(41, 29, 'metric');
    expect(res).toEqual({ success: true, data: { temperature: 21 } });
  });

  it('fx / rss / social / calendar each delegate to the shared service', async () => {
    const { widgets } = makeWidgets();
    const { dataSources } = makeDataSources({ config: { kind: 'csv', url: 'x' } });
    const controller = new PlayerWidgetsController(widgets, dataSources);

    await controller.fx({ base: 'EUR', quote: 'USD' } as never);
    await controller.rss({ url: 'https://feed.example/rss' } as never);
    await controller.social({ url: 'https://example.com' } as never);
    await controller.calendar({ url: 'https://cal.example/ics', count: 3, includeOngoing: true } as never);

    expect(widgets.getFxRate).toHaveBeenCalledWith('EUR', 'USD');
    expect(widgets.getRssFeed).toHaveBeenCalledWith('https://feed.example/rss');
    expect(widgets.getSocialCard).toHaveBeenCalledWith('https://example.com');
    expect(widgets.getCalendarFeed).toHaveBeenCalledWith('https://cal.example/ics', 3, true);
  });

  it('data-source (saved id) resolves against the SCREEN org, not a param', async () => {
    const { widgets, getDataSource } = makeWidgets();
    const resolved: ResolvedDataSource = {
      config: { kind: 'json', url: 'https://api.example/data' },
      authHeader: { name: 'Authorization', value: 'Bearer secret' },
    };
    const { dataSources, resolve } = makeDataSources(resolved);
    const controller = new PlayerWidgetsController(widgets, dataSources);

    await controller.dataSource(makeScreen(), { dataSourceId: DS_ID });

    // Tenant isolation: org comes from request.screen.organizationId.
    expect(resolve).toHaveBeenCalledWith(ORG_ID, DS_ID);
    expect(getDataSource).toHaveBeenCalledWith({
      config: resolved.config,
      authHeader: resolved.authHeader,
      cacheKey: 'ds:' + DS_ID,
    });
  });

  it('data-source (public spec) uses buildSpecRequest — no org, no credential', async () => {
    const { widgets, getDataSource, buildSpecRequest } = makeWidgets();
    const { dataSources, resolve } = makeDataSources({ config: { kind: 'csv', url: 'x' } });
    const controller = new PlayerWidgetsController(widgets, dataSources);

    await controller.dataSource(makeScreen(), { spec: 'BASE64SPEC' });

    expect(resolve).not.toHaveBeenCalled();
    expect(buildSpecRequest).toHaveBeenCalledWith('BASE64SPEC');
    expect(getDataSource).toHaveBeenCalledWith({ config: { kind: 'csv', url: 'x' }, cacheKey: 'spec:BASE64SPEC' });
  });

  it('data-source with neither spec nor id throws 400', async () => {
    const { widgets } = makeWidgets();
    const { dataSources } = makeDataSources({ config: { kind: 'csv', url: 'x' } });
    const controller = new PlayerWidgetsController(widgets, dataSources);

    await expect(controller.dataSource(makeScreen(), {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('PlayerWidgetsController — ScreenTokenGuard auth (real Reflector honors @AllowRecorderGrant)', () => {
  const RAW_DEVICE_TOKEN = 'device-opaque-token-fixture-base64url-length-padding-xx';
  const DEVICE_TOKEN_HASH = hashToken(RAW_DEVICE_TOKEN);
  const RECORDER_TOKEN = 'recv1.opaque-recorder-grant-fixture';
  const SCREEN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const ORG_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const SCREEN_SLUG = 'lobby-1';

  function makeScreen(): Screen {
    return {
      id: SCREEN_ID,
      organizationId: ORG_ID,
      slug: SCREEN_SLUG,
      tokenHash: DEVICE_TOKEN_HASH,
    } as unknown as Screen;
  }

  /** Emulates both `{ tokenHash, slug? }` (device) and `{ id, organizationId }` (recorder). */
  function makeRepo(screen: Screen | null): Repository<Screen> {
    return {
      async findOne(args: {
        where: { tokenHash?: string; slug?: string; id?: string; organizationId?: string };
      }): Promise<Screen | null> {
        if (!screen) return null;
        const w = args.where;
        if (w.tokenHash !== undefined) {
          if (w.tokenHash !== screen.tokenHash) return null;
          if (w.slug !== undefined && w.slug !== screen.slug) return null;
          return screen;
        }
        if (w.id !== undefined) {
          if (w.id !== screen.id || w.organizationId !== screen.organizationId) return null;
          return screen;
        }
        return null;
      },
    } as unknown as Repository<Screen>;
  }

  function makeRecorderTokens(): RecorderTokenService {
    return {
      isRecorderToken: (t: string): boolean => t.startsWith('recv1.'),
      verify: (): RecorderTokenClaims =>
        ({ screenId: SCREEN_ID, orgId: ORG_ID }) as RecorderTokenClaims,
    } as unknown as RecorderTokenService;
  }

  function makeContext(
    authHeader: string | undefined,
    slugHeader?: string,
  ): { context: ExecutionContext; request: Request } {
    const headers: Record<string, string> = {};
    if (authHeader) headers.authorization = authHeader;
    if (slugHeader) headers[SCREEN_SLUG_HEADER] = slugHeader;
    const request = { headers } as unknown as Request;
    const context = {
      switchToHttp: () => ({ getRequest: <T>(): T => request as unknown as T }),
      // Real handler + class so the real Reflector reads the actual
      // class-level @AllowRecorderGrant() decorator on the new controller.
      getHandler: () => PlayerWidgetsController.prototype.dataSource,
      getClass: () => PlayerWidgetsController,
    } as unknown as ExecutionContext;
    return { context, request };
  }

  it('authenticates a valid screen token and binds the screen (device grant)', async () => {
    const guard = new ScreenTokenGuard(makeRepo(makeScreen()), makeRecorderTokens(), new Reflector());
    const { context, request } = makeContext('Bearer ' + RAW_DEVICE_TOKEN, SCREEN_SLUG);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.screen?.id).toBe(SCREEN_ID);
    expect(request.screenGrant).toBe('device');
  });

  it('401s when no Authorization header is present', async () => {
    const guard = new ScreenTokenGuard(makeRepo(makeScreen()), makeRecorderTokens(), new Reflector());
    const { context } = makeContext(undefined);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('accepts a read-only recorder grant on this route (@AllowRecorderGrant reaches it)', async () => {
    const guard = new ScreenTokenGuard(makeRepo(makeScreen()), makeRecorderTokens(), new Reflector());
    const { context, request } = makeContext('Bearer ' + RECORDER_TOKEN, SCREEN_SLUG);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.screenGrant).toBe('recorder');
    expect(request.screen?.organizationId).toBe(ORG_ID);
  });
});

describe('user-scoped WidgetsController guard chain is unchanged', () => {
  it('still stacks JwtAuthGuard + TenantGuard + RolesGuard (user JWT route intact)', () => {
    const guards = Reflect.getMetadata('__guards__', WidgetsController) as Array<{
      name: string;
    }>;
    const names = guards.map((g) => g.name);
    expect(names).toEqual(['JwtAuthGuard', 'TenantGuard', 'RolesGuard']);
  });
});
