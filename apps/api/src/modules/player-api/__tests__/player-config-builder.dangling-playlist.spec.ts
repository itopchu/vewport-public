import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { PlaylistsService } from '../../playlists/playlists.service';
import { Screen } from '../../screens/entities/screen.entity';
import { PlayerConfigBuilder } from '../player-config.builder';

describe('PlayerConfigBuilder dangling playlist cleanup', () => {
  function fixture(affected: number) {
    const screen = Object.assign(new Screen(), {
      id: 'screen',
      organizationId: 'org',
      currentPlaylistId: 'old-playlist',
      name: 'Stale name',
    });
    const update = jest.fn(async () => ({ affected }));
    const save = jest.fn(() => {
      throw new Error('Whole-row overwrite forbidden');
    });
    const resolve = jest.fn(async () => null);
    const builder = new PlayerConfigBuilder(
      { update, save } as unknown as Repository<Screen>,
      {} as never,
      { resolveForPlayer: resolve } as unknown as PlaylistsService,
      { get: jest.fn(() => false) } as unknown as ConfigService<EnvConfig, true>,
      {} as never,
      {} as never,
    );
    return { screen, update, save, resolve, builder };
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('clears only the still-current dangling reference, scoped to the workspace', async () => {
    const f = fixture(1);
    expect(await f.builder.loadActivePlaylist(f.screen)).toBeNull();
    expect(f.resolve).toHaveBeenCalledWith('org', 'old-playlist');
    expect(f.update).toHaveBeenCalledWith(
      { id: 'screen', organizationId: 'org', currentPlaylistId: 'old-playlist' },
      { currentPlaylistId: null },
    );
    expect(f.screen.currentPlaylistId).toBeNull();
    expect(f.save).not.toHaveBeenCalled();
  });

  it('does not clobber a newer assignment or mutate the local snapshot when the compare fails', async () => {
    const f = fixture(0);
    expect(await f.builder.loadActivePlaylist(f.screen)).toBeNull();
    expect(f.screen.currentPlaylistId).toBe('old-playlist');
    expect(f.save).not.toHaveBeenCalled();
  });

  it('logs failed cleanup without pretending the old row was cleared', async () => {
    const f = fixture(1);
    f.update.mockRejectedValueOnce(new Error('synthetic update failure'));
    expect(await f.builder.loadActivePlaylist(f.screen)).toBeNull();
    expect(f.screen.currentPlaylistId).toBe('old-playlist');
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('Failed to clear dangling'),
      expect.any(String),
    );
    expect(f.save).not.toHaveBeenCalled();
  });
});
