import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import type { VideoWall } from '../entities/video-wall.entity';
import type { VideoWallTile } from '../entities/video-wall-tile.entity';
import { CreateVideoWallTileDto } from '../dto/create-video-wall-tile.dto';
import { UpdateVideoWallTileDto } from '../dto/update-video-wall-tile.dto';
import { VideoWallTilesService } from '../video-wall-tiles.service';

/**
 * Unit tests for {@link VideoWallTilesService}.
 *
 * Plain in-memory fakes — no real database. Mirrors the
 * video-walls.service.spec mocking style. Focus areas:
 *  - tenant isolation: a tile/wall in another org reads as a 404;
 *  - createTile defaults (resolution from aspect, viewport via
 *    nextTiledViewport for the 1st vs 2nd tile, positionIndex increments);
 *  - slug-uniqueness retry on a duplicate QueryFailedError;
 *  - updateTile recomputes resolution on an aspect change and never mutates
 *    the org / wall id;
 *  - removeTile 404 on a missing id.
 */

interface WallStore {
  rows: VideoWall[];
}
interface TileStore {
  rows: VideoWallTile[];
}

/**
 * A fake `Repository<VideoWall>` covering `findOne` (tenant-scoped read) — the
 * only method the tiles service calls on the wall repo.
 */
function makeWallRepo(store: WallStore) {
  return {
    findOne: jest.fn(
      async (args: {
        where: { id: string; organizationId: string };
      }): Promise<VideoWall | null> =>
        store.rows.find(
          (r) =>
            r.id === args.where.id &&
            r.organizationId === args.where.organizationId,
        ) ?? null,
    ),
  };
}

interface FakeTileRepoConfig {
  /** Number of leading `save()` calls that throw a slug duplicate violation. */
  failSlugTimes?: number;
}

/**
 * A fake `Repository<VideoWallTile>` covering `find`, `findOne`, `create`,
 * `save`, and `remove`. `failSlugTimes` makes the first N `save` calls throw a
 * slug unique-violation so the collision-retry path can be exercised.
 */
function makeTileRepo(store: TileStore, config: FakeTileRepoConfig = {}) {
  let idCounter = 0;
  let slugFailsLeft = config.failSlugTimes ?? 0;
  return {
    find: jest.fn(
      async (args: {
        where: { organizationId: string; videoWallId: string };
        order?: Record<string, 'ASC' | 'DESC'>;
      }): Promise<VideoWallTile[]> => {
        const rows = store.rows.filter(
          (r) =>
            r.organizationId === args.where.organizationId &&
            r.videoWallId === args.where.videoWallId,
        );
        if (args.order?.positionIndex) {
          rows.sort(
            (a, b) =>
              a.positionIndex - b.positionIndex ||
              a.createdAt.getTime() - b.createdAt.getTime(),
          );
        }
        return rows;
      },
    ),
    findOne: jest.fn(
      async (args: {
        where: { id: string; organizationId: string; videoWallId: string };
      }): Promise<VideoWallTile | null> =>
        store.rows.find(
          (r) =>
            r.id === args.where.id &&
            r.organizationId === args.where.organizationId &&
            r.videoWallId === args.where.videoWallId,
        ) ?? null,
    ),
    create: jest.fn(
      (input: Partial<VideoWallTile>): VideoWallTile =>
        ({
          createdAt: new Date(),
          updatedAt: new Date(),
          physical: null,
          status: 'pairing',
          enabled: true,
          orientation: 'landscape',
          ...input,
        }) as VideoWallTile,
    ),
    save: jest.fn(async (entity: VideoWallTile): Promise<VideoWallTile> => {
      if (slugFailsLeft > 0) {
        slugFailsLeft -= 1;
        throw new QueryFailedError(
          'INSERT ...',
          [],
          new Error(
            'duplicate key value violates unique constraint "UQ_video_wall_tiles_slug"',
          ),
        );
      }
      if (!entity.id) {
        idCounter += 1;
        entity.id = 'tile-' + idCounter;
      }
      const idx = store.rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        store.rows[idx] = entity;
      } else {
        store.rows.push(entity);
      }
      return entity;
    }),
    remove: jest.fn(async (entity: VideoWallTile): Promise<VideoWallTile> => {
      store.rows = store.rows.filter((r) => r.id !== entity.id);
      return entity;
    }),
  };
}

function seedWall(
  store: WallStore,
  overrides: Partial<VideoWall> = {},
): VideoWall {
  const wall = {
    id: 'wall-1',
    organizationId: 'org-1',
    name: 'Lobby wall',
    virtualW: 3840,
    virtualH: 1080,
    zones: [],
    elements: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as VideoWall;
  store.rows.push(wall);
  return wall;
}

/**
 * A fake {@link PairingService} covering `issue` — the only method the tiles
 * service calls (full fork Phase 3 tile pairing-code issuance). Returns a stable
 * code so a test can assert it was minted with `kind:'tile'`.
 */
function makePairingService() {
  return {
    issue: jest.fn(
      async (
        _targetId: string,
        _orgId: string,
        _issuedByUserId?: string,
        _kind?: 'screen' | 'tile',
      ) => ({ code: 'K7M-3PQ', expiresAt: new Date('2026-07-01T12:34:56.000Z') }),
    ),
  };
}

/**
 * Fake {@link ScreensGateway} covering the wall-room push the tile service
 * fires after standalone tile mutations (P7). Throw-capable so tests can
 * assert a gateway failure never fails the mutation.
 */
function makeGateway() {
  return { emitConfigUpdatedToWall: jest.fn() };
}

function makeService(
  wallStore: WallStore,
  tileStore: TileStore,
  tileConfig: FakeTileRepoConfig = {},
  pairing: ReturnType<typeof makePairingService> = makePairingService(),
  gateway: ReturnType<typeof makeGateway> = makeGateway(),
): VideoWallTilesService {
  return new VideoWallTilesService(
    makeTileRepo(tileStore, tileConfig) as never,
    makeWallRepo(wallStore) as never,
    pairing as never,
    gateway as never,
  );
}

function makeCreateDto(
  overrides: Partial<CreateVideoWallTileDto> = {},
): CreateVideoWallTileDto {
  const dto = new CreateVideoWallTileDto();
  dto.name = 'Tile';
  return Object.assign(dto, overrides);
}

describe('VideoWallTilesService.createTile', () => {
  it('derives resolution from the default 16:9 aspect and fills the canvas for the FIRST tile', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore, { virtualW: 3840, virtualH: 1080 });
    const service = makeService(wallStore, tileStore);

    const tile = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    expect(tile.aspectW).toBe(16);
    expect(tile.aspectH).toBe(9);
    // 1920 wide, height = round(1920 * 9 / 16) = 1080.
    expect(tile.resolutionW).toBe(1920);
    expect(tile.resolutionH).toBe(1080);
    // The first tile of a wall fills the whole virtual canvas.
    expect(tile.viewport).toEqual({ x: 0, y: 0, w: 3840, h: 1080 });
    expect(tile.positionIndex).toBe(0);
    // organizationId comes from the wall, never the client.
    expect(tile.organizationId).toBe('org-1');
    expect(tile.videoWallId).toBe(wall.id);
    expect(tile.createdByUserId).toBe('user-1');
    expect(tile.slug).toBeDefined();
  });

  it('derives resolution from a supplied aspect ratio', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);

    const tile = await service.createTile(
      'org-1',
      'user-1',
      wall.id,
      makeCreateDto({ aspectW: 4, aspectH: 3 }),
    );

    expect(tile.resolutionW).toBe(1920);
    // round(1920 * 3 / 4) = 1440.
    expect(tile.resolutionH).toBe(1440);
  });

  it('auto-tiles the SECOND tile via nextTiledViewport and increments positionIndex', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore, { virtualW: 3840, virtualH: 1080 });
    const service = makeService(wallStore, tileStore);

    const first = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());
    const second = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    expect(second.positionIndex).toBe(1);
    // The first tile fills the whole canvas (a single-tile wall IS the canvas).
    expect(first.viewport).toEqual({ x: 0, y: 0, w: 3840, h: 1080 });
    // The second tile is auto-tiled into a sub-cell of the 2-up grid — never
    // another full-canvas crop. It sits inside the right-hand half (x >= 1920)
    // and is strictly narrower than the full canvas.
    expect(second.viewport.w).toBeLessThan(3840);
    expect(second.viewport.x).toBeGreaterThanOrEqual(1920);
  });

  it('auto-tiles a THIRD tile into a slot that clears the prior non-full-canvas siblings', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    // Seed two existing half-canvas tiles so the next tile is placed against
    // real sub-rectangles (not a full-canvas first tile) and must clear them.
    seedWall(wallStore, { virtualW: 3840, virtualH: 2160 });
    tileStore.rows.push(
      {
        id: 'pre-1',
        organizationId: 'org-1',
        videoWallId: 'wall-1',
        positionIndex: 0,
        viewport: { x: 0, y: 0, w: 1920, h: 1080 },
        createdAt: new Date(),
      } as unknown as VideoWallTile,
      {
        id: 'pre-2',
        organizationId: 'org-1',
        videoWallId: 'wall-1',
        positionIndex: 1,
        viewport: { x: 1920, y: 0, w: 1920, h: 1080 },
        createdAt: new Date(),
      } as unknown as VideoWallTile,
    );
    const service = makeService(wallStore, tileStore);

    const third = await service.createTile('org-1', 'user-1', 'wall-1', makeCreateDto());

    expect(third.positionIndex).toBe(2);
    const b = third.viewport;
    const clears = (a: { x: number; y: number; w: number; h: number }): boolean =>
      !(a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y);
    expect(clears({ x: 0, y: 0, w: 1920, h: 1080 })).toBe(true);
    expect(clears({ x: 1920, y: 0, w: 1920, h: 1080 })).toBe(true);
  });

  it('retries slug allocation on a duplicate-key QueryFailedError and eventually persists', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    // First two save() calls throw a slug duplicate; the third succeeds.
    const service = makeService(wallStore, tileStore, { failSlugTimes: 2 });

    const tile = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    expect(tile.id).toBeDefined();
    expect(tileStore.rows).toHaveLength(1);
  });

  it('throws NotFound (and creates nothing) for a wall owned by another org', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);

    await expect(
      service.createTile('org-2', 'user-9', wall.id, makeCreateDto()),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tileStore.rows).toHaveLength(0);
  });
});

describe('VideoWallTilesService reads — tenant isolation', () => {
  it('lists only the tiles of the wall, ordered by positionIndex', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore, { virtualW: 3840, virtualH: 1080 });
    const service = makeService(wallStore, tileStore);
    await service.createTile('org-1', 'user-1', wall.id, makeCreateDto({ name: 'A' }));
    await service.createTile('org-1', 'user-1', wall.id, makeCreateDto({ name: 'B' }));

    const tiles = await service.listTiles('org-1', wall.id);

    expect(tiles).toHaveLength(2);
    expect(tiles[0]?.positionIndex).toBe(0);
    expect(tiles[1]?.positionIndex).toBe(1);
  });

  it('listTiles throws NotFound for a wall in another org', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);

    await expect(service.listTiles('org-2', wall.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('getTile returns the tile for its owning org', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    await expect(service.getTile('org-1', wall.id, created.id)).resolves.toMatchObject({
      id: created.id,
    });
  });

  it('getTile throws NotFound for a tile read under a foreign org', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    // The wall itself 404s under org-2, so the tile is unreachable.
    await expect(
      service.getTile('org-2', wall.id, created.id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('getTile throws NotFound for a missing tile id', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);

    await expect(
      service.getTile('org-1', wall.id, 'missing-tile'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('VideoWallTilesService.updateTile', () => {
  it('recomputes resolution when the aspect changes and never mutates org/wall id', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    const dto = new UpdateVideoWallTileDto();
    dto.aspectW = 1;
    dto.aspectH = 1;
    const updated = await service.updateTile('org-1', 'user-2', wall.id, created.id, dto);

    expect(updated.aspectW).toBe(1);
    expect(updated.aspectH).toBe(1);
    // round(1920 * 1 / 1) = 1920.
    expect(updated.resolutionW).toBe(1920);
    expect(updated.resolutionH).toBe(1920);
    // Immutable identity fields.
    expect(updated.organizationId).toBe('org-1');
    expect(updated.videoWallId).toBe(wall.id);
  });

  it('patches only supplied fields (name + enabled) without touching the aspect', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    const dto = new UpdateVideoWallTileDto();
    dto.name = 'Renamed';
    dto.enabled = false;
    const updated = await service.updateTile('org-1', 'user-1', wall.id, created.id, dto);

    expect(updated.name).toBe('Renamed');
    expect(updated.enabled).toBe(false);
    // Aspect/resolution untouched.
    expect(updated.aspectW).toBe(16);
    expect(updated.resolutionH).toBe(1080);
  });

  it('throws NotFound when updating a tile under another org', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    const dto = new UpdateVideoWallTileDto();
    dto.name = 'Hijacked';
    await expect(
      service.updateTile('org-2', 'user-9', wall.id, created.id, dto),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('VideoWallTilesService.removeTile', () => {
  it('deletes a tile of the wall', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    await service.removeTile('org-1', wall.id, created.id);

    expect(tileStore.rows).toHaveLength(0);
  });

  it('throws NotFound for a missing tile id', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);

    await expect(
      service.removeTile('org-1', wall.id, 'missing-tile'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws NotFound and leaves the row intact for another org', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const service = makeService(wallStore, tileStore);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    await expect(
      service.removeTile('org-2', wall.id, created.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tileStore.rows).toHaveLength(1);
  });
});

describe('VideoWallTilesService.issueTilePairingCode (full fork Phase 3)', () => {
  it('issues a kind=tile code bound to the tile id + its wall org + the issuer', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const pairing = makePairingService();
    const service = makeService(wallStore, tileStore, {}, pairing);
    const tile = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    const result = await service.issueTilePairingCode(
      'org-1',
      wall.id,
      tile.id,
      'user-9',
    );

    // The PairingService is invoked with kind 'tile' and the TILE id as target.
    expect(pairing.issue).toHaveBeenCalledWith(tile.id, 'org-1', 'user-9', 'tile');
    expect(result.code).toBe('K7M-3PQ');
  });

  it('404s for a cross-org wall — never mints a code for a foreign tile', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const pairing = makePairingService();
    const service = makeService(wallStore, tileStore, {}, pairing);
    const tile = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    await expect(
      service.issueTilePairingCode('org-2', wall.id, tile.id, 'user-9'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(pairing.issue).not.toHaveBeenCalled();
  });
});

describe('wall-room push on standalone tile mutations (P7)', () => {
  it('updateTile pushes config:updated to the wall room after the save', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const gateway = makeGateway();
    const service = makeService(wallStore, tileStore, {}, makePairingService(), gateway);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());
    gateway.emitConfigUpdatedToWall.mockClear();

    await service.updateTile('org-1', 'user-1', wall.id, created.id, {
      enabled: false,
    } as never);

    expect(gateway.emitConfigUpdatedToWall).toHaveBeenCalledWith(wall.id);
  });

  it('removeTile pushes config:updated to the wall room', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const gateway = makeGateway();
    const service = makeService(wallStore, tileStore, {}, makePairingService(), gateway);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());
    gateway.emitConfigUpdatedToWall.mockClear();

    await service.removeTile('org-1', wall.id, created.id);

    expect(gateway.emitConfigUpdatedToWall).toHaveBeenCalledWith(wall.id);
  });

  it('a gateway throw never fails the mutation (defensive push)', async () => {
    const wallStore: WallStore = { rows: [] };
    const tileStore: TileStore = { rows: [] };
    const wall = seedWall(wallStore);
    const gateway = makeGateway();
    gateway.emitConfigUpdatedToWall.mockImplementation(() => {
      throw new Error('gateway down');
    });
    const service = makeService(wallStore, tileStore, {}, makePairingService(), gateway);
    const created = await service.createTile('org-1', 'user-1', wall.id, makeCreateDto());

    const updated = await service.updateTile('org-1', 'user-1', wall.id, created.id, {
      enabled: false,
    } as never);
    expect(updated.enabled).toBe(false);
  });
});
