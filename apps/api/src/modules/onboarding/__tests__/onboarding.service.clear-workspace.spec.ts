import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import { MediaAssetStatus, type ClearWorkspaceResult } from '@vewport/shared-types';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { Composition } from '../../compositions/entities/composition.entity';
import type { Playlist } from '../../playlists/entities/playlist.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import { MediaCleanupJob } from '../../media/entities/media-cleanup-job.entity';
import type { VideoWall } from '../../video-walls/entities/video-wall.entity';
import type { Schedule } from '../../schedules/entities/schedule.entity';
import type { ScreenGroup } from '../../screen-groups/entities/screen-group.entity';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { ScreensGateway } from '../../screens/gateways/screens.gateway';
import { OnboardingService } from '../onboarding.service';

/**
 * Unit tests for {@link OnboardingService.clearWorkspace} — the OWNER-only
 * content reset that deletes EVERY content record (real + sample alike) and
 * re-arms onboarding, while keeping the org/account/integrations.
 *
 * No live Postgres: an in-memory {@link FakeDb} models the six entity tables
 * the method deletes through repositories AND the six "raw" tables it deletes
 * via the table-name `createQueryBuilder().delete().from(table)` chain. The fake
 * honours the same tenant scoping (`organizationId` / `organization_id = :orgId`)
 * the real code does so the isolation test is meaningful.
 */

interface Row {
  id: string;
  organizationId: string | null;
}
interface MediaRowT extends Row {
  storageKey: string | null;
  status?: MediaAssetStatus;
  contentId?: string | null;
  fileSize?: number;
  isSample?: boolean;
}
interface ScreenRowT extends Row {
  /** Paired screens (non-null hash) are the ones a live device may hold. */
  tokenHash: string | null;
}

interface FakeDb {
  // Deleted through injected-entity repositories (manager.getRepository).
  designs: Row[];
  compositions: Row[];
  playlists: Row[];
  screens: ScreenRowT[];
  media: MediaRowT[];
  cleanupJobs: MediaCleanupJob[];
  videoWalls: Row[];
  // Deleted via the table-name query builder (raw tables).
  play_events: Row[];
  live_preview_recordings: Row[];
  schedules: Row[];
  screen_groups: Row[];
  stream_connections: Row[];
  design_templates: Row[];
}

function emptyDb(): FakeDb {
  return {
    designs: [],
    compositions: [],
    playlists: [],
    screens: [],
    media: [],
    cleanupJobs: [],
    videoWalls: [],
    play_events: [],
    live_preview_recordings: [],
    schedules: [],
    screen_groups: [],
    stream_connections: [],
    design_templates: [],
  };
}

/** Repo over an in-memory row array: find/delete/count by `organizationId`. */
function makeRepo<T extends Row>(rows: T[]): {
  find(args: { where: Record<string, unknown> }): Promise<T[]>;
  delete(criteria: Record<string, unknown>): Promise<{ affected: number }>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
} {
  const match = (r: T, crit: Record<string, unknown>): boolean =>
    Object.entries(crit).every(([k, v]) => (r as Record<string, unknown>)[k] === v);
  return {
    async find(args): Promise<T[]> {
      return rows.filter((r) => match(r, args.where));
    },
    async delete(criteria): Promise<{ affected: number }> {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (match(rows[i], criteria)) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    },
    async count(args): Promise<number> {
      return rows.filter((r) => match(r, args.where)).length;
    },
  };
}

function makeManager(db: FakeDb, org: Organization, failJournal: boolean): EntityManager {
  const repos: Record<string, ReturnType<typeof makeRepo>> = {
    Design: makeRepo(db.designs),
    Composition: makeRepo(db.compositions),
    Playlist: makeRepo(db.playlists),
    Screen: makeRepo(db.screens),
    MediaAsset: makeRepo(db.media),
    VideoWall: makeRepo(db.videoWalls),
  };

  // The Organization repo: findOne returns the shared mutable org; save no-ops
  // (the service mutates the object in place, which buildState then reads).
  const orgRepo = {
    findOne: async (args: { where: { id: string } }): Promise<Organization | null> =>
      args.where.id === org.id ? org : null,
    save: async (o: Organization): Promise<Organization> => o,
    // count() drives countSamples over the registered entities.
    count: async (): Promise<number> => 0,
  };

  const manager = {
    getRepository: (entity: { name: string }): unknown => {
      if (entity.name === 'Organization') return orgRepo;
      if (entity.name === 'MediaCleanupJob') return {
        create: (row: Partial<MediaCleanupJob>) => Object.assign(new MediaCleanupJob(), row),
        save: async (row: MediaCleanupJob) => {
          if (failJournal) throw new Error('Fixture failed journal');
          db.cleanupJobs.push(row);
          return row;
        },
      };
      if (entity.name === 'MediaAsset') {
        const params: Record<string, unknown> = {};
        const qb = {
          select: () => qb, orderBy: () => qb, setLock: () => qb,
          where: (_sql: string, values?: Record<string, unknown>) => { Object.assign(params, values); return qb; },
          andWhere: (_sql: string, values?: Record<string, unknown>) => { Object.assign(params, values); return qb; },
          getMany: async () => db.media.filter(row => row.organizationId === params.orgId && row.status === params.pendingStatus && row.contentId === null),
        };
        return { ...repos.MediaAsset, createQueryBuilder: () => qb };
      }
      const r = repos[entity.name];
      if (!r) throw new Error('No fake repo for ' + entity.name);
      return r;
    },
    createQueryBuilder: () => {
      let table = '';
      let orgId = '';
      return {
        delete() {
          return {
            from(t: string) {
              table = t;
              return {
                where(_sql: string, params: { orgId: string }) {
                  orgId = params.orgId;
                  return {
                    execute: async (): Promise<{ affected: number }> => {
                      const rows = (db as unknown as Record<string, Row[]>)[table];
                      if (!rows) throw new Error('Unknown raw table: ' + table);
                      let affected = 0;
                      for (let i = rows.length - 1; i >= 0; i -= 1) {
                        if (rows[i].organizationId === orgId) {
                          rows.splice(i, 1);
                          affected += 1;
                        }
                      }
                      return { affected };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as EntityManager;

  return manager;
}

interface Harness {
  service: OnboardingService;
  db: FakeDb;
  org: Organization;
  deletedKeys: string[];
  kickSpy: jest.Mock;
}

function makeHarness(db: FakeDb, org: Organization, failJournal = false): Harness {
  const manager = makeManager(db, org, failJournal);
  const dataSource = {
    transaction: jest.fn(
      async <R>(cb: (em: EntityManager) => Promise<R>): Promise<R> => cb(manager),
    ),
  } as unknown as DataSource;

  // Top-level orgRepo: findOne returns the shared org (post-tx, re-armed);
  // `.manager` exposes the same fake so buildState's countSamples runs.
  const orgRepo = {
    findOne: async (args: { where: { id: string } }): Promise<Organization | null> =>
      args.where.id === org.id ? org : null,
    manager,
  } as unknown as Repository<Organization>;

  const deletedKeys: string[] = [];
  const storage = {
    deleteObject: jest.fn((key: string): Promise<void> => {
      deletedKeys.push(key);
      return Promise.resolve();
    }),
  } as unknown as MediaStorage;

  // Screens gateway: record every kickPlayerSocket call so we can assert that
  // a cleared paired screen's live device is told to unpair.
  const kickSpy = jest.fn((): boolean => true);
  const screensGateway = {
    kickPlayerSocket: kickSpy,
  } as unknown as ScreensGateway;

  const noop = {} as unknown as Repository<Design>;
  const service = new OnboardingService(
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
    storage,
    screensGateway,
    dataSource,
    // Media queue — never touched by the clear-workspace paths.
    { add: jest.fn(async () => undefined) } as never,
  );
  return { service, db, org, deletedKeys, kickSpy };
}

const ORG = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

function makeOrg(id: string): Organization {
  return {
    id,
    name: 'Acme',
    onboardingCompletedAt: new Date('2026-06-01T00:00:00.000Z'),
    onboardingProfile: { useCase: 'retail', goal: 'promotions', screenScale: 'one' },
    sampleContentSeededAt: new Date('2026-06-01T00:00:00.000Z'),
  } as unknown as Organization;
}

/** Seed a populated workspace (real + a couple sample rows) for `orgId`. */
function seed(db: FakeDb, orgId: string): void {
  db.designs.push({ id: 'd1', organizationId: orgId }, { id: 'd2', organizationId: orgId });
  db.compositions.push({ id: 'c1', organizationId: orgId });
  db.playlists.push({ id: 'p1', organizationId: orgId });
  // A PAIRED screen (has a token) — clearWorkspace must kick its live device.
  db.screens.push({ id: 's1', organizationId: orgId, tokenHash: 'tok-s1' });
  db.media.push(
    { id: 'm1', organizationId: orgId, storageKey: 'org/x/m1.webp' },
    { id: 'm2', organizationId: orgId, storageKey: null },
  );
  db.videoWalls.push({ id: 'vw1', organizationId: orgId });
  db.play_events.push({ id: 'pe1', organizationId: orgId });
  db.live_preview_recordings.push({ id: 'rec1', organizationId: orgId });
  db.schedules.push({ id: 'sch1', organizationId: orgId });
  db.screen_groups.push({ id: 'g1', organizationId: orgId });
  db.stream_connections.push({ id: 'st1', organizationId: orgId });
  db.design_templates.push({ id: 't1', organizationId: orgId });
}

describe('OnboardingService.clearWorkspace — full content reset', () => {
  it('retains pending ownership and excludes its raw key from immediate bucket cleanup', async () => {
    const db = emptyDb(); seed(db, ORG);
    db.media.push({ id: 'pending', organizationId: ORG, status: MediaAssetStatus.PENDING_UPLOAD, contentId: null, storageKey: 'private/raw', fileSize: 31612, isSample: false });
    db.media.push({ id: 'foreign-pending', organizationId: OTHER, status: MediaAssetStatus.PENDING_UPLOAD, contentId: null, storageKey: 'foreign/raw', fileSize: 120, isSample: false });
    const { service, deletedKeys } = makeHarness(db, makeOrg(ORG));
    await service.clearWorkspace(ORG);
    expect(deletedKeys).toEqual(['org/x/m1.webp']);
    expect(db.cleanupJobs).toEqual([expect.objectContaining({ organizationId: ORG, sourceKind: 'pending-upload', sourceId: 'pending', objectKeys: ['private/raw'], chargedBytes: 31612 })]);
    expect(db.media.map(row => row.id)).toEqual(['foreign-pending']);
    await service.clearWorkspace(ORG);
    expect(db.cleanupJobs).toHaveLength(1);
  });

  it('refuses invalid pending ownership before removing content or kicking players', async () => {
    const db = emptyDb(); seed(db, ORG);
    db.media.push({ id: 'pending', organizationId: ORG, status: MediaAssetStatus.PENDING_UPLOAD, contentId: null, storageKey: 'private/raw', fileSize: 0, isSample: false });
    const { service, deletedKeys, kickSpy } = makeHarness(db, makeOrg(ORG));
    await expect(service.clearWorkspace(ORG)).rejects.toMatchObject({ status: 503 });
    expect(db.media).toHaveLength(3);
    expect(db.designs).toHaveLength(2);
    expect(db.cleanupJobs).toHaveLength(0);
    expect(deletedKeys).toHaveLength(0);
    expect(kickSpy).not.toHaveBeenCalled();
  });

  it('fails before the bulk removal when pending journal persistence fails', async () => {
    const db = emptyDb(); seed(db, ORG);
    db.media.push({ id: 'pending', organizationId: ORG, status: MediaAssetStatus.PENDING_UPLOAD, contentId: null, storageKey: 'private/raw', fileSize: 31612, isSample: false });
    const { service, deletedKeys, kickSpy } = makeHarness(db, makeOrg(ORG), true);
    await expect(service.clearWorkspace(ORG)).rejects.toMatchObject({ status: 500 });
    expect(db.media).toHaveLength(3);
    expect(db.designs).toHaveLength(2);
    expect(deletedKeys).toHaveLength(0);
    expect(kickSpy).not.toHaveBeenCalled();
  });

  it('deletes all content, re-arms onboarding, and sweeps media bucket objects', async () => {
    const db = emptyDb();
    seed(db, ORG);
    // A SYSTEM template (organizationId null) must survive — it is the shared
    // catalog, not org content.
    db.design_templates.push({ id: 'sys', organizationId: null });
    const org = makeOrg(ORG);
    const { service, deletedKeys, kickSpy } = makeHarness(db, org);

    const result: ClearWorkspaceResult = await service.clearWorkspace(ORG);

    // The paired screen's live device is kicked so it unpairs instead of
    // 401-looping on a token whose screen no longer exists.
    expect(kickSpy).toHaveBeenCalledTimes(1);
    expect(kickSpy).toHaveBeenCalledWith('s1', 'pairing_revoked');

    expect(result.removed).toEqual({
      media: 2,
      designs: 2,
      compositions: 1,
      playlists: 1,
      screens: 1,
      videoWalls: 1,
      schedules: 1,
      screenGroups: 1,
      templates: 1,
      recordings: 1,
    });

    // Every org content table is empty…
    expect(db.designs).toHaveLength(0);
    expect(db.compositions).toHaveLength(0);
    expect(db.playlists).toHaveLength(0);
    expect(db.screens).toHaveLength(0);
    expect(db.media).toHaveLength(0);
    expect(db.videoWalls).toHaveLength(0);
    expect(db.play_events).toHaveLength(0);
    expect(db.live_preview_recordings).toHaveLength(0);
    expect(db.schedules).toHaveLength(0);
    expect(db.screen_groups).toHaveLength(0);
    expect(db.stream_connections).toHaveLength(0);
    // …except the system template, which is untouched.
    expect(db.design_templates.map((t) => t.id)).toEqual(['sys']);

    // Only the media asset with a real storageKey was swept (the null-key embed
    // had nothing to delete).
    expect(deletedKeys).toEqual(['org/x/m1.webp']);

    // Onboarding is re-armed: fresh-newcomer state.
    expect(org.onboardingCompletedAt).toBeNull();
    expect(org.onboardingProfile).toBeNull();
    expect(org.sampleContentSeededAt).toBeNull();
    expect(result.state.completed).toBe(false);
    expect(result.state.sampleContentCount).toBe(0);
  });

  it('is tenant-isolated — another org\'s content is untouched', async () => {
    const db = emptyDb();
    seed(db, ORG);
    seed(db, OTHER);
    const org = makeOrg(ORG);
    const { service } = makeHarness(db, org);

    await service.clearWorkspace(ORG);

    // OTHER keeps exactly its seeded rows across every table.
    expect(db.designs.map((d) => d.organizationId)).toEqual([OTHER, OTHER]);
    expect(db.compositions.map((c) => c.organizationId)).toEqual([OTHER]);
    expect(db.playlists.map((p) => p.organizationId)).toEqual([OTHER]);
    expect(db.screens.map((s) => s.organizationId)).toEqual([OTHER]);
    expect(db.media.map((m) => m.organizationId)).toEqual([OTHER, OTHER]);
    expect(db.videoWalls.map((v) => v.organizationId)).toEqual([OTHER]);
    expect(db.play_events.map((r) => r.organizationId)).toEqual([OTHER]);
    expect(db.live_preview_recordings.map((r) => r.organizationId)).toEqual([OTHER]);
    expect(db.schedules.map((r) => r.organizationId)).toEqual([OTHER]);
    expect(db.screen_groups.map((r) => r.organizationId)).toEqual([OTHER]);
    expect(db.stream_connections.map((r) => r.organizationId)).toEqual([OTHER]);
    expect(db.design_templates.map((r) => r.organizationId)).toEqual([OTHER]);
  });

  it('is idempotent — a second call removes nothing', async () => {
    const db = emptyDb();
    seed(db, ORG);
    const org = makeOrg(ORG);
    const { service } = makeHarness(db, org);

    await service.clearWorkspace(ORG);
    const second = await service.clearWorkspace(ORG);

    expect(second.removed).toEqual({
      media: 0,
      designs: 0,
      compositions: 0,
      playlists: 0,
      screens: 0,
      videoWalls: 0,
      schedules: 0,
      screenGroups: 0,
      templates: 0,
      recordings: 0,
    });
  });

  it('throws NotFoundException when the org does not exist', async () => {
    const db = emptyDb();
    const org = makeOrg(ORG);
    const { service } = makeHarness(db, org);

    await expect(service.clearWorkspace(OTHER)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
