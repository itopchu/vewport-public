import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoWallTile } from '@vewport/shared-types';
import type { AdminVideoWallDetail } from '../admin-api';

/**
 * P7 cutover contract for {@link createAdminVideoWallAdapter}: the deployed
 * admin console must speak the TILE model —
 *
 *   1. the load maps the admin detail (zones / elements / tileCount) onto the
 *      `VideoWall` shape WITHOUT any screen-binding field;
 *   2. the wholesale save forwards ONLY name / virtual size / zones /
 *      elements (never a `screenBindings` payload);
 *   3. the `tiles` source routes list / create / patch / delete through the
 *      admin tile routes (list on open, patch on save).
 *
 * The admin api module is mocked wholesale — this exercises the adapter's
 * mapping + routing, not the gateway fetch layer.
 */

vi.mock('../admin-api', () => ({
  getAdminCompositionDetail: vi.fn(),
  getAdminDesignDetail: vi.fn(),
  getAdminVideoWallDetail: vi.fn(),
  listAdminOrgPlaylists: vi.fn(),
  listAdminVideoWallTiles: vi.fn(),
  createAdminVideoWallTile: vi.fn(),
  updateAdminVideoWallTile: vi.fn(),
  deleteAdminVideoWallTile: vi.fn(),
  saveAdminCompositionPlacements: vi.fn(),
  saveAdminDesignCanvas: vi.fn(),
  saveAdminVideoWallCanvas: vi.fn(),
  updateAdminCompositionMeta: vi.fn(),
  updateAdminDesignMeta: vi.fn(),
  uploadAdminDesignThumbnail: vi.fn(),
}));

import {
  createAdminVideoWallTile,
  deleteAdminVideoWallTile,
  getAdminVideoWallDetail,
  listAdminOrgPlaylists,
  listAdminVideoWallTiles,
  saveAdminVideoWallCanvas,
  updateAdminVideoWallTile,
} from '../admin-api';
import { createAdminVideoWallAdapter } from '../admin-editor-adapters';

const getDetailMock = vi.mocked(getAdminVideoWallDetail);
const saveCanvasMock = vi.mocked(saveAdminVideoWallCanvas);
const listTilesMock = vi.mocked(listAdminVideoWallTiles);
const createTileMock = vi.mocked(createAdminVideoWallTile);
const updateTileMock = vi.mocked(updateAdminVideoWallTile);
const deleteTileMock = vi.mocked(deleteAdminVideoWallTile);
const listPlaylistsMock = vi.mocked(listAdminOrgPlaylists);

function detail(overrides: Partial<AdminVideoWallDetail> = {}): AdminVideoWallDetail {
  return {
    id: 'wall-1',
    organizationId: 'org-1',
    organizationName: 'Acme',
    owner: null,
    name: 'Lobby wall',
    virtualW: 3840,
    virtualH: 1080,
    zones: [
      { id: 'z1', name: 'Left', rect: { x: 0, y: 0, w: 1920, h: 1080 }, playlistId: null },
    ],
    elements: [],
    tileCount: 2,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
    ...overrides,
  } as AdminVideoWallDetail;
}

function tile(overrides: Partial<VideoWallTile> = {}): VideoWallTile {
  return {
    id: 'tile-1',
    videoWallId: 'wall-1',
    organizationId: 'org-1',
    name: 'North',
    slug: 'north',
    aspectW: 16,
    aspectH: 9,
    resolutionW: 1920,
    resolutionH: 1080,
    orientation: 'landscape',
    viewport: { x: 0, y: 0, w: 1920, h: 1080 },
    physical: null,
    positionIndex: 0,
    status: 'pairing',
    enabled: true,
    lastSeenAt: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('createAdminVideoWallAdapter — P7 tile-model contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loadVideoWall maps the detail onto VideoWall with tileCount and no binding field', async () => {
    getDetailMock.mockResolvedValueOnce(detail());
    const adapter = createAdminVideoWallAdapter('org-1');

    const wall = await adapter.loadVideoWall('wall-1');

    expect(wall.id).toBe('wall-1');
    expect(wall.organizationId).toBe('org-1');
    expect(wall.tileCount).toBe(2);
    expect(wall.zones).toHaveLength(1);
    // The legacy binding collection must be gone from the mapped shape.
    expect(wall).not.toHaveProperty('screenBindings');
  });

  it('saveVideoWall forwards the wholesale payload verbatim — and never screenBindings', async () => {
    saveCanvasMock.mockResolvedValueOnce(detail({ name: 'Renamed' }));
    const adapter = createAdminVideoWallAdapter('org-1');

    const payload = {
      name: 'Renamed',
      virtualW: 3840,
      virtualH: 1080,
      zones: [],
      elements: [],
    };
    const saved = await adapter.saveVideoWall('wall-1', payload);

    expect(saveCanvasMock).toHaveBeenCalledWith('wall-1', payload);
    const sent = saveCanvasMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('screenBindings');
    expect(saved.name).toBe('Renamed');
  });

  it('tiles.listTiles / createTile / updateTile / deleteTile route through the admin tile endpoints', async () => {
    const adapter = createAdminVideoWallAdapter('org-1');
    listTilesMock.mockResolvedValueOnce([tile()]);
    createTileMock.mockResolvedValueOnce(tile({ id: 'tile-new' }));
    updateTileMock.mockResolvedValueOnce(tile({ enabled: false }));
    deleteTileMock.mockResolvedValueOnce(undefined);

    await expect(adapter.tiles.listTiles('wall-1')).resolves.toHaveLength(1);
    expect(listTilesMock).toHaveBeenCalledWith('wall-1');

    await adapter.tiles.createTile('wall-1', { name: 'South', aspectW: 16, aspectH: 9 });
    expect(createTileMock).toHaveBeenCalledWith('wall-1', {
      name: 'South',
      aspectW: 16,
      aspectH: 9,
    });

    await adapter.tiles.updateTile('wall-1', 'tile-1', { enabled: false });
    expect(updateTileMock).toHaveBeenCalledWith('wall-1', 'tile-1', { enabled: false });

    await adapter.tiles.deleteTile('wall-1', 'tile-1');
    expect(deleteTileMock).toHaveBeenCalledWith('wall-1', 'tile-1');
  });

  it('listPlaylists is scoped to the TRUE owning org the adapter was built with', async () => {
    listPlaylistsMock.mockResolvedValueOnce([]);
    const adapter = createAdminVideoWallAdapter('org-true');

    await adapter.listPlaylists();

    expect(listPlaylistsMock).toHaveBeenCalledWith('org-true');
  });
});
