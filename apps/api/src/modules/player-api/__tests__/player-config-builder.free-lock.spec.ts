import 'reflect-metadata';
import { OrgPlan } from '@vewport/shared-types';
import { PlayerConfigBuilder } from '../player-config.builder';
import type { Screen } from '../../screens/entities/screen.entity';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';

/**
 * Free-period `playbackLock` ↔ checkout purchasability.
 *
 * The expired-FREE holding card tells the operator to "upgrade to resume" —
 * so it must only render while at least one BILLING_PRICE_* checkout price is
 * configured. With billing dark (no prices), every checkout 400s and the lock
 * would be a dead end: PlayerConfigBuilder suppresses it for BOTH device
 * kinds (screen `buildConfig` and wall-native tile `buildTileConfig`),
 * mirroring TenantGuard's mutation gate.
 */

function makeBuilder(prices: Record<string, string>): PlayerConfigBuilder {
  // buildConfig is pure and buildTileConfig only touches the wall repo, which
  // resolves to "missing wall" here (a recoverable null, irrelevant to the lock).
  const wallRepo = { findOne: jest.fn(async () => null) };
  const screenRepo = { manager: { getRepository: jest.fn(() => wallRepo) } };
  const config = {
    get: jest.fn((key: string) =>
      key === 'VIDEOWALL_CLOCK_SYNC' ? false : prices[key],
    ),
  };
  return new PlayerConfigBuilder(
    screenRepo as never,
    {} as never, // designRepo — unused here
    {} as never, // playlistsService — unused here (no zones resolve)
    config as never,
    { listOrgFonts: jest.fn(async () => []) } as never, // fonts (ADR 179)
    { listForPlayer: jest.fn(async () => []) } as never, // widgetPlugins (ADR 183)
  );
}

const PRICED = { BILLING_PRICE_STARTER: 'price_starter_monthly' };
const UNPRICED: Record<string, string> = {};

function makeScreen(): Screen {
  return {
    id: 'screen-1',
    slug: 'lobby',
    name: 'Lobby',
    orientation: 'landscape',
    resolutionW: 1920,
    resolutionH: 1080,
    status: 'online',
    organizationId: 'org-1',
  } as unknown as Screen;
}

function makeTile(): VideoWallTile {
  return {
    id: 'tile-1',
    videoWallId: 'wall-1',
    organizationId: 'org-1',
    name: 'Right panel',
    slug: 'right-panel-abcd',
    orientation: 'landscape',
    status: 'online',
    resolutionW: 1920,
    resolutionH: 1080,
    viewport: { x: 0, y: 0, w: 1920, h: 1080 },
  } as VideoWallTile;
}

/** A FREE org whose complimentary period lapsed months ago. */
const EXPIRED_ORG = {
  id: 'org-1',
  name: 'Acme',
  plan: OrgPlan.FREE,
  branding: null,
  disconnectPinHash: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  freeExpiresAt: new Date('2026-02-01T00:00:00.000Z'),
} as unknown as Organization;

/** A FREE org still comfortably inside its complimentary period. */
const LIVE_ORG = {
  ...EXPIRED_ORG,
  createdAt: new Date(),
  freeExpiresAt: null,
} as unknown as Organization;

function buildScreenConfig(builder: PlayerConfigBuilder, org: Organization) {
  return builder.buildConfig(makeScreen(), org, null, null, null, null, null);
}

describe('PlayerConfigBuilder — free-period playbackLock vs checkout purchasability', () => {
  it('SCREEN: locks playback on an expired FREE org when a checkout price is configured (existing behavior pinned)', () => {
    const config = buildScreenConfig(makeBuilder(PRICED), EXPIRED_ORG);
    expect(config.playbackLock).toEqual({
      reason: 'free_expired',
      title: 'Free period ended',
      message: 'Upgrade your Vewport plan to resume playback on this screen.',
    });
    // The FREE watermark is independent of the lock.
    expect(config.showWatermark).toBe(true);
  });

  it('SCREEN: suppresses the lock while checkout is unpurchasable (no BILLING_PRICE_* configured)', () => {
    const config = buildScreenConfig(makeBuilder(UNPRICED), EXPIRED_ORG);
    expect(config.playbackLock).toBeNull();
    // Watermark still applies — only the dead-end lock is suppressed.
    expect(config.showWatermark).toBe(true);
  });

  it('SCREEN: never locks inside the free period, priced or not', () => {
    expect(buildScreenConfig(makeBuilder(PRICED), LIVE_ORG).playbackLock).toBeNull();
    expect(buildScreenConfig(makeBuilder(UNPRICED), LIVE_ORG).playbackLock).toBeNull();
  });

  it('TILE: locks playback on an expired FREE org when priced (existing behavior pinned)', async () => {
    const config = await makeBuilder(PRICED).buildTileConfig(makeTile(), EXPIRED_ORG);
    expect(config.playbackLock).toEqual({
      reason: 'free_expired',
      title: 'Free period ended',
      message: 'Upgrade your Vewport plan to resume playback on this screen.',
    });
  });

  it('TILE: suppresses the lock while checkout is unpurchasable', async () => {
    const config = await makeBuilder(UNPRICED).buildTileConfig(makeTile(), EXPIRED_ORG);
    expect(config.playbackLock).toBeNull();
    expect(config.showWatermark).toBe(true);
  });
});
