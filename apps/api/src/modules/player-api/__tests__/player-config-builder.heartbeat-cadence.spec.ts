import 'reflect-metadata';
import {
  OrgPlan,
  ScreenOrientation,
  ScreenStatus,
} from '@vewport/shared-types';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';
import { PlayerConfigBuilder } from '../player-config.builder';

/**
 * Phase 3.3 (docs/PERFORMANCE_PLAN.md) — server-tunable heartbeat cadence.
 * `PlayerConfigDto.heartbeatIntervalSeconds` must serve the
 * `PLAYER_HEARTBEAT_INTERVAL_SECONDS` env value (snapshotted at construction),
 * falling back to 30 when the config stub resolves nothing — for BOTH the
 * screen config (`buildConfig`) and the tile config (`buildTileConfig`).
 */

function makeBuilder(cadence?: number): PlayerConfigBuilder {
  return new PlayerConfigBuilder(
    // buildTileConfig walks screenRepo.manager to resolve the wall; a null
    // findOne keeps the wall slot empty without further collaborators.
    {
      manager: {
        getRepository: (): { findOne: () => Promise<null> } => ({
          findOne: async (): Promise<null> => null,
        }),
      },
    } as never, // screenRepo
    {} as never, // designRepo
    {} as never, // playlistsService
    {
      get: jest.fn((key: string): unknown =>
        key === 'PLAYER_HEARTBEAT_INTERVAL_SECONDS' ? cadence : undefined,
      ),
    } as never, // config
    { listOrgFonts: jest.fn(async () => []) } as never, // fonts (ADR 179)
    { listForPlayer: jest.fn(async () => []) } as never, // widgetPlugins (ADR 183)
  );
}

function makeScreen(): Screen {
  return {
    id: 'screen-1',
    slug: 'lobby-1',
    name: 'Lobby',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    forceFullscreen: false,
  } as Screen;
}

function makeOrg(): Organization {
  return {
    id: 'org-1',
    name: 'Acme',
    plan: OrgPlan.PROFESSIONAL,
    branding: null,
    disconnectPinHash: null,
  } as unknown as Organization;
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

describe('PlayerConfigBuilder — heartbeatIntervalSeconds from env (Phase 3.3)', () => {
  it('serves the configured PLAYER_HEARTBEAT_INTERVAL_SECONDS in the screen config', () => {
    const config = makeBuilder(45).buildConfig(
      makeScreen(),
      makeOrg(),
      null,
      null,
      null,
      null,
      null,
    );
    expect(config.heartbeatIntervalSeconds).toBe(45);
    expect(config.wsNamespace).toBe('/screens');
  });

  it('falls back to 30 when the config resolves no value (cut-down rigs)', () => {
    const config = makeBuilder(undefined).buildConfig(
      makeScreen(),
      makeOrg(),
      null,
      null,
      null,
      null,
      null,
    );
    expect(config.heartbeatIntervalSeconds).toBe(30);
  });

  it('serves the same env-derived cadence in the TILE config', async () => {
    const config = await makeBuilder(60).buildTileConfig(makeTile(), makeOrg());
    expect(config.heartbeatIntervalSeconds).toBe(60);
    // Wall unresolvable in this rig — the tile still gets a config shell.
    expect(config.activeVideoWall).toBeNull();
  });
});
