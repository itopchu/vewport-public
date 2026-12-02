import 'reflect-metadata';
import {
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type { SelectQueryBuilder } from 'typeorm';
import type { DirectElement, Zone } from '@vewport/shared-types';
import type { ScreensGateway } from '../../screens/gateways/screens.gateway';
import { CreateVideoWallDto } from '../dto/create-video-wall.dto';
import { VideoWall } from '../entities/video-wall.entity';
import { VideoWallsService } from '../video-walls.service';

/**
 * Unit tests for {@link VideoWallsService}.
 *
 * Plain in-memory fakes — no real database. Focus areas:
 *  - create / findOne / findAll / update / remove round-trips;
 *  - tenant isolation: every read / update / delete for an id owned by
 *    a different org must read as a 404, never leak the row;
 *  - JSONB collections (zones / elements) persist and are replaced
 *    wholesale on update;
 *  - the wall-room `config:updated` push on update / delete (since the P7
 *    cutover the wall room is THE push path to a wall's panels — its
 *    physical devices are wall-native tiles, not screens);
 *  - the batched per-wall tile count (`countTilesByWall`, never N+1).
 */

interface Store {
  rows: VideoWall[];
}

/**
 * A fake `Repository<VideoWall>` covering exactly the methods the service
 * uses: `create`, `save`, `findOne`, `remove`, and `createQueryBuilder`.
 * `createQueryBuilder` is backed by a minimal query-builder fake that
 * implements the org-scoped, created-at-descending list path.
 */
function makeRepo(store: Store) {
  let idCounter = 0;

  function makeQueryBuilder(): SelectQueryBuilder<VideoWall> {
    let orgId: string | null = null;
    let take = Number.MAX_SAFE_INTEGER;
    const qb = {
      where(_clause: string, params: { orgId: string }): SelectQueryBuilder<VideoWall> {
        orgId = params.orgId;
        return qb;
      },
      andWhere(): SelectQueryBuilder<VideoWall> {
        return qb;
      },
      orderBy(): SelectQueryBuilder<VideoWall> {
        return qb;
      },
      addOrderBy(): SelectQueryBuilder<VideoWall> {
        return qb;
      },
      take(n: number): SelectQueryBuilder<VideoWall> {
        take = n;
        return qb;
      },
      async getMany(): Promise<VideoWall[]> {
        return store.rows
          .filter((r) => r.organizationId === orgId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, take);
      },
    } as unknown as SelectQueryBuilder<VideoWall>;
    return qb;
  }

  return {
    create: jest.fn(
      (input: Partial<VideoWall>): VideoWall =>
        ({
          createdAt: new Date(),
          updatedAt: new Date(),
          ...input,
        }) as VideoWall,
    ),
    save: jest.fn(async (entity: VideoWall): Promise<VideoWall> => {
      if (!entity.id) {
        idCounter += 1;
        entity.id = 'layout-' + idCounter;
      }
      const idx = store.rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        store.rows[idx] = entity;
      } else {
        store.rows.push(entity);
      }
      return entity;
    }),
    findOne: jest.fn(
      async (args: {
        where: { id: string; organizationId: string; createdById?: string };
      }): Promise<VideoWall | null> =>
        store.rows.find(
          (r) =>
            r.id === args.where.id &&
            r.organizationId === args.where.organizationId &&
            (args.where.createdById === undefined ||
              r.createdById === args.where.createdById),
        ) ?? null,
    ),
    remove: jest.fn(async (entity: VideoWall): Promise<VideoWall> => {
      store.rows = store.rows.filter((r) => r.id !== entity.id);
      return entity;
    }),
    createQueryBuilder: jest.fn(() => makeQueryBuilder()),
  };
}

/**
 * A fake `ScreensGateway` exposing the one fan-out method the service calls:
 * the wall-room `emitConfigUpdatedToWall` push that reaches every connected
 * tile of the wall. `wallEmits` records the wall ids; `throwOnEmit` makes
 * every emit throw, simulating a gateway failure that must NOT fail the
 * video-wall mutation.
 */
interface FakeGateway {
  gateway: ScreensGateway;
  wallEmits: string[];
}

function makeGateway(throwOnEmit = false): FakeGateway {
  const wallEmits: string[] = [];
  const gateway = {
    emitConfigUpdatedToWall(videoWallId: string): void {
      if (throwOnEmit) {
        throw new Error('gateway wall emit failed');
      }
      wallEmits.push(videoWallId);
    },
  };
  return { gateway: gateway as unknown as ScreensGateway, wallEmits };
}

/**
 * A fake tile repository covering only `createQueryBuilder` → the grouped
 * `COUNT(*) GROUP BY video_wall_id` path of {@link VideoWallsService.countTilesByWall}.
 * Seeded with `{ wallId, orgId }` tuples; `failNext` makes the terminal
 * `getRawMany` throw so the 500-wrap path can be asserted.
 */
interface FakeTileRepo {
  repo: { createQueryBuilder: jest.Mock };
  builders: number;
}

function makeTileRepo(
  tiles: Array<{ wallId: string; orgId: string }>,
  failNext = false,
): FakeTileRepo {
  interface FakeTileQb {
    select(): FakeTileQb;
    addSelect(): FakeTileQb;
    where(clause: string, params: { orgId: string }): FakeTileQb;
    andWhere(criteria: { videoWallId?: unknown }): FakeTileQb;
    groupBy(): FakeTileQb;
    getRawMany(): Promise<Array<{ wallId: string; count: string }>>;
  }

  const state = { builders: 0 };
  const createQueryBuilder = jest.fn((): FakeTileQb => {
    state.builders += 1;
    let orgId: string | null = null;
    let wallIds: string[] = [];
    const qb: FakeTileQb = {
      select: () => qb,
      addSelect: () => qb,
      where: (_clause: string, params: { orgId: string }) => {
        orgId = params.orgId;
        return qb;
      },
      andWhere: (criteria: { videoWallId?: unknown }) => {
        // The service passes `{ videoWallId: In([...]) }` — pull the ids out
        // of TypeORM's In() operator wrapper.
        const inOp = criteria.videoWallId as { value: string[] };
        wallIds = inOp.value;
        return qb;
      },
      groupBy: () => qb,
      getRawMany: async (): Promise<Array<{ wallId: string; count: string }>> => {
        if (failNext) {
          throw new Error('db down');
        }
        const counts = new Map<string, number>();
        for (const t of tiles) {
          if (t.orgId !== orgId) continue;
          if (!wallIds.includes(t.wallId)) continue;
          counts.set(t.wallId, (counts.get(t.wallId) ?? 0) + 1);
        }
        return [...counts.entries()].map(([wallId, count]) => ({
          wallId,
          count: String(count),
        }));
      },
    };
    return qb;
  });
  return {
    repo: { createQueryBuilder },
    get builders(): number {
      return state.builders;
    },
  };
}

/**
 * A fake BullMQ queue capturing the jobs `enqueueThumbnail` adds. `failNext`
 * makes the next `add` throw, simulating Redis being down — the service must
 * swallow it.
 */
interface FakeQueue {
  queue: { add: jest.Mock };
  jobs: Array<{ name: string; data: Record<string, unknown> }>;
}

function makeQueue(failNext = false): FakeQueue {
  const jobs: Array<{ name: string; data: Record<string, unknown> }> = [];
  const add = jest.fn(
    async (name: string, data: Record<string, unknown>): Promise<void> => {
      if (failNext) {
        throw new Error('redis down');
      }
      jobs.push({ name, data });
    },
  );
  return { queue: { add }, jobs };
}

function makeService(
  store: Store,
  gateway: FakeGateway = makeGateway(),
  queue: FakeQueue = makeQueue(),
  tileRepo: FakeTileRepo = makeTileRepo([]),
): VideoWallsService {
  // Phase 4b inserted a MediaAsset repo dependency so the cross-user media
  // reference validator has a query target. These tests don't pass an
  // ownership scope through to create/update/remove, so the validator
  // branch is never hit and a stub repo is fine.
  const mediaRepoStub = {} as unknown as ConstructorParameters<
    typeof VideoWallsService
  >[1];
  return new VideoWallsService(
    makeRepo(store) as never,
    mediaRepoStub,
    tileRepo.repo as never,
    gateway.gateway,
    queue.queue as never,
  );
}

const SAMPLE_ZONE: Zone = {
  id: 'zone-1',
  name: 'Specials',
  rect: { x: 0, y: 0, w: 1920, h: 1080 },
  playlistId: null,
};

const SAMPLE_ELEMENT: DirectElement = {
  id: 'el-1',
  kind: 'text',
  rect: { x: 10, y: 10, w: 200, h: 60 },
  payload: { text: 'Welcome' },
};

function makeCreateDto(overrides: Partial<CreateVideoWallDto> = {}): CreateVideoWallDto {
  const dto = new CreateVideoWallDto();
  dto.name = 'Lobby video wall';
  return Object.assign(dto, overrides);
}

describe('VideoWallsService.create', () => {
  it('persists a layout with default-empty JSONB collections', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);

    const layout = await service.create('org-1', 'user-1', makeCreateDto());

    expect(layout.id).toBeDefined();
    expect(layout.organizationId).toBe('org-1');
    expect(layout.name).toBe('Lobby video wall');
    expect(layout.zones).toEqual([]);
    expect(layout.elements).toEqual([]);
    expect(layout.createdById).toBe('user-1');
    expect(layout.lastEditedById).toBe('user-1');
    expect(store.rows).toHaveLength(1);
  });

  it('persists supplied zones / elements', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);

    const layout = await service.create(
      'org-1',
      'user-1',
      makeCreateDto({
        zones: [SAMPLE_ZONE],
        elements: [SAMPLE_ELEMENT],
      }),
    );

    expect(layout.zones).toEqual([SAMPLE_ZONE]);
    expect(layout.elements).toEqual([SAMPLE_ELEMENT]);
  });
});

describe('VideoWallsService.findOne tenant isolation', () => {
  it('returns the layout for the owning org', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);
    const created = await service.create('org-1', 'user-1', makeCreateDto());

    await expect(service.findOne('org-1', created.id)).resolves.toMatchObject({
      id: created.id,
    });
  });

  it('throws NotFound for a layout owned by another org', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);
    const created = await service.create('org-1', 'user-1', makeCreateDto());

    await expect(service.findOne('org-2', created.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws NotFound for an id that does not exist', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);

    await expect(
      service.findOne('org-1', 'missing-id'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('VideoWallsService.findAll', () => {
  it('returns only layouts of the caller org, newest first', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);

    const first = await service.create('org-1', 'user-1', makeCreateDto({ name: 'A' }));
    // Force a strictly-later createdAt so the ordering assertion is stable.
    const second = await service.create('org-1', 'user-1', makeCreateDto({ name: 'B' }));
    second.createdAt = new Date(first.createdAt.getTime() + 1000);
    await service.create('org-2', 'user-9', makeCreateDto({ name: 'OtherOrg' }));

    const page = await service.findAll('org-1', { pageSize: 20 });

    expect(page.data).toHaveLength(2);
    expect(page.data.every((l) => l.organizationId === 'org-1')).toBe(true);
    expect(page.data[0]?.name).toBe('B');
    expect(page.data[1]?.name).toBe('A');
    expect(page.nextCursor).toBeNull();
  });

  it('emits a nextCursor when more rows exist than the page size', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);

    for (let i = 0; i < 3; i += 1) {
      const row = await service.create('org-1', 'user-1', makeCreateDto());
      row.createdAt = new Date(2_000_000_000_000 + i * 1000);
    }

    const page = await service.findAll('org-1', { pageSize: 2 });

    expect(page.data).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
  });
});

describe('VideoWallsService.update', () => {
  it('patches only the supplied fields and stamps the editor', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);
    const created = await service.create('org-1', 'user-1', makeCreateDto());

    const updated = await service.update('org-1', 'user-2', created.id, {
      name: 'Renamed wall',
      zones: [SAMPLE_ZONE],
    });

    expect(updated.name).toBe('Renamed wall');
    expect(updated.zones).toEqual([SAMPLE_ZONE]);
    // Untouched fields are preserved.
    expect(updated.elements).toEqual([]);
    expect(updated.lastEditedById).toBe('user-2');
  });

  it('replaces a JSONB collection wholesale rather than merging', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);
    const created = await service.create(
      'org-1',
      'user-1',
      makeCreateDto({ zones: [SAMPLE_ZONE] }),
    );

    const updated = await service.update('org-1', 'user-1', created.id, {
      zones: [],
    });

    expect(updated.zones).toEqual([]);
  });

  it('throws NotFound when updating a layout owned by another org', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);
    const created = await service.create('org-1', 'user-1', makeCreateDto());

    await expect(
      service.update('org-2', 'user-9', created.id, { name: 'Hijacked' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('VideoWallsService.remove', () => {
  it('deletes a layout in the caller org', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);
    const created = await service.create('org-1', 'user-1', makeCreateDto());

    await service.remove('org-1', created.id);

    expect(store.rows).toHaveLength(0);
    await expect(service.findOne('org-1', created.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws NotFound and leaves the row intact for another org', async () => {
    const store: Store = { rows: [] };
    const service = makeService(store);
    const created = await service.create('org-1', 'user-1', makeCreateDto());

    await expect(service.remove('org-2', created.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(store.rows).toHaveLength(1);
  });
});

describe('VideoWallsService wall-room fan-out (P7 cutover: tiles, not screens)', () => {
  it('update emits exactly ONE wall-room config push', async () => {
    const store: Store = { rows: [] };
    const gateway = makeGateway();
    const service = makeService(store, gateway);
    const layout = await service.create('org-1', 'user-1', makeCreateDto());

    await service.update('org-1', 'user-2', layout.id, { name: 'Edited' });

    expect(gateway.wallEmits).toEqual([layout.id]);
  });

  it('create does NOT push — there is no wall room to notify yet', async () => {
    const store: Store = { rows: [] };
    const gateway = makeGateway();
    const service = makeService(store, gateway);

    await service.create('org-1', 'user-1', makeCreateDto());

    expect(gateway.wallEmits).toHaveLength(0);
  });

  it('delete ALSO emits the wall-room config push (before the row is gone)', async () => {
    const store: Store = { rows: [] };
    const gateway = makeGateway();
    const service = makeService(store, gateway);
    const layout = await service.create('org-1', 'user-1', makeCreateDto());

    await service.remove('org-1', layout.id);

    expect(gateway.wallEmits).toEqual([layout.id]);
    expect(store.rows).toHaveLength(0);
  });

  it('a wall-room emit throw does not fail the update', async () => {
    const store: Store = { rows: [] };
    const gateway = makeGateway(true);
    const service = makeService(store, gateway);
    const layout = await service.create('org-1', 'user-1', makeCreateDto());

    const updated = await service.update('org-1', 'user-1', layout.id, {
      name: 'Edited despite wall emit failure',
    });

    expect(updated.name).toBe('Edited despite wall emit failure');
    expect(gateway.wallEmits).toHaveLength(0);
  });

  it('a wall-room emit throw does not fail the delete', async () => {
    const store: Store = { rows: [] };
    const gateway = makeGateway(true);
    const service = makeService(store, gateway);
    const layout = await service.create('org-1', 'user-1', makeCreateDto());

    await expect(service.remove('org-1', layout.id)).resolves.toBeUndefined();
    expect(store.rows).toHaveLength(0);
  });

  it('a cross-org update attempt never reaches the wall room', async () => {
    const store: Store = { rows: [] };
    const gateway = makeGateway();
    const service = makeService(store, gateway);
    const layout = await service.create('org-1', 'user-1', makeCreateDto());

    await expect(
      service.update('org-2', 'user-9', layout.id, { name: 'Hijacked' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(gateway.wallEmits).toHaveLength(0);
  });
});

describe('VideoWallsService.countTilesByWall', () => {
  it('returns a grouped per-wall count from ONE query (never N+1)', async () => {
    const store: Store = { rows: [] };
    const tileRepo = makeTileRepo([
      { wallId: 'wall-a', orgId: 'org-1' },
      { wallId: 'wall-a', orgId: 'org-1' },
      { wallId: 'wall-b', orgId: 'org-1' },
    ]);
    const service = makeService(store, makeGateway(), makeQueue(), tileRepo);

    const counts = await service.countTilesByWall('org-1', [
      'wall-a',
      'wall-b',
      'wall-empty',
    ]);

    expect(counts.get('wall-a')).toBe(2);
    expect(counts.get('wall-b')).toBe(1);
    // Zero-tile walls are simply absent — callers default to 0.
    expect(counts.has('wall-empty')).toBe(false);
    // ONE grouped query for the whole page.
    expect(tileRepo.builders).toBe(1);
  });

  it('is tenant-scoped — tiles of another org never count', async () => {
    const store: Store = { rows: [] };
    const tileRepo = makeTileRepo([
      { wallId: 'wall-a', orgId: 'org-2' },
      { wallId: 'wall-a', orgId: 'org-1' },
    ]);
    const service = makeService(store, makeGateway(), makeQueue(), tileRepo);

    const counts = await service.countTilesByWall('org-1', ['wall-a']);

    expect(counts.get('wall-a')).toBe(1);
  });

  it('short-circuits an empty id list without touching the repository', async () => {
    const store: Store = { rows: [] };
    const tileRepo = makeTileRepo([{ wallId: 'wall-a', orgId: 'org-1' }]);
    const service = makeService(store, makeGateway(), makeQueue(), tileRepo);

    const counts = await service.countTilesByWall('org-1', []);

    expect(counts.size).toBe(0);
    expect(tileRepo.builders).toBe(0);
  });

  it('wraps a query failure into a 500 (list pages must not half-render)', async () => {
    const store: Store = { rows: [] };
    const tileRepo = makeTileRepo([], true);
    const service = makeService(store, makeGateway(), makeQueue(), tileRepo);

    await expect(
      service.countTilesByWall('org-1', ['wall-a']),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});

describe('VideoWallsService.enqueueThumbnail (Feature 7)', () => {
  it('enqueues a videowall thumbnail job after the tenant gate', async () => {
    const store: Store = { rows: [] };
    const queue = makeQueue();
    const service = makeService(store, makeGateway(), queue);
    const wall = await service.create('org-1', 'user-1', makeCreateDto());

    await service.enqueueThumbnail('org-1', wall.id, 'cG5n');

    expect(queue.jobs).toHaveLength(1);
    expect(queue.jobs[0]?.name).toBe('generate');
    expect(queue.jobs[0]?.data).toMatchObject({
      entityKind: 'videowall',
      entityId: wall.id,
      organizationId: 'org-1',
      pngBytesBase64: 'cG5n',
    });
  });

  it('404s (and enqueues nothing) for a wall owned by another org', async () => {
    const store: Store = { rows: [] };
    const queue = makeQueue();
    const service = makeService(store, makeGateway(), queue);
    const wall = await service.create('org-1', 'user-1', makeCreateDto());

    await expect(
      service.enqueueThumbnail('org-2', wall.id, 'cG5n'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(queue.jobs).toHaveLength(0);
  });

  it('swallows a queue failure (save already succeeded)', async () => {
    const store: Store = { rows: [] };
    const queue = makeQueue(true);
    const service = makeService(store, makeGateway(), queue);
    const wall = await service.create('org-1', 'user-1', makeCreateDto());

    await expect(
      service.enqueueThumbnail('org-1', wall.id, 'cG5n'),
    ).resolves.toBeUndefined();
  });
});
