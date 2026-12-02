import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the network layer; we only exercise the path/payload contracts of the
// wall-tile client wrappers.
vi.mock('../api-client', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
}));

import { apiDelete, apiGet, apiPatch, apiPost } from '../api-client';
import {
  createTile,
  deleteTile,
  issueTilePairCode,
  listTiles,
  updateTile,
} from '../video-wall-tiles-api';

const getMock = vi.mocked(apiGet);
const postMock = vi.mocked(apiPost);
const patchMock = vi.mocked(apiPatch);
const deleteMock = vi.mocked(apiDelete);

const WALL = 'wall-1';
const TILE = 'tile-1';

describe('video-wall-tiles-api — path + payload contracts', () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    patchMock.mockReset();
    deleteMock.mockReset();
  });

  it('listTiles GETs the wall-scoped tiles collection', async () => {
    getMock.mockResolvedValueOnce([]);

    await expect(listTiles(WALL)).resolves.toEqual([]);
    expect(getMock).toHaveBeenCalledWith('/video-walls/wall-1/tiles');
  });

  it('createTile POSTs the name + reduced ratio (the add-tile contract)', async () => {
    const row = { id: TILE, name: 'North' };
    postMock.mockResolvedValueOnce(row);

    const result = await createTile(WALL, {
      name: 'North',
      aspectW: 16,
      aspectH: 9,
    });

    expect(result).toBe(row);
    expect(postMock).toHaveBeenCalledWith('/video-walls/wall-1/tiles', {
      name: 'North',
      aspectW: 16,
      aspectH: 9,
    });
  });

  it('updateTile PATCHes only the supplied working-copy fields', async () => {
    const row = { id: TILE, enabled: false };
    patchMock.mockResolvedValueOnce(row);

    const result = await updateTile(WALL, TILE, {
      viewport: { x: 0, y: 0, w: 960, h: 540 },
      enabled: false,
    });

    expect(result).toBe(row);
    expect(patchMock).toHaveBeenCalledWith('/video-walls/wall-1/tiles/tile-1', {
      viewport: { x: 0, y: 0, w: 960, h: 540 },
      enabled: false,
    });
  });

  it('deleteTile DELETEs the tile row', async () => {
    deleteMock.mockResolvedValueOnce(undefined);

    await deleteTile(WALL, TILE);

    expect(deleteMock).toHaveBeenCalledWith('/video-walls/wall-1/tiles/tile-1');
  });

  it('issueTilePairCode POSTs the pair-code mint and returns {code, expiresAt}', async () => {
    const issued = { code: 'A2B3C4', expiresAt: '2026-07-04T00:05:00.000Z' };
    postMock.mockResolvedValueOnce(issued);

    await expect(issueTilePairCode(WALL, TILE)).resolves.toBe(issued);
    expect(postMock).toHaveBeenCalledWith(
      '/video-walls/wall-1/tiles/tile-1/pair-code',
      {},
    );
  });
});
