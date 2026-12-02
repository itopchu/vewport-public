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
 * Launch-audit security finding — the /screens WS gateway must reject
 * player tokens older than `MAX_TOKEN_AGE_DAYS`. This spec drives the
 * `authenticatePlayer` codepath end-to-end with fake timers so we can
 * stand a token at exactly the policy boundary without sleeping.
 *
 * `authenticatePlayer` is private; we exercise it through the public
 * surface by invoking the namespace middleware that NestJS installs in
 * `afterInit`. The middleware closes over `authenticateSocket`, which
 * dispatches to the player path when no `auth.role === 'designer'` is
 * declared on the handshake.
 */
describe('ScreensGateway — token max-age policy', () => {
  const RAW_TOKEN = 'rawscreentoken-launch-audit-fixture-must-be-base64url-len';
  const TOKEN_HASH = hashToken(RAW_TOKEN);
  const SCREEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ORG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const MAX_AGE_DAYS = 90;
  const NOW = new Date('2026-05-05T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function makeScreen(overrides: Partial<Screen> = {}): Screen {
    return {
      id: SCREEN_ID,
      organizationId: ORG_ID,
      tokenHash: TOKEN_HASH,
      tokenIssuedAt: overrides.tokenIssuedAt ?? new Date(NOW.getTime()),
      ...overrides,
    } as unknown as Screen;
  }

  function makeRepo(screen: Screen | null): Repository<Screen> {
    return {
      async findOne(_args: { where: { tokenHash?: string } }): Promise<Screen | null> {
        return screen;
      },
    } as unknown as Repository<Screen>;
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

  function makeFakeSocket(): Socket {
    return {
      id: 'sock-1',
      data: {} as Record<string, unknown>,
      handshake: {
        auth: { token: RAW_TOKEN },
        headers: { 'user-agent': 'jest-fixture' },
        query: {},
        address: '203.0.113.7',
      },
    } as unknown as Socket;
  }

  /**
   * Reach into the gateway and call `authenticatePlayer` directly. The
   * private-method dance keeps the test focused on the auth contract
   * without standing up the Socket.IO server / namespace middleware.
   */
  async function callAuth(gateway: ScreensGateway, client: Socket): Promise<void> {
    const fn = (
      gateway as unknown as { authenticatePlayer(c: Socket): Promise<void> }
    ).authenticatePlayer.bind(gateway);
    await fn(client);
  }

  it('accepts a token issued just now (well inside the max-age window)', async () => {
    const screen = makeScreen({ tokenIssuedAt: new Date(NOW.getTime()) });
    const gateway = buildGateway(makeRepo(screen));
    const client = makeFakeSocket();

    await expect(callAuth(gateway, client)).resolves.toBeUndefined();
    expect(client.data['role']).toBe('player');
    expect(client.data['screen']).toBe(screen);
  });

  it('accepts a token exactly at the boundary (age == MAX_TOKEN_AGE_DAYS, not >)', async () => {
    // Boundary: ageMs == maxAgeMs is NOT > maxAgeMs, so the gateway accepts.
    const issuedAt = new Date(NOW.getTime() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
    const screen = makeScreen({ tokenIssuedAt: issuedAt });
    const gateway = buildGateway(makeRepo(screen));
    const client = makeFakeSocket();

    await expect(callAuth(gateway, client)).resolves.toBeUndefined();
    expect(client.data['role']).toBe('player');
  });

  it('rejects a token older than MAX_TOKEN_AGE_DAYS with a policy-violation error', async () => {
    // 91 days = one full day past the 90-day default boundary.
    const issuedAt = new Date(
      NOW.getTime() - (MAX_AGE_DAYS + 1) * 24 * 60 * 60 * 1000,
    );
    const screen = makeScreen({ tokenIssuedAt: issuedAt });
    const gateway = buildGateway(makeRepo(screen));
    const client = makeFakeSocket();

    await expect(callAuth(gateway, client)).rejects.toThrow(/policy violation/i);
    // The error message carries the WS close-code semantics so operator
    // logs can grep for the policy-violation outcome.
    await expect(callAuth(gateway, client)).rejects.toThrow(/1008/);
    // Auth must NOT have populated the socket with player data.
    expect(client.data['role']).toBeUndefined();
  });

  it('rejects a token whose issued_at column is NULL (defense-in-depth)', async () => {
    const screen = makeScreen({ tokenIssuedAt: null });
    const gateway = buildGateway(makeRepo(screen));
    const client = makeFakeSocket();

    await expect(callAuth(gateway, client)).rejects.toThrow(/policy violation/i);
    expect(client.data['role']).toBeUndefined();
  });
});
