import 'reflect-metadata';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Screen } from '../../screens/entities/screen.entity';
import type { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';
import { PlayerConfigBuilder } from '../player-config.builder';

/**
 * "Force fullscreen (auto)" on the player-config wire — the flag rides the
 * screen block ONLY when the operator enabled it (omit-when-false, same
 * pattern as the deviceKind:'tile' discriminant), so the default-false
 * fleet's payloads and config ETags stay byte-identical, and tiles (which
 * have no such column) never carry it.
 */

function makeBuilder(): PlayerConfigBuilder {
  // toScreenResponse / toTileScreenResponse are pure mappers — no collaborator
  // is touched, so every constructor dep is an inert stub.
  return new PlayerConfigBuilder(
    {} as never, // screenRepo
    {} as never, // designRepo
    {} as never, // playlistsService
    { get: jest.fn(() => false) } as never, // config
    { listOrgFonts: jest.fn(async () => []) } as never, // fonts (ADR 179)
    { listForPlayer: jest.fn(async () => []) } as never, // widgetPlugins (ADR 183)
  );
}

function makeScreen(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'screen-1',
    slug: 'lobby-1',
    name: 'Lobby',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    forceFullscreen: false,
    ...overrides,
  } as Screen;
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

describe('PlayerConfigBuilder.toScreenResponse — forceFullscreen', () => {
  it('OMITS the field entirely when the entity flag is false', () => {
    const response = makeBuilder().toScreenResponse(makeScreen({ forceFullscreen: false }));
    expect('forceFullscreen' in response).toBe(false);
  });

  it('OMITS the field when the entity flag is undefined (row predating the migration)', () => {
    const screen = makeScreen();
    (screen as { forceFullscreen?: boolean }).forceFullscreen = undefined;
    const response = makeBuilder().toScreenResponse(screen);
    expect('forceFullscreen' in response).toBe(false);
  });

  it('emits forceFullscreen: true when the operator enabled it', () => {
    const response = makeBuilder().toScreenResponse(makeScreen({ forceFullscreen: true }));
    expect(response.forceFullscreen).toBe(true);
  });

  it('keeps the rest of the screen block unchanged', () => {
    const response = makeBuilder().toScreenResponse(makeScreen({ forceFullscreen: true }));
    expect(response).toEqual({
      id: 'screen-1',
      slug: 'lobby-1',
      name: 'Lobby',
      orientation: ScreenOrientation.LANDSCAPE,
      resolutionW: 1920,
      resolutionH: 1080,
      status: ScreenStatus.ONLINE,
      forceFullscreen: true,
    });
  });
});

describe('PlayerConfigBuilder.toTileScreenResponse — forceFullscreen never applies', () => {
  it('never carries forceFullscreen (tiles are kiosk-launched appliances; ETag stability is load-bearing)', () => {
    const response = makeBuilder().toTileScreenResponse(makeTile());
    expect('forceFullscreen' in response).toBe(false);
    expect(response.deviceKind).toBe('tile');
  });
});
