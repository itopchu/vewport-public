import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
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
 * Audit P3 — the in-memory `replayTracker` previously only shrank lazily on
 * reconnect, so a token seen once (then never again) pinned a stale entry for
 * the life of the 24/7 process. `sweepReplayTracker` runs proactively to evict
 * entries whose 1h sliding window has fully drained. This spec drives the
 * sweep with fake timers across the window boundary.
 */
describe('ScreensGateway — replay-tracker sweep', () => {
  const RAW_TOKEN = 'rawscreentoken-sweep-fixture-must-be-base64url-len-padding';
  const TOKEN_HASH = hashToken(RAW_TOKEN);
  const SCREEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const WINDOW_MS = 60 * 60 * 1000;
  const NOW = new Date('2026-05-05T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function makeConfig(): ConfigService<Record<string, unknown>, true> {
    return {
      get(key: string): unknown {
        if (key === 'JWT_SECRET') return 'unit-test-secret-which-is-32-bytes-long';
        if (key === 'MAX_TOKEN_AGE_DAYS') return 90;
        return undefined;
      },
    } as unknown as ConfigService<Record<string, unknown>, true>;
  }

  function buildGateway(): ScreensGateway {
    return new ScreensGateway(
      {} as unknown as Repository<Screen>,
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

  interface TrackerInternals {
    recordTokenUseAndCheckReplay(
      tokenHash: string,
      screenId: string,
      ip: string,
    ): void;
    sweepReplayTracker(): void;
    replayTracker: Map<string, { hits: unknown[]; warned: boolean }>;
  }

  function internals(gateway: ScreensGateway): TrackerInternals {
    return gateway as unknown as TrackerInternals;
  }

  it('evicts an entry whose window has fully drained', () => {
    const gateway = buildGateway();
    const g = internals(gateway);

    g.recordTokenUseAndCheckReplay(TOKEN_HASH, SCREEN_ID, '203.0.113.7');
    expect(g.replayTracker.has(TOKEN_HASH)).toBe(true);

    // Advance just past the 1h window so the single hit is now stale.
    jest.setSystemTime(new Date(NOW.getTime() + WINDOW_MS + 1));
    g.sweepReplayTracker();

    expect(g.replayTracker.has(TOKEN_HASH)).toBe(false);
  });

  it('retains an entry whose hits are still inside the window', () => {
    const gateway = buildGateway();
    const g = internals(gateway);

    g.recordTokenUseAndCheckReplay(TOKEN_HASH, SCREEN_ID, '203.0.113.7');

    // Half a window later — the hit is still live.
    jest.setSystemTime(new Date(NOW.getTime() + WINDOW_MS / 2));
    g.sweepReplayTracker();

    expect(g.replayTracker.has(TOKEN_HASH)).toBe(true);
  });

  it('does not throw on an empty tracker', () => {
    const gateway = buildGateway();
    const g = internals(gateway);
    expect(() => g.sweepReplayTracker()).not.toThrow();
    expect(g.replayTracker.size).toBe(0);
  });
});
