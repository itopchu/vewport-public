import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import type { ClearSamplesResult } from '@vewport/shared-types';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { Composition } from '../../compositions/entities/composition.entity';
import type { Playlist } from '../../playlists/entities/playlist.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { VideoWall } from '../../video-walls/entities/video-wall.entity';
import type { Schedule } from '../../schedules/entities/schedule.entity';
import type { ScreenGroup } from '../../screen-groups/entities/screen-group.entity';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { ScreensGateway } from '../../screens/gateways/screens.gateway';
import { OnboardingService } from '../onboarding.service';

/** No-op screens gateway — clearSamples never kicks player sockets. */
const noopGateway = {
  kickPlayerSocket: (): boolean => true,
} as unknown as ScreensGateway;

/**
 * Unit tests for {@link OnboardingService.clearSamples} — the ADOPT-ON-REFERENCE
 * behaviour that replaced the blind "delete everything `isSample`" pass which
 * 500'd on the `playlist_items.composition_id` RESTRICT FK.
 *
 * No live Postgres: an in-memory {@link FakeDb} models the five entity tables
 * plus the `composition_design_refs` index, and a hand-rolled
 * {@link EntityManager} dispatches the repository operations + the three raw
 * `manager.query(...)` lookups the service issues. The fake honours the same
 * tenant scoping (`organization_id`) the real SQL does so the isolation test is
 * meaningful. Repositories are keyed by the entity *name* (the production code
 * calls `manager.getRepository(Design)` etc. with the entity class — we map by
 * class reference identity via the imported constructors used as keys).
 */

// ───────────────────────────────────────────────────────────────────
// In-memory database
// ───────────────────────────────────────────────────────────────────

interface DesignRow {
  id: string;
  organizationId: string;
  isSample: boolean;
}
interface CompositionRow {
  id: string;
  organizationId: string;
  isSample: boolean;
  /** Only populated on the REAL compositions a media-adoption test references. */
  placements?: Array<{ content: Record<string, unknown> }>;
  audioTrack?: { mediaAssetId?: string } | null;
}
interface PlaylistRow {
  id: string;
  organizationId: string;
  isSample: boolean;
}
interface PlaylistItemRow {
  id: string;
  playlistId: string;
  compositionId: string | null;
}
interface ScreenRow {
  id: string;
  organizationId: string;
  isSample: boolean;
}
interface MediaRow {
  id: string;
  organizationId: string;
  isSample: boolean;
  storageKey: string | null;
}
interface VideoWallRow {
  id: string;
  organizationId: string;
  isSample: boolean;
}
interface DesignRefRow {
  compositionId: string;
  designId: string;
}

interface FakeDb {
  designs: DesignRow[];
  compositions: CompositionRow[];
  playlists: PlaylistRow[];
  items: PlaylistItemRow[];
  screens: ScreenRow[];
  media: MediaRow[];
  videoWalls: VideoWallRow[];
  designRefs: DesignRefRow[];
}

type SampleRow = {
  id: string;
  organizationId: string;
  isSample: boolean;
};

/** Does an in-memory row satisfy a TypeORM `where`/`update` criteria object? */
function matches(
  row: Record<string, unknown>,
  criteria: Record<string, unknown>,
): boolean {
  return Object.entries(criteria).every(([key, expected]) => {
    const actual = row[key];
    // `In([...])` is modelled as { _type: 'in', _value: [...] }-ish below; we
    // instead pass a plain { __in: string[] } marker (see `inOf`).
    if (
      expected !== null &&
      typeof expected === 'object' &&
      '__in' in (expected as Record<string, unknown>)
    ) {
      const values = (expected as { __in: string[] }).__in;
      return values.includes(actual as string);
    }
    return actual === expected;
  });
}

/**
 * Test stand-in for TypeORM's `In(...)`. The production service imports the real
 * `In`; here we intercept it by structural shape. We re-create a compatible
 * marker the fake repos understand. The fake `getRepository(...).delete/update`
 * receive criteria where an `In` value is the real TypeORM FindOperator — we
 * detect it by `_type === 'in'` and read `_value`.
 */
function normalizeCriteria(
  criteria: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(criteria)) {
    if (v !== null && typeof v === 'object') {
      // The real TypeORM `In(...)` is a FindOperator. Its operator type is
      // exposed via the public `type` getter and the underlying `_type` field;
      // its array via `value` / `_value`. Read whichever is present so the
      // fake doesn't depend on TypeORM's private-field layout.
      const op = v as {
        type?: string;
        _type?: string;
        value?: unknown;
        _value?: unknown;
      };
      const opType = op.type ?? op._type;
      if (opType === 'in') {
        out[k] = { __in: (op.value ?? op._value) as string[] };
        continue;
      }
    }
    out[k] = v;
  }
  return out;
}

// ───────────────────────────────────────────────────────────────────
// Fake repositories + EntityManager
// ───────────────────────────────────────────────────────────────────

interface FakeRepo<T extends SampleRow> {
  find(args: {
    where: Record<string, unknown>;
    select?: Record<string, boolean>;
  }): Promise<T[]>;
  delete(criteria: Record<string, unknown>): Promise<{ affected: number }>;
  update(
    criteria: Record<string, unknown>,
    patch: Partial<T>,
  ): Promise<{ affected: number }>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  createQueryBuilder(): unknown;
}

function makeSampleRepo<T extends SampleRow>(rows: T[]): FakeRepo<T> {
  return {
    async find(args): Promise<T[]> {
      const crit = normalizeCriteria(args.where);
      // Return the matching rows whole — the service reads only the fields it
      // selected (`id`, plus `storageKey` on media and `placements`/`audioTrack`
      // on compositions), all of which are present on the in-memory rows.
      return rows.filter((r) => matches(r, crit));
    },
    async delete(criteria): Promise<{ affected: number }> {
      const crit = normalizeCriteria(criteria);
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(rows[i], crit)) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    },
    async update(criteria, patch): Promise<{ affected: number }> {
      const crit = normalizeCriteria(criteria);
      let affected = 0;
      for (const r of rows) {
        if (matches(r, crit)) {
          Object.assign(r, patch);
          affected += 1;
        }
      }
      return { affected };
    },
    async count(args): Promise<number> {
      const crit = normalizeCriteria(args.where);
      return rows.filter((r) => matches(r, crit)).length;
    },
    createQueryBuilder(): unknown {
      throw new Error('createQueryBuilder not supported on this repo fake');
    },
  };
}

/** playlist_items repo: supports delete-by-criteria AND the QB OR-delete. */
function makeItemRepo(db: FakeDb): {
  delete(criteria: Record<string, unknown>): Promise<{ affected: number }>;
  createQueryBuilder(): {
    delete(): {
      where(
        sql: string,
        params: Record<string, unknown>,
      ): {
        orWhere(
          sql: string,
          params: Record<string, unknown>,
        ): { execute(): Promise<{ affected: number }> };
      };
    };
  };
} {
  return {
    async delete(criteria): Promise<{ affected: number }> {
      const crit = normalizeCriteria(criteria);
      let affected = 0;
      for (let i = db.items.length - 1; i >= 0; i -= 1) {
        if (matches(db.items[i] as unknown as Record<string, unknown>, crit)) {
          db.items.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    },
    createQueryBuilder() {
      // Model the exact `.delete().where('playlist_id IN (:...playlistIds)')
      // .orWhere('composition_id IN (:...compIds)').execute()` chain the
      // service builds: delete an item if it is in a sample playlist OR points
      // at a deletable composition.
      let playlistIds: string[] = [];
      let compIds: string[] = [];
      const exec = async (): Promise<{ affected: number }> => {
        let affected = 0;
        for (let i = db.items.length - 1; i >= 0; i -= 1) {
          const it = db.items[i];
          const inSamplePlaylist = playlistIds.includes(it.playlistId);
          const inDeletableComp =
            it.compositionId !== null && compIds.includes(it.compositionId);
          if (inSamplePlaylist || inDeletableComp) {
            db.items.splice(i, 1);
            affected += 1;
          }
        }
        return { affected };
      };
      return {
        delete() {
          return {
            where(_sql: string, params: Record<string, unknown>) {
              playlistIds = (params.playlistIds as string[]) ?? [];
              return {
                orWhere(__sql: string, p: Record<string, unknown>) {
                  compIds = (p.compIds as string[]) ?? [];
                  return { execute: exec };
                },
              };
            },
          };
        },
      };
    },
  };
}

/**
 * Build the EntityManager the service receives inside `dataSource.transaction`.
 * `getRepository(entity)` returns the matching in-memory repo keyed on the
 * entity's class name; `query(sql, params)` resolves the three raw lookups the
 * service issues, matching on a discriminating SQL substring.
 */
function makeManager(db: FakeDb): EntityManager {
  const designRepo = makeSampleRepo(db.designs);
  const compRepo = makeSampleRepo(db.compositions);
  const playlistRepo = makeSampleRepo(db.playlists);
  const screenRepo = makeSampleRepo(db.screens);
  const mediaRepo = makeSampleRepo(db.media);
  const videoWallRepo = makeSampleRepo(db.videoWalls);
  const itemRepo = makeItemRepo(db);

  const byName: Record<string, unknown> = {
    Design: designRepo,
    Composition: compRepo,
    Playlist: playlistRepo,
    Screen: screenRepo,
    MediaAsset: mediaRepo,
    VideoWall: videoWallRepo,
    PlaylistItem: itemRepo,
    Organization: makeSampleRepo<SampleRow>([]),
  };

  const query = async (
    sql: string,
    params: unknown[],
  ): Promise<Array<Record<string, string>>> => {
    // (b) compositions referenced by a REAL playlist
    if (sql.includes('FROM "playlist_items" pi') && sql.includes('"is_sample" = false')) {
      const orgId = params[0] as string;
      const compIds = params.slice(1) as string[];
      const realPlaylistIds = new Set(
        db.playlists
          .filter((p) => p.organizationId === orgId && !p.isSample)
          .map((p) => p.id),
      );
      const hits = new Set<string>();
      for (const it of db.items) {
        if (
          it.compositionId !== null &&
          compIds.includes(it.compositionId) &&
          realPlaylistIds.has(it.playlistId)
        ) {
          hits.add(it.compositionId);
        }
      }
      return [...hits].map((compositionId) => ({ compositionId }));
    }
    // (b.i) design ids referenced by the adopted compositions
    if (
      sql.includes('FROM "composition_design_refs"') &&
      !sql.includes('JOIN "designs"')
    ) {
      const compIds = params as string[];
      const hits = new Set<string>();
      for (const ref of db.designRefs) {
        if (compIds.includes(ref.compositionId)) hits.add(ref.designId);
      }
      return [...hits].map((designId) => ({ designId }));
    }
    // (c) sample designs referenced by a NON-sample composition
    if (
      sql.includes('FROM "composition_design_refs" cdr') &&
      sql.includes('JOIN "designs"')
    ) {
      const orgId = params[0] as string;
      const sampleDesignIds = new Set(
        db.designs
          .filter((d) => d.organizationId === orgId && d.isSample)
          .map((d) => d.id),
      );
      const realCompIds = new Set(
        db.compositions
          .filter((c) => c.organizationId === orgId && !c.isSample)
          .map((c) => c.id),
      );
      const hits = new Set<string>();
      for (const ref of db.designRefs) {
        if (sampleDesignIds.has(ref.designId) && realCompIds.has(ref.compositionId)) {
          hits.add(ref.designId);
        }
      }
      return [...hits].map((designId) => ({ designId }));
    }
    throw new Error('Unexpected raw query in test: ' + sql);
  };

  return {
    getRepository: (entity: { name: string }): unknown => {
      const repo = byName[entity.name];
      if (!repo) {
        throw new Error('No fake repo for entity ' + entity.name);
      }
      return repo;
    },
    query,
  } as unknown as EntityManager;
}

// ───────────────────────────────────────────────────────────────────
// Service harness
// ───────────────────────────────────────────────────────────────────

interface Harness {
  service: OnboardingService;
  db: FakeDb;
  /** Storage keys clearSamples asked the bucket to delete (best-effort). */
  deletedKeys: string[];
}

function makeHarness(db: FakeDb, orgId: string): Harness {
  const manager = makeManager(db);

  const dataSource = {
    transaction: jest.fn(
      async <R>(cb: (em: EntityManager) => Promise<R>): Promise<R> =>
        cb(manager),
    ),
  } as unknown as DataSource;

  // The top-level orgRepo: `findOne` returns a minimal org so the post-tx
  // `buildState` can run; its `.manager` exposes `getRepository(...).count`
  // through the same in-memory db so `countSamples` reflects post-clear state.
  const orgRepo = {
    findOne: jest.fn(
      async (args: { where: { id: string } }): Promise<Organization | null> =>
        args.where.id === orgId
          ? ({
              id: orgId,
              onboardingCompletedAt: new Date('2026-06-01T00:00:00.000Z'),
              onboardingProfile: null,
              sampleContentSeededAt: new Date('2026-06-01T00:00:00.000Z'),
            } as unknown as Organization)
          : null,
    ),
    manager,
  } as unknown as Repository<Organization>;

  const noopRepo = {} as unknown as Repository<Design>;

  // Object storage: clearSamples only ever calls `deleteObject` (fire-and-forget
  // best-effort cleanup of a deleted sample image's bucket object). Record the
  // keys it was asked to remove so the media test can assert on them.
  const deletedKeys: string[] = [];
  const storage = {
    // Push synchronously (then return a resolved promise) so the assertion is
    // deterministic — the service fires `deleteObject(...)` fire-and-forget and
    // does not await it, so deferring the record into the async body would race.
    deleteObject: jest.fn((key: string): Promise<void> => {
      deletedKeys.push(key);
      return Promise.resolve();
    }),
  } as unknown as MediaStorage;

  const service = new OnboardingService(
    orgRepo,
    noopRepo as unknown as Repository<Design>,
    noopRepo as unknown as Repository<Composition>,
    noopRepo as unknown as Repository<Playlist>,
    noopRepo as unknown as Repository<Screen>,
    noopRepo as unknown as Repository<MediaAsset>,
    noopRepo as unknown as Repository<VideoWall>,
    // Feature-usage probes only — never touched by these paths.
    noopRepo as unknown as Repository<Schedule>,
    noopRepo as unknown as Repository<ScreenGroup>,
    storage,
    noopGateway,
    dataSource,
    // Media queue — never touched by the clear-samples paths.
    { add: jest.fn(async () => undefined) } as never,
  );

  return { service, db, deletedKeys };
}

function emptyDb(): FakeDb {
  return {
    designs: [],
    compositions: [],
    playlists: [],
    items: [],
    screens: [],
    media: [],
    videoWalls: [],
    designRefs: [],
  };
}

const ORG = '11111111-1111-1111-1111-111111111111';
const OTHER_ORG = '22222222-2222-2222-2222-222222222222';

/** A pristine seed: 2 sample designs → 2 sample comps → 1 sample playlist (2 items) → 1 sample screen. */
function seedPristine(db: FakeDb, orgId: string): void {
  db.designs.push(
    { id: 'd1', organizationId: orgId, isSample: true },
    { id: 'd2', organizationId: orgId, isSample: true },
  );
  db.compositions.push(
    { id: 'c1', organizationId: orgId, isSample: true },
    { id: 'c2', organizationId: orgId, isSample: true },
  );
  db.designRefs.push(
    { compositionId: 'c1', designId: 'd1' },
    { compositionId: 'c2', designId: 'd2' },
  );
  db.playlists.push({ id: 'p1', organizationId: orgId, isSample: true });
  db.items.push(
    { id: 'i1', playlistId: 'p1', compositionId: 'c1' },
    { id: 'i2', playlistId: 'p1', compositionId: 'c2' },
  );
  db.screens.push({ id: 's1', organizationId: orgId, isSample: true });
  // One uploaded sample image (storageKey present) + one embed (null key), and a
  // 2×1 sample video wall — mirroring the Vewport showcase seed shape.
  db.media.push(
    { id: 'm1', organizationId: orgId, isSample: true, storageKey: 'org/x/m1.webp' },
    { id: 'm2', organizationId: orgId, isSample: true, storageKey: null },
  );
  db.videoWalls.push({ id: 'vw1', organizationId: orgId, isSample: true });
}

// ───────────────────────────────────────────────────────────────────
// Tests
// ───────────────────────────────────────────────────────────────────

describe('OnboardingService.clearSamples — adopt-on-reference', () => {
  it('(a) clears a pristine seed cleanly with nothing adopted', async () => {
    const db = emptyDb();
    seedPristine(db, ORG);
    const { service, deletedKeys } = makeHarness(db, ORG);

    const result: ClearSamplesResult = await service.clearSamples(ORG);

    expect(result.removed).toEqual({
      media: 2,
      designs: 2,
      compositions: 2,
      playlists: 1,
      screens: 1,
      videoWalls: 1,
    });
    expect(result.adopted).toEqual({ media: 0, designs: 0, compositions: 0 });
    // Everything sample is gone.
    expect(db.designs).toHaveLength(0);
    expect(db.compositions).toHaveLength(0);
    expect(db.playlists).toHaveLength(0);
    expect(db.items).toHaveLength(0);
    expect(db.screens).toHaveLength(0);
    expect(db.media).toHaveLength(0);
    expect(db.videoWalls).toHaveLength(0);
    // The uploaded image's bucket object was scheduled for deletion; the embed
    // (null storageKey) was not.
    expect(deletedKeys).toEqual(['org/x/m1.webp']);
    expect(result.state.sampleContentCount).toBe(0);
  });

  it('(a.ii) ADR 172 adopt-on-pair: a screen promoted to real at pair time (isSample=false) SURVIVES Clear samples', async () => {
    const db = emptyDb();
    seedPristine(db, ORG);
    // A former sample screen a device paired to — the mint flipped isSample to
    // false in the same save (adopt-on-pair), so Clear samples must never
    // delete it out from under the live device. The screen delete predicate is
    // { organizationId, isSample: true } only.
    db.screens.push({ id: 'adoptedS', organizationId: ORG, isSample: false });
    const { service } = makeHarness(db, ORG);

    const result: ClearSamplesResult = await service.clearSamples(ORG);

    // Only the still-sample placeholder was removed.
    expect(result.removed.screens).toBe(1);
    expect(db.screens.map((s) => s.id)).toEqual(['adoptedS']);
  });

  it('(b) adopts a sample composition (and its design) referenced by a REAL playlist instead of deleting — no throw, item intact', async () => {
    const db = emptyDb();
    seedPristine(db, ORG);
    // The owner wove sample composition c1 into a REAL playlist via a real item.
    db.playlists.push({ id: 'realP', organizationId: ORG, isSample: false });
    db.items.push({ id: 'realI', playlistId: 'realP', compositionId: 'c1' });

    const { service } = makeHarness(db, ORG);

    const result = await service.clearSamples(ORG);

    // c1 adopted (kept, promoted), c2 deleted.
    expect(result.adopted!.compositions).toBe(1);
    expect(result.adopted!.designs).toBe(1); // d1 (c1's design) adopted too
    expect(result.removed.compositions).toBe(1); // only c2

    const c1 = db.compositions.find((c) => c.id === 'c1');
    expect(c1).toBeDefined();
    expect(c1?.isSample).toBe(false);
    expect(db.compositions.find((c) => c.id === 'c2')).toBeUndefined();

    // d1 adopted (CASCADE protection), d2 deleted.
    const d1 = db.designs.find((d) => d.id === 'd1');
    expect(d1?.isSample).toBe(false);
    expect(db.designs.find((d) => d.id === 'd2')).toBeUndefined();

    // The REAL playlist item that references c1 is untouched.
    const realItem = db.items.find((i) => i.id === 'realI');
    expect(realItem).toBeDefined();
    expect(realItem?.compositionId).toBe('c1');

    // The sample playlist + its items + the sample screen are gone.
    expect(db.playlists.find((p) => p.id === 'p1')).toBeUndefined();
    expect(db.playlists.find((p) => p.id === 'realP')).toBeDefined();
    expect(db.items.find((i) => i.id === 'i1')).toBeUndefined();
    expect(db.items.find((i) => i.id === 'i2')).toBeUndefined();
    expect(db.screens).toHaveLength(0);
  });

  it('(c) adopts a sample DESIGN referenced by a NON-sample composition', async () => {
    const db = emptyDb();
    seedPristine(db, ORG);
    // A REAL composition that places sample design d2.
    db.compositions.push({ id: 'realC', organizationId: ORG, isSample: false });
    db.designRefs.push({ compositionId: 'realC', designId: 'd2' });

    const { service } = makeHarness(db, ORG);

    const result = await service.clearSamples(ORG);

    // d2 adopted (kept, promoted); d1 deleted.
    expect(result.adopted!.designs).toBe(1);
    const d2 = db.designs.find((d) => d.id === 'd2');
    expect(d2?.isSample).toBe(false);
    expect(db.designs.find((d) => d.id === 'd1')).toBeUndefined();

    // The real composition survives and its ref row still resolves to d2.
    expect(db.compositions.find((c) => c.id === 'realC')).toBeDefined();
  });

  it('(c.media) adopts a sample MEDIA asset referenced by a NON-sample composition instead of deleting', async () => {
    const db = emptyDb();
    seedPristine(db, ORG);
    // A REAL composition that places sample media m1 (and a stream ref to m2),
    // so both must be ADOPTED rather than deleted.
    db.compositions.push({
      id: 'realC',
      organizationId: ORG,
      isSample: false,
      placements: [
        { content: { kind: 'media', mediaAssetId: 'm1' } },
        { content: { kind: 'stream', mediaAssetId: 'm2' } },
      ],
      audioTrack: null,
    });

    const { service, deletedKeys } = makeHarness(db, ORG);

    const result = await service.clearSamples(ORG);

    // Both sample media adopted (kept, promoted); nothing media deleted.
    expect(result.adopted!.media).toBe(2);
    expect(result.removed.media).toBe(0);
    expect(db.media.find((m) => m.id === 'm1')?.isSample).toBe(false);
    expect(db.media.find((m) => m.id === 'm2')?.isSample).toBe(false);
    // No bucket object was deleted, since the only uploaded asset was adopted.
    expect(deletedKeys).toEqual([]);
  });

  it('(c) tenant isolation — another org\'s sample rows are untouched', async () => {
    const db = emptyDb();
    seedPristine(db, ORG);
    // OTHER_ORG has its own pristine sample seed.
    db.designs.push({ id: 'od1', organizationId: OTHER_ORG, isSample: true });
    db.compositions.push({ id: 'oc1', organizationId: OTHER_ORG, isSample: true });
    db.playlists.push({ id: 'op1', organizationId: OTHER_ORG, isSample: true });
    db.items.push({ id: 'oi1', playlistId: 'op1', compositionId: 'oc1' });
    db.screens.push({ id: 'os1', organizationId: OTHER_ORG, isSample: true });
    db.media.push({
      id: 'om1',
      organizationId: OTHER_ORG,
      isSample: true,
      storageKey: 'org/other/om1.webp',
    });
    db.videoWalls.push({ id: 'ovw1', organizationId: OTHER_ORG, isSample: true });
    db.designRefs.push({ compositionId: 'oc1', designId: 'od1' });

    const { service, deletedKeys } = makeHarness(db, ORG);

    await service.clearSamples(ORG);

    // ORG cleared, OTHER_ORG fully intact.
    expect(db.designs.map((d) => d.id)).toEqual(['od1']);
    expect(db.compositions.map((c) => c.id)).toEqual(['oc1']);
    expect(db.playlists.map((p) => p.id)).toEqual(['op1']);
    expect(db.items.map((i) => i.id)).toEqual(['oi1']);
    expect(db.screens.map((s) => s.id)).toEqual(['os1']);
    expect(db.media.map((m) => m.id)).toEqual(['om1']);
    expect(db.videoWalls.map((v) => v.id)).toEqual(['ovw1']);
    // Only ORG's image key was deleted; OTHER_ORG's bucket object was never
    // touched.
    expect(deletedKeys).toEqual(['org/x/m1.webp']);
  });

  it('(d) is idempotent — a re-call after a clean clear removes nothing', async () => {
    const db = emptyDb();
    seedPristine(db, ORG);
    const { service } = makeHarness(db, ORG);

    await service.clearSamples(ORG);
    const second = await service.clearSamples(ORG);

    expect(second.removed).toEqual({
      media: 0,
      designs: 0,
      compositions: 0,
      playlists: 0,
      screens: 0,
      videoWalls: 0,
    });
    expect(second.adopted).toEqual({ media: 0, designs: 0, compositions: 0 });
    expect(second.state.sampleContentCount).toBe(0);
  });

  it('throws NotFoundException when the org no longer exists', async () => {
    const db = emptyDb();
    const { service } = makeHarness(db, ORG);

    await expect(service.clearSamples(OTHER_ORG)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
