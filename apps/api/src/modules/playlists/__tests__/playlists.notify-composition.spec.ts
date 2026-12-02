import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { CompositionsService } from '../../compositions/compositions.service';
import type { Design } from '../../designs/entities/design.entity';
import type { ScreensService } from '../../screens/screens.service';
import { PlaylistItem } from '../entities/playlist-item.entity';
import { Playlist } from '../entities/playlist.entity';
import { PlaylistsService } from '../playlists.service';

/**
 * Unit tests for the Phase 6b live-binding fan-out
 * {@link PlaylistsService.notifyCompositionUpdated}.
 *
 * No real database: every dependency is a hand-rolled jest.fn stub, and only
 * the fields the method under test actually touches carry behaviour:
 *
 *  - `config.get('REALTIME_LIVE_BINDING', …)` gates the whole method (default
 *    off);
 *  - `playlistRepo.manager.query(SQL, params)` resolves the
 *    Composition → PlaylistItem → Playlist reverse lookup;
 *  - `screensService.notifyPlaylistUpdated(orgId, playlistId, reason)` is the
 *    per-affected-playlist emit (reached via the private
 *    `fanOutPlaylistUpdated`).
 */

// ───────────────────────────────────────────────────────────────────
// Stubs
// ───────────────────────────────────────────────────────────────────

interface PlaylistRepoFake {
  repo: Repository<Playlist>;
  /** The jest.fn backing `playlistRepo.manager.query`. */
  managerQuery: jest.Mock;
  /** Program the rows `manager.query` resolves with. */
  setManagerQueryRows: (rows: Array<{ playlistId: string }>) => void;
}

function makePlaylistRepo(): PlaylistRepoFake {
  let managerQueryRows: Array<{ playlistId: string }> = [];
  const managerQuery = jest.fn(
    async (): Promise<Array<{ playlistId: string }>> => managerQueryRows,
  );

  const repo = {
    manager: { query: managerQuery },
  } as unknown as Repository<Playlist>;

  return {
    repo,
    managerQuery,
    setManagerQueryRows(rows: Array<{ playlistId: string }>): void {
      managerQueryRows = rows;
    },
  };
}

interface ScreensServiceFake {
  service: ScreensService;
  notifyPlaylistUpdated: jest.Mock;
  /** Phase 6c editor-presence broadcast (fired unconditionally inside the flag gate). */
  notifyEntityUpdated: jest.Mock;
}

function makeScreensService(): ScreensServiceFake {
  const notifyPlaylistUpdated = jest.fn(async (): Promise<void> => undefined);
  const notifyEntityUpdated = jest.fn(async (): Promise<void> => undefined);
  const service = {
    notifyPlaylistUpdated,
    notifyEntityUpdated,
  } as unknown as ScreensService;
  return { service, notifyPlaylistUpdated, notifyEntityUpdated };
}

interface ConfigFake {
  config: ConfigService<EnvConfig, true>;
  get: jest.Mock;
  /** Programmable REALTIME_LIVE_BINDING flag (default false). */
  setFlag: (value: boolean) => void;
}

function makeConfig(): ConfigFake {
  let flag = false;
  const get = jest.fn((): boolean => flag);
  const config = { get } as unknown as ConfigService<EnvConfig, true>;
  return {
    config,
    get,
    setFlag(value: boolean): void {
      flag = value;
    },
  };
}

interface Harness {
  service: PlaylistsService;
  playlistRepo: PlaylistRepoFake;
  screens: ScreensServiceFake;
  config: ConfigFake;
}

function makeHarness(): Harness {
  const playlistRepo = makePlaylistRepo();
  const screens = makeScreensService();
  const config = makeConfig();

  // Constructor arg order (see PlaylistsService):
  // playlistRepo, itemRepo, designRepo, dataSource, screensService,
  // compositions, config. Only playlistRepo / screensService / config carry
  // behaviour; the rest are inert stubs the method never touches.
  const itemRepo = {} as unknown as Repository<PlaylistItem>;
  const designRepo = {} as unknown as Repository<Design>;
  const dataSource = {} as unknown as DataSource;
  const compositions = {} as unknown as CompositionsService;

  const service = new PlaylistsService(
    playlistRepo.repo,
    itemRepo,
    designRepo,
    dataSource,
    screens.service,
    compositions,
    config.config,
    {} as never, // mediaRepo (P3)
  );

  return { service, playlistRepo, screens, config };
}

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const COMPOSITION_ID = '22222222-2222-4222-8222-222222222222';
const PLAYLIST_1 = '33333333-3333-4333-8333-333333333333';
const PLAYLIST_2 = '44444444-4444-4444-8444-444444444444';

// ───────────────────────────────────────────────────────────────────
// notifyCompositionUpdated
// ───────────────────────────────────────────────────────────────────

describe('PlaylistsService.notifyCompositionUpdated', () => {
  it('is a no-op when REALTIME_LIVE_BINDING is off (no query, no emit)', async () => {
    const { service, playlistRepo, screens, config } = makeHarness();
    config.setFlag(false);
    playlistRepo.setManagerQueryRows([{ playlistId: PLAYLIST_1 }]);

    await service.notifyCompositionUpdated(ORG_ID, COMPOSITION_ID);

    expect(playlistRepo.managerQuery).not.toHaveBeenCalled();
    expect(screens.notifyPlaylistUpdated).not.toHaveBeenCalled();
    // Phase 6c editor-presence broadcast is also gated by the same flag.
    expect(screens.notifyEntityUpdated).not.toHaveBeenCalled();
  });

  it('fans out playlist-updated to every affected playlist when the flag is on', async () => {
    const { service, playlistRepo, screens, config } = makeHarness();
    config.setFlag(true);
    playlistRepo.setManagerQueryRows([
      { playlistId: PLAYLIST_1 },
      { playlistId: PLAYLIST_2 },
    ]);

    await service.notifyCompositionUpdated(ORG_ID, COMPOSITION_ID, 'actor-user');

    // Phase 6c: the editor-presence broadcast fires once for this
    // composition, carrying the threaded actor user id.
    expect(screens.notifyEntityUpdated).toHaveBeenCalledTimes(1);
    expect(screens.notifyEntityUpdated).toHaveBeenCalledWith(
      ORG_ID,
      'composition',
      COMPOSITION_ID,
      'actor-user',
    );

    // Reverse lookup is parameterised with [compositionId, orgId].
    expect(playlistRepo.managerQuery).toHaveBeenCalledTimes(1);
    expect(playlistRepo.managerQuery.mock.calls[0]?.[1]).toEqual([
      COMPOSITION_ID,
      ORG_ID,
    ]);

    // One emit per affected playlist, each carrying the playlist-updated reason.
    expect(screens.notifyPlaylistUpdated).toHaveBeenCalledTimes(2);
    expect(screens.notifyPlaylistUpdated).toHaveBeenNthCalledWith(
      1,
      ORG_ID,
      PLAYLIST_1,
      'playlist-updated',
    );
    expect(screens.notifyPlaylistUpdated).toHaveBeenNthCalledWith(
      2,
      ORG_ID,
      PLAYLIST_2,
      'playlist-updated',
    );
  });

  it('does not emit when the flag is on but no playlist references the composition', async () => {
    const { service, playlistRepo, screens, config } = makeHarness();
    config.setFlag(true);
    playlistRepo.setManagerQueryRows([]);

    await service.notifyCompositionUpdated(ORG_ID, COMPOSITION_ID);

    expect(playlistRepo.managerQuery).toHaveBeenCalledTimes(1);
    expect(screens.notifyPlaylistUpdated).not.toHaveBeenCalled();
  });
});
