import 'reflect-metadata';
import { OrgPlan } from '@vewport/shared-types';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { VideoWall } from '../../video-walls/entities/video-wall.entity';
import type { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';
import { PlayerConfigBuilder } from '../player-config.builder';

/**
 * Unit tests for {@link PlayerConfigBuilder.buildTileConfig} — the wall-native
 * tile config (video-wall full fork Phase 3). A tile is a pure camera onto its
 * wall, so its config must carry the resolved wall as `activeVideoWall` cropped
 * to the TILE's own viewport, with every other content slot forced null and a
 * `deviceKind:'tile'` discriminant.
 */

const WALL_CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

function makeWall(overrides: Partial<VideoWall> = {}): VideoWall {
  return {
    id: 'wall-1',
    organizationId: 'org-1',
    name: 'Lobby wall',
    virtualW: 3840,
    virtualH: 1080,
    zones: [
      { id: 'z1', name: 'Left', rect: { x: 0, y: 0, w: 1920, h: 1080 }, playlistId: 'pl-1' },
      { id: 'z2', name: 'Right', rect: { x: 1920, y: 0, w: 1920, h: 1080 }, playlistId: null },
    ],
    createdAt: WALL_CREATED_AT,
    ...overrides,
  } as unknown as VideoWall;
}

function makeTile(overrides: Partial<VideoWallTile> = {}): VideoWallTile {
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
    viewport: { x: 1920, y: 0, w: 1920, h: 1080 },
    ...overrides,
  } as VideoWallTile;
}

// A FREE org whose 1-month complimentary period is still live (createdAt today),
// so isFreeExpired() is false and the test asserts the watermark, not the lock.
const ORG = {
  id: 'org-1',
  name: 'Acme',
  plan: OrgPlan.FREE,
  branding: null,
  freeExpiresAt: null,
  createdAt: new Date(),
} as unknown as Organization;

function makeBuilder(opts: {
  wall: VideoWall | null;
  clockSync: boolean;
  resolvePlaylist?: jest.Mock;
}): PlayerConfigBuilder {
  const wallRepo = { findOne: jest.fn(async () => opts.wall) };
  const screenRepo = {
    manager: { getRepository: jest.fn(() => wallRepo) },
  };
  const playlistsService = {
    resolveForPlayer:
      opts.resolvePlaylist ?? jest.fn(async () => ({ id: 'pl-1', name: 'Promos', items: [] })),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'VIDEOWALL_CLOCK_SYNC' ? opts.clockSync : undefined,
    ),
  };
  return new PlayerConfigBuilder(
    screenRepo as never,
    {} as never, // designRepo — unused for tiles
    playlistsService as never,
    config as never,
    { listOrgFonts: jest.fn(async () => []) } as never, // fonts (ADR 179)
    { listForPlayer: jest.fn(async () => []) } as never, // widgetPlugins (ADR 183)
  );
}

describe('PlayerConfigBuilder.buildTileConfig', () => {
  it('renders the wall cropped to the TILE viewport, all other slots null, deviceKind tile', async () => {
    const builder = makeBuilder({ wall: makeWall(), clockSync: false });
    const tile = makeTile();

    const config = await builder.buildTileConfig(tile, ORG);

    expect(config.activeVideoWall).not.toBeNull();
    // The tile's OWN viewport is the crop (not a screen binding).
    expect(config.activeVideoWall?.viewport).toEqual({ x: 1920, y: 0, w: 1920, h: 1080 });
    expect(config.activeVideoWall?.virtualW).toBe(3840);
    expect(config.activeVideoWall?.zones).toHaveLength(2);
    // Zone with a playlist resolves; the null-playlist zone resolves to null.
    expect(config.activeVideoWall?.zones[0].playlist).not.toBeNull();
    expect(config.activeVideoWall?.zones[1].playlist).toBeNull();
    // A tile is NEVER a design / playlist / livestream / kiosk surface.
    expect(config.activeDesign).toBeNull();
    expect(config.activePlaylist).toBeNull();
    expect(config.activeLivestreamUrl).toBeNull();
    expect(config.activeKioskApp).toBeNull();
    expect(config.activeSchedule).toBeNull();
    // Discriminant + no disconnect-PIN flow for tiles.
    expect(config.screen.deviceKind).toBe('tile');
    expect(config.screen.slug).toBe('right-panel-abcd');
    expect(config.disconnectPinRequired).toBe(false);
    // FREE plan ⇒ watermark.
    expect(config.showWatermark).toBe(true);
  });

  it('anchors syncEpochMs to the wall createdAt when clock sync is on', async () => {
    const builder = makeBuilder({ wall: makeWall(), clockSync: true });
    const config = await builder.buildTileConfig(makeTile(), ORG);
    expect(config.activeVideoWall?.syncEpochMs).toBe(WALL_CREATED_AT.getTime());
  });

  it('leaves syncEpochMs null when clock sync is off', async () => {
    const builder = makeBuilder({ wall: makeWall(), clockSync: false });
    const config = await builder.buildTileConfig(makeTile(), ORG);
    expect(config.activeVideoWall?.syncEpochMs).toBeNull();
  });

  it('resolves activeVideoWall to null when the wall is missing (recoverable)', async () => {
    const builder = makeBuilder({ wall: null, clockSync: false });
    const config = await builder.buildTileConfig(makeTile(), ORG);
    expect(config.activeVideoWall).toBeNull();
    expect(config.screen.deviceKind).toBe('tile');
  });

  it('hands every tile EVERY content window (pure camera, no per-tile scoping)', async () => {
    // Content windows are purely spatial: a window is never assigned to one
    // tile, so two tiles of the same wall receive an IDENTICAL window set and
    // only their own viewport differs (the CSS-crop camera model).
    const builder = makeBuilder({ wall: makeWall(), clockSync: false });
    const left = makeTile({
      id: 'tile-left',
      slug: 'left-panel-abcd',
      viewport: { x: 0, y: 0, w: 1920, h: 1080 },
    });
    const right = makeTile();

    const leftConfig = await builder.buildTileConfig(left, ORG);
    const rightConfig = await builder.buildTileConfig(right, ORG);

    const leftZoneIds = leftConfig.activeVideoWall?.zones.map((z) => z.id);
    const rightZoneIds = rightConfig.activeVideoWall?.zones.map((z) => z.id);
    expect(leftZoneIds).toEqual(['z1', 'z2']);
    expect(rightZoneIds).toEqual(leftZoneIds);
    // Only the camera crop differs.
    expect(leftConfig.activeVideoWall?.viewport).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(rightConfig.activeVideoWall?.viewport).toEqual({ x: 1920, y: 0, w: 1920, h: 1080 });
  });
});
