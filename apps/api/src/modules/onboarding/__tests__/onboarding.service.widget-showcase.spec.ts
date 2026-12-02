import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import { WIDGET_KINDS } from '@vewport/shared-types';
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
import {
  WIDGET_SHOWCASE_PLAYLIST_NAME,
  WIDGET_SHOWCASE_TAG,
} from '../sample-content.catalog';

/**
 * Unit tests for {@link OnboardingService.seedWidgetShowcase} — the on-demand,
 * IDEMPOTENT all-widgets sample showcase. No live Postgres: a small in-memory
 * db backs generic create/save/find/findOne/count/delete repos plus the one raw
 * `composition_design_refs` lookup the idempotent-remove issues. The fake honours
 * tenant scoping (`organizationId`) and `In(...)` criteria so the assertions are
 * meaningful.
 */

// ───────────────────────────────────────────────────────────────────
// In-memory db + generic repo
// ───────────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;

interface Db {
  organizations: Row[];
  designs: Row[];
  compositions: Row[];
  playlists: Row[];
  items: Row[];
  media: Row[];
  screens: Row[];
  videoWalls: Row[];
}

/** Detect and unwrap a TypeORM `In(...)` FindOperator by its public/underscore shape. */
function normalizeCriteria(criteria: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(criteria)) {
    if (v !== null && typeof v === 'object') {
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

function matches(row: Row, criteria: Row): boolean {
  return Object.entries(criteria).every(([key, expected]) => {
    const actual = row[key];
    if (
      expected !== null &&
      typeof expected === 'object' &&
      '__in' in (expected as Row)
    ) {
      return (expected as { __in: string[] }).__in.includes(actual as string);
    }
    return actual === expected;
  });
}

interface FakeRepo {
  create(obj: Row): Row;
  save(obj: Row): Promise<Row>;
  find(args: { where: Row; select?: Row }): Promise<Row[]>;
  findOne(args: { where: Row }): Promise<Row | null>;
  count(args: { where: Row }): Promise<number>;
  delete(criteria: Row): Promise<{ affected: number }>;
  manager: EntityManager;
}

function makeRepo(rows: Row[]): FakeRepo {
  const repo: FakeRepo = {
    create: (obj) => ({ ...obj }),
    save: async (obj) => {
      const row: Row = { ...obj };
      if (typeof row.id !== 'string') row.id = randomUUID();
      const idx = rows.findIndex((r) => r.id === row.id);
      if (idx >= 0) rows[idx] = row;
      else rows.push(row);
      return row;
    },
    find: async ({ where }) => {
      const crit = normalizeCriteria(where);
      return rows.filter((r) => matches(r, crit));
    },
    findOne: async ({ where }) => {
      const crit = normalizeCriteria(where);
      return rows.find((r) => matches(r, crit)) ?? null;
    },
    count: async ({ where }) => {
      const crit = normalizeCriteria(where);
      return rows.filter((r) => matches(r, crit)).length;
    },
    delete: async (criteria) => {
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
    // Set after the manager exists.
    manager: undefined as unknown as EntityManager,
  };
  return repo;
}

function makeManager(db: Db): EntityManager {
  const byName: Record<string, FakeRepo> = {
    Organization: makeRepo(db.organizations),
    Design: makeRepo(db.designs),
    Composition: makeRepo(db.compositions),
    Playlist: makeRepo(db.playlists),
    PlaylistItem: makeRepo(db.items),
    MediaAsset: makeRepo(db.media),
    Screen: makeRepo(db.screens),
    VideoWall: makeRepo(db.videoWalls),
  };

  const query = async (sql: string): Promise<Array<Record<string, string>>> => {
    // Per-org advisory lock that serializes concurrent seeds — a no-op against
    // the in-memory fake DB (a real Postgres would hold it for the txn).
    if (sql.includes('pg_advisory_xact_lock')) {
      return [];
    }
    // The only other raw query the showcase path issues: design ids still
    // referenced by ANY composition. The seed path never populates
    // composition_design_refs (mirrors the vertical seed), so no prior showcase
    // design is referenced.
    if (sql.includes('FROM "composition_design_refs"')) {
      return [];
    }
    throw new Error('Unexpected raw query in test: ' + sql);
  };

  const manager = {
    getRepository: (entity: { name: string }): unknown => {
      const repo = byName[entity.name];
      if (!repo) throw new Error('No fake repo for entity ' + entity.name);
      return repo;
    },
    query,
  } as unknown as EntityManager;

  for (const repo of Object.values(byName)) repo.manager = manager;

  // Model the FK CASCADE that real Postgres enforces: deleting a playlist also
  // removes its playlist_items (playlist_items.playlist_id ON DELETE CASCADE).
  // Without this the idempotent-remove would see orphaned items and wrongly
  // spare the prior compositions as "still referenced".
  const playlistRepo = byName.Playlist;
  const origPlaylistDelete = playlistRepo.delete.bind(playlistRepo);
  playlistRepo.delete = async (criteria: Row): Promise<{ affected: number }> => {
    const crit = normalizeCriteria(criteria);
    const deletedIds = db.playlists
      .filter((p) => matches(p, crit))
      .map((p) => p.id as string);
    const res = await origPlaylistDelete(criteria);
    for (let i = db.items.length - 1; i >= 0; i -= 1) {
      if (deletedIds.includes(db.items[i].playlistId as string)) {
        db.items.splice(i, 1);
      }
    }
    return res;
  };

  return manager;
}

// ───────────────────────────────────────────────────────────────────
// Service harness
// ───────────────────────────────────────────────────────────────────

const ORG = '11111111-1111-1111-1111-111111111111';
const USER = '22222222-2222-2222-2222-222222222222';

function emptyDb(): Db {
  return {
    organizations: [
      {
        id: ORG,
        onboardingCompletedAt: new Date('2026-06-01T00:00:00.000Z'),
        onboardingProfile: null,
        sampleContentSeededAt: new Date('2026-06-01T00:00:00.000Z'),
      },
    ],
    designs: [],
    compositions: [],
    playlists: [],
    items: [],
    media: [],
    screens: [],
    videoWalls: [],
  };
}

function makeService(db: Db): OnboardingService {
  const manager = makeManager(db);
  const dataSource = {
    transaction: jest.fn(
      async <R>(cb: (em: EntityManager) => Promise<R>): Promise<R> =>
        cb(manager),
    ),
  } as unknown as DataSource;

  const orgRepo = manager.getRepository({
    name: 'Organization',
  } as never) as unknown as Repository<Organization>;
  const noop = {} as unknown as Repository<Design>;

  return new OnboardingService(
    orgRepo,
    noop as unknown as Repository<Design>,
    noop as unknown as Repository<Composition>,
    noop as unknown as Repository<Playlist>,
    noop as unknown as Repository<Screen>,
    noop as unknown as Repository<MediaAsset>,
    noop as unknown as Repository<VideoWall>,
    // Feature-usage probes only — never touched by these paths.
    noop as unknown as Repository<Schedule>,
    noop as unknown as Repository<ScreenGroup>,
    {} as unknown as MediaStorage,
    {} as unknown as ScreensGateway,
    dataSource,
    // Media queue — never touched by the widget-showcase paths (no media rows
    // are seeded here).
    { add: jest.fn(async () => undefined) } as never,
  );
}

describe('OnboardingService.seedWidgetShowcase', () => {
  it('seeds one design + auto-composition per widget kind on one unbound playlist', async () => {
    const db = emptyDb();
    const service = makeService(db);

    const result = await service.seedWidgetShowcase(ORG, USER);

    // One design + one composition per widget kind.
    expect(db.designs).toHaveLength(WIDGET_KINDS.length);
    expect(db.compositions).toHaveLength(WIDGET_KINDS.length);
    // Exactly one playlist, named + sample, with one item per kind.
    expect(db.playlists).toHaveLength(1);
    expect(db.items).toHaveLength(WIDGET_KINDS.length);

    const playlist = db.playlists[0];
    expect(playlist.name).toBe(WIDGET_SHOWCASE_PLAYLIST_NAME);
    expect(playlist.isSample).toBe(true);
    expect(playlist.itemCount).toBe(WIDGET_KINDS.length);

    // Every seeded design is sample + carries the showcase tag.
    for (const d of db.designs) {
      expect(d.isSample).toBe(true);
      expect(d.tags).toEqual(['sample', WIDGET_SHOWCASE_TAG]);
      expect(d.width).toBe(1920);
      expect(d.height).toBe(1080);
    }
    // Every composition is an isAuto sample wrapper.
    for (const c of db.compositions) {
      expect(c.isSample).toBe(true);
      expect(c.isAuto).toBe(true);
    }

    // UNBOUND: no screen was created or bound to the playlist.
    expect(db.screens).toHaveLength(0);

    // Result shape.
    expect(result.playlistId).toBe(playlist.id);
    expect(result.seeded).toEqual({
      media: 0,
      designs: WIDGET_KINDS.length,
      compositions: WIDGET_KINDS.length,
      playlists: 1,
      screens: 0,
      videoWalls: 0,
    });
    // State count = designs + compositions + playlist.
    expect(result.state.sampleContentCount).toBe(WIDGET_KINDS.length * 2 + 1);
  });

  it('is idempotent — a second call replaces (never duplicates) the showcase', async () => {
    const db = emptyDb();
    const service = makeService(db);

    await service.seedWidgetShowcase(ORG, USER);
    const firstPlaylistId = db.playlists[0].id;

    await service.seedWidgetShowcase(ORG, USER);

    // Still exactly one showcase set — not doubled.
    expect(db.designs).toHaveLength(WIDGET_KINDS.length);
    expect(db.compositions).toHaveLength(WIDGET_KINDS.length);
    expect(db.playlists).toHaveLength(1);
    expect(db.items).toHaveLength(WIDGET_KINDS.length);
    // The prior playlist was removed and a fresh one created.
    expect(db.playlists[0].id).not.toBe(firstPlaylistId);
  });

  it('preserves an ADOPTED (isSample=false) design across a re-seed', async () => {
    const db = emptyDb();
    const service = makeService(db);

    await service.seedWidgetShowcase(ORG, USER);
    // Simulate the owner adopting one showcase design into real content.
    const adopted = db.designs[0];
    adopted.isSample = false;
    const adoptedId = adopted.id;

    await service.seedWidgetShowcase(ORG, USER);

    // The adopted design survives; a fresh full showcase is seeded alongside it.
    expect(db.designs.some((d) => d.id === adoptedId)).toBe(true);
    expect(db.designs).toHaveLength(WIDGET_KINDS.length + 1);
    // The freshly seeded showcase designs are all still sample.
    const sampleDesigns = db.designs.filter((d) => d.isSample === true);
    expect(sampleDesigns).toHaveLength(WIDGET_KINDS.length);
  });
});
