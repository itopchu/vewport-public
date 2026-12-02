import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Socket } from 'socket.io';
import { ScreensGateway } from '../screens.gateway';
import { hashToken } from '../../../../common/tokens/screen-token.util';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type { ScreenPresenceService } from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UsersService } from '../../../users/users.service';
import type { DashboardGateway } from '../dashboard.gateway';

/**
 * Pairing-licensing fix — the /screens WS gateway must mirror the HTTP
 * ScreenTokenGuard: a player handshake carries the screen slug its kiosk URL
 * is rendering (`auth.screenSlug`); the token must belong to THAT screen. A
 * mismatch is rejected; an absent slug (legacy bundle) is allowed so a
 * rolling deploy never drops a paired device.
 */
describe('ScreensGateway — screen URL ↔ token binding', () => {
  const RAW_TOKEN = 'rawscreentoken-slug-bind-fixture-base64url-length-pad-xx';
  const TOKEN_HASH = hashToken(RAW_TOKEN);
  const SCREEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ORG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const SCREEN_SLUG = 'lobby-1';
  const NOW = new Date('2026-05-05T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function makeScreen(): Screen {
    return {
      id: SCREEN_ID,
      organizationId: ORG_ID,
      slug: SCREEN_SLUG,
      tokenHash: TOKEN_HASH,
      tokenIssuedAt: new Date(NOW.getTime()),
      status: 'online',
    } as unknown as Screen;
  }

  function makeRepo(screen: Screen | null): Repository<Screen> {
    return {
      async findOne(): Promise<Screen | null> {
        return screen;
      },
    } as unknown as Repository<Screen>;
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

  function buildGateway(repo: Repository<Screen>): ScreensGateway {
    return new ScreensGateway(
      repo,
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
      {} as unknown as Repository<VideoWallTile>,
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

  async function callAuth(gateway: ScreensGateway, client: Socket): Promise<void> {
    const fn = (
      gateway as unknown as { authenticatePlayer(c: Socket): Promise<void> }
    ).authenticatePlayer.bind(gateway);
    await fn(client);
  }

  it('accepts a handshake whose screenSlug matches the token screen', async () => {
    const screen = makeScreen();
    const gateway = buildGateway(makeRepo(screen));
    const client = makeSocket({ token: RAW_TOKEN, screenSlug: SCREEN_SLUG });

    await expect(callAuth(gateway, client)).resolves.toBeUndefined();
    expect(client.data['role']).toBe('player');
    expect(client.data['screen']).toBe(screen);
  });

  it('rejects a handshake whose screenSlug does not match the token screen', async () => {
    const screen = makeScreen();
    const gateway = buildGateway(makeRepo(screen));
    const client = makeSocket({ token: RAW_TOKEN, screenSlug: 'lobby-2' });

    await expect(callAuth(gateway, client)).rejects.toThrow(/unauthorized/i);
    expect(client.data['role']).toBeUndefined();
  });

  it('allows a handshake with no screenSlug (legacy player bundle)', async () => {
    const screen = makeScreen();
    const gateway = buildGateway(makeRepo(screen));
    const client = makeSocket({ token: RAW_TOKEN });

    await expect(callAuth(gateway, client)).resolves.toBeUndefined();
    expect(client.data['role']).toBe('player');
  });
});
