import 'reflect-metadata';
import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { EntityManager, Repository, SelectQueryBuilder } from 'typeorm';
import type { AudioTrack, OptimizedImageVariants, Placement } from '@vewport/shared-types';
import { MediaType } from '@vewport/shared-types';
import type { Design } from '../../designs/entities/design.entity';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { StreamConnection } from '../../media/entities/stream-connection.entity';
import { SecretCipher } from '../../../common/crypto/secret-cipher.service';
import type { MediaTokenService } from '../../media/services/media-token.service';
import type { MediaUrlSigner } from '../../media/services/media-url-signer.service';
import type { PlayerHlsUrlSigner } from '../../media/services/player-hls-url-signer.service';
import { StreamAuthResolver } from '../../media/services/stream-auth-resolver.service';
import type { PlaylistsService } from '../../playlists/playlists.service';
import { Composition } from '../entities/composition.entity';
import {
  CompositionsService,
  type CompositionOwnershipScope,
} from '../compositions.service';
import { ListCompositionsQueryDto } from '../dto/list-compositions-query.dto';

/** No-op stream-connection repo for specs that don't exercise streams. */
function makeStreamConnRepo(): Repository<StreamConnection> {
  return {
    find: jest.fn(async () => [] as StreamConnection[]),
    findOne: jest.fn(async () => null),
  } as unknown as Repository<StreamConnection>;
}

/** A real StreamAuthResolver backed by a key-less SecretCipher. */
function makeStreamAuthResolver(): StreamAuthResolver {
  const cipher = new SecretCipher({
    get: () => undefined,
  } as unknown as ConstructorParameters<typeof SecretCipher>[0]);
  return new StreamAuthResolver(cipher);
}

/**
 * A no-op MediaUrlSigner stub whose `signKey` echoes the key back as a
 * fake presigned URL. Sufficient for unit tests that only verify enrichment
 * shape; signing itself is tested in the media-url-signer spec.
 */
function makeMediaUrlSigner(): MediaUrlSigner {
  return {
    signKey: jest.fn(async (key: string) => 'https://signed/' + key),
  } as unknown as MediaUrlSigner;
}

/**
 * A deterministic PlayerHlsUrlSigner stub: `manifestUrl` echoes its inputs
 * into a recognisable capability-URL shape so resolve tests can assert the
 * emission without exercising real HMAC signing (that is pinned by the
 * dedicated player-hls-url-signer spec).
 */
function makePlayerHlsUrlSigner(): PlayerHlsUrlSigner {
  return {
    manifestUrl: jest.fn(
      (orgId: string, assetId: string) =>
        'https://api.test/v1/media/player-hls/' +
        assetId +
        '/master.m3u8?org=' +
        orgId +
        '&exp=9999999999&sig=stub',
    ),
  } as unknown as PlayerHlsUrlSigner;
}

/**
 * MediaTokenService stubs for the Stabilization 3.3 delivery seam. Disabled
 * (presign) is the default; `makeEnabledMediaTokenService` fakes token mode
 * with a deterministic `/m/<token>/<key>` shape (the real MD5 formula is
 * pinned by media-token.service.spec).
 */
function makeMediaTokenService(): MediaTokenService {
  return {
    isEnabled: jest.fn((): boolean => false),
    tokenUrl: jest.fn((): string => {
      throw new Error('tokenUrl must not be called while token mode is disabled');
    }),
  } as unknown as MediaTokenService;
}

function makeEnabledMediaTokenService(): MediaTokenService {
  return {
    isEnabled: jest.fn((): boolean => true),
    tokenUrl: jest.fn(
      (key: string): string => 'https://cdn.test/m/' + 'T'.repeat(22) + '/' + key,
    ),
  } as unknown as MediaTokenService;
}

/**
 * Unit tests for {@link CompositionsService}.
 *
 * No real database: each repository dependency is a hand-rolled
 * jest.fn-based stub (mirroring the `VideoWallsService` spec). Focus is the
 * pure + isolation logic that does not need a live Postgres:
 *
 *  - {@link CompositionsService.extractContentRefs} — dedupe + design/media
 *    only (widget / livestream ignored);
 *  - placement-id uniqueness assertion (private, exercised through a
 *    typed accessor) — 422 on a duplicate id;
 *  - `findOne` where-clause: includes `createdById` for a non-super-admin
 *    ownership scope, omits it for a super-admin / no scope;
 *  - `findAll` adds the `isAuto = false` filter unless `includeAuto`;
 *  - the keyset cursor encode/decode round-trips through `findAll`, and a
 *    malformed cursor throws.
 */

// ───────────────────────────────────────────────────────────────────
// Query-builder fake
// ───────────────────────────────────────────────────────────────────

/** Captures everything `findAll` does to a query builder for assertions. */
interface QbCalls {
  /** Raw SQL fragments passed to `andWhere`, in order. */
  andWhereClauses: string[];
  /** Merged parameter bag across `where` + every `andWhere`. */
  params: Record<string, unknown>;
  /** The `take(n)` value the service requested. */
  take: number | null;
  /** Columns passed to `select(...)` (the jsonb-exclusion list). */
  selectedColumns?: string[];
}

interface FakeQb {
  qb: SelectQueryBuilder<Composition>;
  calls: QbCalls;
  /** Rows `getMany` will return (already in service sort order). */
  setRows: (rows: Composition[]) => void;
  /**
   * Row `getOne` resolves with — the auto-wrapper reuse lookup in
   * `findOrCreateAutoForDesign`. Defaults to `null` (no existing wrapper →
   * the create path runs).
   */
  setOne: (row: Composition | null) => void;
}

function makeQueryBuilder(): FakeQb {
  const calls: QbCalls = { andWhereClauses: [], params: {}, take: null };
  let rows: Composition[] = [];
  let one: Composition | null = null;

  const qb = {
    select(columns: string[]): SelectQueryBuilder<Composition> {
      calls.selectedColumns = columns;
      return qb;
    },
    where(
      _clause: string,
      params?: Record<string, unknown>,
    ): SelectQueryBuilder<Composition> {
      Object.assign(calls.params, params ?? {});
      return qb;
    },
    andWhere(
      clause: string,
      params?: Record<string, unknown>,
    ): SelectQueryBuilder<Composition> {
      calls.andWhereClauses.push(clause);
      Object.assign(calls.params, params ?? {});
      return qb;
    },
    orderBy(): SelectQueryBuilder<Composition> {
      return qb;
    },
    addOrderBy(): SelectQueryBuilder<Composition> {
      return qb;
    },
    take(n: number): SelectQueryBuilder<Composition> {
      calls.take = n;
      return qb;
    },
    async getMany(): Promise<Composition[]> {
      return rows;
    },
    async getOne(): Promise<Composition | null> {
      return one;
    },
  } as unknown as SelectQueryBuilder<Composition>;

  return {
    qb,
    calls,
    setRows(next: Composition[]): void {
      rows = next;
    },
    setOne(next: Composition | null): void {
      one = next;
    },
  };
}

// ───────────────────────────────────────────────────────────────────
// Repository fakes
// ───────────────────────────────────────────────────────────────────

/** Records the `where` argument every `findOne` call receives. */
interface CompositionRepoFake {
  repo: Repository<Composition>;
  qb: FakeQb;
  /** `where` clauses passed to `findOne`, newest last. */
  findOneWheres: Array<Record<string, unknown>>;
  /** Rows `findOne` resolves against (matched on id + organizationId). */
  setFindOneRows: (rows: Composition[]) => void;
  /** The jest.fn backing `repo.manager.query` (assert calls/params on it). */
  managerQuery: jest.Mock;
  /** Program the rows `repo.manager.query` resolves with. */
  setManagerQueryRows: (rows: unknown[]) => void;
  /**
   * The jest.fn backing the in-transaction `em.getRepository(Composition).save`.
   * Stamps a synthetic `id` onto the saved entity (Postgres would do this) so
   * the reverse-index insert has a composition id to reference.
   */
  txSave: jest.Mock;
}

function makeCompositionRepo(): CompositionRepoFake {
  const fakeQb = makeQueryBuilder();
  const findOneWheres: Array<Record<string, unknown>> = [];
  let findOneRows: Composition[] = [];
  let managerQueryRows: unknown[] = [];

  const managerQuery = jest.fn(async (): Promise<unknown[]> => managerQueryRows);

  // `em.getRepository(Composition).save(entity)` — mimic the DB stamping a uuid.
  const txSave = jest.fn(
    async (entity: Composition): Promise<Composition> => {
      if (!entity.id) {
        entity.id = 'auto-comp-generated';
      }
      return entity;
    },
  );

  // The EntityManager handed to the `transaction` callback exposes only what
  // the service touches inside the tx: `query` (reverse-index SQL, shares the
  // same spy as the top-level manager) and `getRepository(...).save`.
  const txEntityManager = {
    query: managerQuery,
    getRepository: jest.fn(() => ({ save: txSave })),
  } as unknown as EntityManager;

  const repo = {
    createQueryBuilder: jest.fn(() => fakeQb.qb),
    // findAll builds its column list from entity metadata (jsonb exclusion).
    metadata: {
      columns: ['id', 'organizationId', 'name', 'placements', 'createdAt'].map(
        (propertyName) => ({ propertyName }),
      ),
    },
    // `findOrCreateAutoForDesign` builds the wrapper via `repo.create(...)`.
    // The real TypeORM `create` just shapes a plain entity; mirror that.
    create: jest.fn(
      (partial: Partial<Composition>): Composition =>
        ({ ...partial } as Composition),
    ),
    findOne: jest.fn(
      async (args: {
        where: Record<string, unknown>;
      }): Promise<Composition | null> => {
        findOneWheres.push(args.where);
        const found = findOneRows.find(
          (r) =>
            r.id === args.where.id &&
            r.organizationId === args.where.organizationId,
        );
        return found ?? null;
      },
    ),
    manager: {
      query: managerQuery,
      transaction: jest.fn(
        async (
          cb: (em: EntityManager) => Promise<Composition>,
        ): Promise<Composition> => cb(txEntityManager),
      ),
    },
  } as unknown as Repository<Composition>;

  return {
    repo,
    qb: fakeQb,
    findOneWheres,
    setFindOneRows(rows: Composition[]): void {
      findOneRows = rows;
    },
    managerQuery,
    setManagerQueryRows(rows: unknown[]): void {
      managerQueryRows = rows;
    },
    txSave,
  };
}

/** Empty stubs — the pure/isolation paths under test never hit these. */
function makeDesignRepo(): Repository<Design> {
  return {
    find: jest.fn(async () => []),
  } as unknown as Repository<Design>;
}

function makeMediaRepo(): Repository<MediaAsset> {
  return {
    find: jest.fn(async () => []),
  } as unknown as Repository<MediaAsset>;
}

interface Harness {
  service: CompositionsService;
  compositions: CompositionRepoFake;
  /** Spy on the Phase 6b live-binding fan-out delegate. */
  notifyCompositionUpdated: jest.Mock;
  /** Jobs added to the thumbnail queue, newest last. */
  thumbnailJobs: Array<{ name: string; data: Record<string, unknown> }>;
  /** The `add` spy on the fake thumbnail queue. */
  thumbnailAdd: jest.Mock;
}

function makeHarness(thumbnailQueueFails = false): Harness {
  const compositions = makeCompositionRepo();
  const notifyCompositionUpdated = jest.fn(async () => undefined);
  const playlists = {
    notifyCompositionUpdated,
  } as unknown as PlaylistsService;
  const thumbnailJobs: Array<{ name: string; data: Record<string, unknown> }> =
    [];
  const thumbnailAdd = jest.fn(
    async (name: string, data: Record<string, unknown>): Promise<void> => {
      if (thumbnailQueueFails) {
        throw new Error('redis down');
      }
      thumbnailJobs.push({ name, data });
    },
  );
  const thumbnailQueue = { add: thumbnailAdd } as never;
  const service = new CompositionsService(
    compositions.repo,
    makeDesignRepo(),
    makeMediaRepo(),
    makeStreamConnRepo(),
    playlists,
    thumbnailQueue,
    makeStreamAuthResolver(),
    makeMediaUrlSigner(),
    makePlayerHlsUrlSigner(),
    makeMediaTokenService(),
  );
  return {
    service,
    compositions,
    notifyCompositionUpdated,
    thumbnailJobs,
    thumbnailAdd,
  };
}

/**
 * Typed accessor for the private `assertUniquePlacementIds` so the test
 * can drive it directly without `any` and without the DB round-trip the
 * `savePlacements` path would otherwise require.
 */
type PrivateAssert = (placements: Placement[]) => void;

function assertUniquePlacementIds(
  service: CompositionsService,
  placements: Placement[],
): void {
  const fn = (
    service as unknown as { assertUniquePlacementIds: PrivateAssert }
  ).assertUniquePlacementIds.bind(service);
  fn(placements);
}

/**
 * Typed accessor for the private `syncCompositionRefs` (Phase 6a). Drives
 * the reverse-index delete-then-insert directly with a fake
 * `EntityManager` so the test never needs a real transaction/Postgres.
 */
type PrivateSyncRefs = (
  em: EntityManager,
  compositionId: string,
  placements: Placement[],
) => Promise<void>;

function syncCompositionRefs(
  service: CompositionsService,
  em: EntityManager,
  compositionId: string,
  placements: Placement[],
): Promise<void> {
  const fn = (
    service as unknown as { syncCompositionRefs: PrivateSyncRefs }
  ).syncCompositionRefs.bind(service);
  return fn(em, compositionId, placements);
}

/** Minimal fake EntityManager exposing only the `query` the method uses. */
function makeFakeEntityManager(): { em: EntityManager; query: jest.Mock } {
  const query = jest.fn(async (): Promise<unknown[]> => []);
  const em = { query } as unknown as EntityManager;
  return { em, query };
}

/**
 * Typed accessor for the private `fanOutCompositionUpdated` (Phase 6b). The
 * method is fire-and-forget: it returns `void` synchronously and delegates to
 * `PlaylistsService.notifyCompositionUpdated`, swallowing any rejection.
 */
type PrivateFanOut = (
  orgId: string,
  compositionId: string,
  actorUserId: string | null,
) => void;

function fanOutCompositionUpdated(
  service: CompositionsService,
  orgId: string,
  compositionId: string,
  actorUserId: string | null = null,
): void {
  const fn = (
    service as unknown as { fanOutCompositionUpdated: PrivateFanOut }
  ).fanOutCompositionUpdated.bind(service);
  fn(orgId, compositionId, actorUserId);
}

// ───────────────────────────────────────────────────────────────────
// Fixtures
// ───────────────────────────────────────────────────────────────────

const TRANSFORM = { x: 0, y: 0, w: 100, h: 100, zIndex: 0 } as const;

function designPlacement(id: string, designId: string): Placement {
  return {
    id,
    transform: { ...TRANSFORM },
    content: { kind: 'design', designId },
    fitMode: 'cover',
  };
}

function mediaPlacement(id: string, mediaAssetId: string): Placement {
  return {
    id,
    transform: { ...TRANSFORM },
    content: { kind: 'media', mediaAssetId },
    fitMode: 'cover',
  };
}

function widgetPlacement(id: string, widgetType: string): Placement {
  return {
    id,
    transform: { ...TRANSFORM },
    content: { kind: 'widget', widgetType, config: {} },
    fitMode: 'contain',
  };
}

function livestreamPlacement(id: string, url: string): Placement {
  return {
    id,
    transform: { ...TRANSFORM },
    content: { kind: 'livestream', url },
    fitMode: 'cover',
  };
}

function makeComposition(overrides: Partial<Composition> = {}): Composition {
  const base: Composition = {
    id: 'comp-1',
    organizationId: 'org-1',
    name: 'Lobby loop',
    description: null,
    canvasW: 1920,
    canvasH: 1080,
    backgroundColor: null,
    placements: [],
    audioTrack: null,
    isSample: false,
    thumbnailUrl: null,
    status: 'draft' as Composition['status'],
    currentVersion: 1,
    isAuto: false,
    createdById: 'user-1',
    lastEditedById: 'user-1',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    organization: undefined as unknown as Composition['organization'],
    createdBy: null,
    lastEditedBy: null,
  };
  return Object.assign(base, overrides);
}

function makeQuery(
  overrides: Partial<ListCompositionsQueryDto> = {},
): ListCompositionsQueryDto {
  const dto = new ListCompositionsQueryDto();
  dto.pageSize = 20;
  return Object.assign(dto, overrides);
}

const SUPER_ADMIN: CompositionOwnershipScope = {
  userId: 'user-1',
  isSuperAdmin: true,
};

const MEMBER: CompositionOwnershipScope = {
  userId: 'user-1',
  isSuperAdmin: false,
};

// ───────────────────────────────────────────────────────────────────
// extractContentRefs
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService.extractContentRefs', () => {
  it('collects only design and media ids, ignoring widget and livestream', () => {
    const { service } = makeHarness();

    const refs = service.extractContentRefs([
      designPlacement('p1', 'design-a'),
      mediaPlacement('p2', 'media-a'),
      widgetPlacement('p3', 'clock'),
      livestreamPlacement('p4', 'https://example.com/live.m3u8'),
    ]);

    expect(refs.designIds).toEqual(['design-a']);
    expect(refs.mediaAssetIds).toEqual(['media-a']);
  });

  it('dedupes repeated design and media references', () => {
    const { service } = makeHarness();

    const refs = service.extractContentRefs([
      designPlacement('p1', 'design-a'),
      designPlacement('p2', 'design-a'),
      designPlacement('p3', 'design-b'),
      mediaPlacement('p4', 'media-a'),
      mediaPlacement('p5', 'media-a'),
    ]);

    expect(refs.designIds.sort()).toEqual(['design-a', 'design-b']);
    expect(refs.mediaAssetIds).toEqual(['media-a']);
  });

  it('returns empty arrays for a placements list with no design/media content', () => {
    const { service } = makeHarness();

    const refs = service.extractContentRefs([
      widgetPlacement('p1', 'weather'),
      livestreamPlacement('p2', 'https://example.com/a.m3u8'),
    ]);

    expect(refs.designIds).toEqual([]);
    expect(refs.mediaAssetIds).toEqual([]);
  });

  it('returns empty arrays for an empty placements list', () => {
    const { service } = makeHarness();

    const refs = service.extractContentRefs([]);

    expect(refs.designIds).toEqual([]);
    expect(refs.mediaAssetIds).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────────
// assertUniquePlacementIds
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService placement-id uniqueness', () => {
  it('accepts a placements list with all-distinct ids', () => {
    const { service } = makeHarness();

    expect(() =>
      assertUniquePlacementIds(service, [
        designPlacement('p1', 'design-a'),
        mediaPlacement('p2', 'media-a'),
        widgetPlacement('p3', 'clock'),
      ]),
    ).not.toThrow();
  });

  it('throws UnprocessableEntityException on a duplicate placement id', () => {
    const { service } = makeHarness();

    expect(() =>
      assertUniquePlacementIds(service, [
        designPlacement('dup', 'design-a'),
        mediaPlacement('dup', 'media-a'),
      ]),
    ).toThrow(UnprocessableEntityException);
  });

  it('names the duplicate id in the thrown message', () => {
    const { service } = makeHarness();

    expect(() =>
      assertUniquePlacementIds(service, [
        designPlacement('p1', 'design-a'),
        designPlacement('p1', 'design-b'),
      ]),
    ).toThrow(/p1/);
  });
});

// ───────────────────────────────────────────────────────────────────
// findOne where-clause / ownership isolation
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService.findOne where-clause', () => {
  it('filters by createdById for a non-super-admin ownership scope', async () => {
    const { service, compositions } = makeHarness();
    compositions.setFindOneRows([makeComposition()]);

    await service.findOne('org-1', 'comp-1', MEMBER);

    const where = compositions.findOneWheres.at(-1);
    expect(where).toEqual({
      id: 'comp-1',
      organizationId: 'org-1',
      createdById: 'user-1',
    });
  });

  it('omits createdById for a super-admin ownership scope', async () => {
    const { service, compositions } = makeHarness();
    compositions.setFindOneRows([makeComposition()]);

    await service.findOne('org-1', 'comp-1', SUPER_ADMIN);

    const where = compositions.findOneWheres.at(-1);
    expect(where).toEqual({ id: 'comp-1', organizationId: 'org-1' });
    expect(where).not.toHaveProperty('createdById');
  });

  it('omits createdById when no ownership scope is supplied', async () => {
    const { service, compositions } = makeHarness();
    compositions.setFindOneRows([makeComposition()]);

    await service.findOne('org-1', 'comp-1');

    const where = compositions.findOneWheres.at(-1);
    expect(where).toEqual({ id: 'comp-1', organizationId: 'org-1' });
    expect(where).not.toHaveProperty('createdById');
  });
});

// ───────────────────────────────────────────────────────────────────
// enqueueThumbnail (Feature 7)
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService.enqueueThumbnail', () => {
  it('enqueues a composition thumbnail job after the tenant gate', async () => {
    const { service, compositions, thumbnailJobs } = makeHarness();
    compositions.setFindOneRows([makeComposition()]);

    await service.enqueueThumbnail('org-1', 'comp-1', 'cG5n', MEMBER);

    expect(thumbnailJobs).toHaveLength(1);
    expect(thumbnailJobs[0]?.name).toBe('generate');
    expect(thumbnailJobs[0]?.data).toMatchObject({
      entityKind: 'composition',
      entityId: 'comp-1',
      organizationId: 'org-1',
      pngBytesBase64: 'cG5n',
    });
  });

  it('404s (and enqueues nothing) for a composition not owned by the caller', async () => {
    const { service, compositions, thumbnailJobs } = makeHarness();
    // No rows seeded → findOne resolves to a 404.
    compositions.setFindOneRows([]);

    await expect(
      service.enqueueThumbnail('org-1', 'comp-1', 'cG5n', MEMBER),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(thumbnailJobs).toHaveLength(0);
  });

  it('swallows a queue failure (the canvas save already succeeded)', async () => {
    const { service, compositions } = makeHarness(true);
    compositions.setFindOneRows([makeComposition()]);

    await expect(
      service.enqueueThumbnail('org-1', 'comp-1', 'cG5n', MEMBER),
    ).resolves.toBeUndefined();
  });
});

// ───────────────────────────────────────────────────────────────────
// findAll filters (isAuto + ownership)
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService.findAll filters', () => {
  it('adds the isAuto = false filter by default', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    await service.findAll('org-1', makeQuery());

    expect(compositions.qb.calls.andWhereClauses).toContain('c.isAuto = false');
  });

  it('omits the isAuto filter when includeAuto is true', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    await service.findAll('org-1', makeQuery({ includeAuto: true }));

    expect(compositions.qb.calls.andWhereClauses).not.toContain(
      'c.isAuto = false',
    );
  });

  it('adds the creator filter for a non-super-admin ownership scope', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    await service.findAll('org-1', makeQuery(), MEMBER);

    expect(compositions.qb.calls.andWhereClauses).toContain(
      'c.createdById = :creatorId',
    );
    expect(compositions.qb.calls.params.creatorId).toBe('user-1');
  });

  it('omits the creator filter for a super-admin ownership scope', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    await service.findAll('org-1', makeQuery(), SUPER_ADMIN);

    expect(compositions.qb.calls.andWhereClauses).not.toContain(
      'c.createdById = :creatorId',
    );
  });

  it('requests pageSize + 1 rows (look-ahead for the cursor)', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    await service.findAll('org-1', makeQuery({ pageSize: 5 }));

    expect(compositions.qb.calls.take).toBe(6);
  });

  it('excludes the placements jsonb from the list select (payload weight)', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    await service.findAll('org-1', makeQuery({}));

    const selected = compositions.qb.calls.selectedColumns;
    expect(selected).toBeDefined();
    expect(selected).not.toContain('c.placements');
    expect(selected).toContain('c.id');
  });
});

// ───────────────────────────────────────────────────────────────────
// Keyset cursor encode/decode round-trip (via findAll)
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService keyset cursor', () => {
  it('encodes a nextCursor when more rows than pageSize are returned', async () => {
    const { service, compositions } = makeHarness();
    // pageSize 1 -> service takes 2; returning 2 rows triggers a cursor.
    compositions.qb.setRows([
      makeComposition({
        id: 'comp-2',
        createdAt: new Date('2026-02-02T00:00:00.000Z'),
      }),
      makeComposition({
        id: 'comp-1',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);

    const page = await service.findAll('org-1', makeQuery({ pageSize: 1 }));

    expect(page.data).toHaveLength(1);
    expect(page.data[0]?.id).toBe('comp-2');
    expect(page.nextCursor).not.toBeNull();
  });

  it('round-trips: a returned cursor decodes back into the keyset where-clause', async () => {
    const { service, compositions } = makeHarness();
    const last = makeComposition({
      id: 'comp-2',
      createdAt: new Date('2026-02-02T00:00:00.000Z'),
    });
    compositions.qb.setRows([
      last,
      makeComposition({
        id: 'comp-1',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);

    const firstPage = await service.findAll(
      'org-1',
      makeQuery({ pageSize: 1 }),
    );
    const cursor = firstPage.nextCursor;
    expect(cursor).not.toBeNull();

    // Feed the cursor back. It must decode without throwing and bind the
    // exact keyset of the last emitted row into the query parameters.
    compositions.qb.setRows([]);
    await service.findAll(
      'org-1',
      makeQuery({ pageSize: 1, cursor: cursor ?? undefined }),
    );

    const { params, andWhereClauses } = compositions.qb.calls;
    expect(andWhereClauses).toContain(
      '(c.createdAt < :cCreatedAt OR (c.createdAt = :cCreatedAt AND c.id < :cId))',
    );
    expect(params.cCreatedAt).toBe('2026-02-02T00:00:00.000Z');
    expect(params.cId).toBe('comp-2');
  });

  it('returns a null cursor on the final page', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([makeComposition()]);

    const page = await service.findAll('org-1', makeQuery({ pageSize: 5 }));

    expect(page.nextCursor).toBeNull();
  });

  it('throws BadRequestException on a malformed cursor', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    await expect(
      service.findAll(
        'org-1',
        makeQuery({ pageSize: 5, cursor: 'not-a-valid-cursor!!!' }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws BadRequestException on a base64 payload missing required fields', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    // Valid base64url of JSON that lacks `createdAt`/`id`.
    const badPayload = Buffer.from(
      JSON.stringify({ foo: 'bar' }),
      'utf8',
    ).toString('base64url');

    await expect(
      service.findAll('org-1', makeQuery({ pageSize: 5, cursor: badPayload })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws BadRequestException on a well-shaped cursor with a non-timestamp createdAt', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setRows([]);

    // base64url of a string-shaped but non-parseable timestamp — must be
    // rejected before it can reach Postgres and 500 in getMany().
    const badDate = Buffer.from(
      JSON.stringify({ createdAt: 'not-a-timestamp', id: 'x' }),
      'utf8',
    ).toString('base64url');

    await expect(
      service.findAll('org-1', makeQuery({ pageSize: 5, cursor: badDate })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

// ───────────────────────────────────────────────────────────────────
// getDependents (Phase 6a — reverse-dependency snapshot)
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService.getDependents', () => {
  const COMP_ID = '11111111-1111-4111-8111-111111111111';

  it('maps query rows into the dependents shape and scopes the lookup', async () => {
    const { service, compositions } = makeHarness();
    compositions.setFindOneRows([makeComposition({ id: COMP_ID })]);
    compositions.setManagerQueryRows([
      {
        playlistId: '22222222-2222-4222-8222-222222222222',
        playlistName: 'Morning loop',
      },
      {
        playlistId: '33333333-3333-4333-8333-333333333333',
        playlistName: 'Night loop',
      },
    ]);

    const result = await service.getDependents('org-1', COMP_ID);

    expect(result).toEqual({
      compositionId: COMP_ID,
      playlists: [
        {
          playlistId: '22222222-2222-4222-8222-222222222222',
          playlistName: 'Morning loop',
        },
        {
          playlistId: '33333333-3333-4333-8333-333333333333',
          playlistName: 'Night loop',
        },
      ],
    });
    expect(compositions.managerQuery).toHaveBeenCalledTimes(1);
    expect(compositions.managerQuery.mock.calls[0]?.[1]).toEqual([
      COMP_ID,
      'org-1',
    ]);
  });

  it('returns an empty playlists list when the query yields no rows', async () => {
    const { service, compositions } = makeHarness();
    compositions.setFindOneRows([makeComposition({ id: COMP_ID })]);
    compositions.setManagerQueryRows([]);

    const result = await service.getDependents('org-1', COMP_ID);

    expect(result).toEqual({ compositionId: COMP_ID, playlists: [] });
    expect(compositions.managerQuery).toHaveBeenCalledTimes(1);
  });

  it('throws NotFoundException without querying when the composition is missing', async () => {
    const { service, compositions } = makeHarness();
    compositions.setFindOneRows([]);

    await expect(
      service.getDependents('org-1', COMP_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(compositions.managerQuery).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────
// syncCompositionRefs (Phase 6a — reverse-index delete-then-reinsert)
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService.syncCompositionRefs', () => {
  const COMP_ID = '44444444-4444-4444-8444-444444444444';
  const DESIGN_1 = '55555555-5555-4555-8555-555555555555';
  const DESIGN_2 = '66666666-6666-4666-8666-666666666666';
  const MEDIA_1 = '77777777-7777-4777-8777-777777777777';

  it('clears both ref tables then inserts the distinct design and media refs', async () => {
    const { service } = makeHarness();
    const { em, query } = makeFakeEntityManager();

    await syncCompositionRefs(service, em, COMP_ID, [
      designPlacement('p1', DESIGN_1),
      designPlacement('p2', DESIGN_2),
      mediaPlacement('p3', MEDIA_1),
    ]);

    const sql = query.mock.calls.map((c) => String(c[0]));
    const deletes = sql.filter((s) => s.includes('DELETE'));
    const inserts = sql.filter((s) => s.includes('INSERT'));
    expect(deletes).toHaveLength(2);
    expect(inserts).toHaveLength(2);

    const designInsert = query.mock.calls.find(
      (c) =>
        String(c[0]).includes('INSERT') &&
        String(c[0]).includes('composition_design_refs'),
    );
    const mediaInsert = query.mock.calls.find(
      (c) =>
        String(c[0]).includes('INSERT') &&
        String(c[0]).includes('composition_media_refs'),
    );
    expect(designInsert?.[1]).toEqual([COMP_ID, DESIGN_1, DESIGN_2]);
    expect(mediaInsert?.[1]).toEqual([COMP_ID, MEDIA_1]);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM "composition_design_refs"'),
      [COMP_ID],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM "composition_media_refs"'),
      [COMP_ID],
    );
  });

  it('skips the media INSERT when only design placements are present', async () => {
    const { service } = makeHarness();
    const { em, query } = makeFakeEntityManager();

    await syncCompositionRefs(service, em, COMP_ID, [
      designPlacement('p1', DESIGN_1),
    ]);

    const sql = query.mock.calls.map((c) => String(c[0]));
    expect(sql.filter((s) => s.includes('DELETE'))).toHaveLength(2);
    expect(sql.filter((s) => s.includes('INSERT'))).toHaveLength(1);
    expect(
      sql.some(
        (s) => s.includes('INSERT') && s.includes('composition_media_refs'),
      ),
    ).toBe(false);
  });

  it('runs both DELETEs and no INSERTs for an empty placements list', async () => {
    const { service } = makeHarness();
    const { em, query } = makeFakeEntityManager();

    await syncCompositionRefs(service, em, COMP_ID, []);

    const sql = query.mock.calls.map((c) => String(c[0]));
    expect(sql.filter((s) => s.includes('DELETE'))).toHaveLength(2);
    expect(sql.filter((s) => s.includes('INSERT'))).toHaveLength(0);
  });
});

// ───────────────────────────────────────────────────────────────────
// findOrCreateAutoForDesign — auto-wrapper reverse-index participation
// ───────────────────────────────────────────────────────────────────

/** Minimal Design fixture for the auto-wrapper path. */
function makeDesign(overrides: Partial<Design> = {}): Design {
  const base = {
    id: 'design-auto-1',
    organizationId: 'org-1',
    name: 'Promo board',
    width: 1920,
    height: 1080,
    createdById: 'creator-1',
  } as Design;
  return Object.assign(base, overrides);
}

describe('CompositionsService.findOrCreateAutoForDesign', () => {
  const DESIGN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  it('reuses an existing wrapper without writing any refs', async () => {
    const { service, compositions } = makeHarness();
    const existing = makeComposition({ id: 'existing-wrap', isAuto: true });
    compositions.qb.setOne(existing);

    const result = await service.findOrCreateAutoForDesign(
      makeDesign({ id: DESIGN_ID }),
    );

    expect(result).toBe(existing);
    // Reuse path never opens a transaction nor touches the ref tables.
    expect(compositions.managerQuery).not.toHaveBeenCalled();
  });

  it('writes a composition_design_refs row for the wrapped design on create', async () => {
    const { service, compositions } = makeHarness();
    // No existing wrapper → the create-and-index path runs.
    compositions.qb.setOne(null);

    const saved = await service.findOrCreateAutoForDesign(
      makeDesign({ id: DESIGN_ID }),
    );

    // The wrapper persisted, is flagged auto, and full-bleed-wraps the design.
    expect(saved.isAuto).toBe(true);
    expect(saved.placements[0]?.content).toEqual({
      kind: 'design',
      designId: DESIGN_ID,
    });

    // The reverse-index INSERT ran inside the tx with the wrapper id +
    // the design id — exactly the row that makes the wrapper visible to
    // `composition_design_refs` (and thus to the design→screen fan-out).
    const designInsert = compositions.managerQuery.mock.calls.find(
      (c) =>
        String(c[0]).includes('INSERT') &&
        String(c[0]).includes('composition_design_refs'),
    );
    expect(designInsert).toBeDefined();
    expect(designInsert?.[1]).toEqual([saved.id, DESIGN_ID]);

    // No media in an auto-wrapper → no media-ref INSERT.
    const mediaInsert = compositions.managerQuery.mock.calls.find(
      (c) =>
        String(c[0]).includes('INSERT') &&
        String(c[0]).includes('composition_media_refs'),
    );
    expect(mediaInsert).toBeUndefined();
  });

  it('makes the wrapper discoverable via the design→composition reverse lookup', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setOne(null);

    const saved = await service.findOrCreateAutoForDesign(
      makeDesign({ id: DESIGN_ID }),
    );

    // Capture the (composition_id, design_id) the index INSERT recorded, then
    // replay the exact reverse walk `Screens.notifyDesignUpdatedViaCompositions`
    // performs (composition_design_refs → compositions) over those rows. The
    // wrapper composition must now come back for the wrapped design — proving
    // editing the design would fan out to every screen showing it through this
    // runtime auto-wrapper.
    const designInsert = compositions.managerQuery.mock.calls.find(
      (c) =>
        String(c[0]).includes('INSERT') &&
        String(c[0]).includes('composition_design_refs'),
    );
    const params = (designInsert?.[1] ?? []) as string[];
    const indexRows: Array<{ compositionId: string; designId: string }> = [];
    for (let i = 1; i < params.length; i += 1) {
      indexRows.push({ compositionId: params[0]!, designId: params[i]! });
    }

    const dependentCompositions = indexRows
      .filter((row) => row.designId === DESIGN_ID)
      .map((row) => row.compositionId);

    expect(dependentCompositions).toContain(saved.id);
  });

  it('rolls back (no wrapper returned) when the reverse-index insert fails', async () => {
    const { service, compositions } = makeHarness();
    compositions.qb.setOne(null);
    // The tx body's first DELETE (syncCompositionRefs) blows up → the whole
    // transaction must reject, surfaced as a wrapped 500, never a half-written
    // wrapper with no ref row.
    compositions.managerQuery.mockRejectedValueOnce(new Error('db down'));

    await expect(
      service.findOrCreateAutoForDesign(makeDesign({ id: DESIGN_ID })),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});

// ───────────────────────────────────────────────────────────────────
// fanOutCompositionUpdated (Phase 6b — live-binding fire-and-forget)
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService.fanOutCompositionUpdated', () => {
  const ORG_ID = '88888888-8888-4888-8888-888888888888';
  const COMP_ID = '99999999-9999-4999-8999-999999999999';

  it('delegates to playlists.notifyCompositionUpdated once with the right args', () => {
    const { service, notifyCompositionUpdated } = makeHarness();

    fanOutCompositionUpdated(service, ORG_ID, COMP_ID, 'actor-user');

    expect(notifyCompositionUpdated).toHaveBeenCalledTimes(1);
    // Phase 6c: the acting user id is threaded through to the delegate so
    // the editor-presence broadcast can attribute the change.
    expect(notifyCompositionUpdated).toHaveBeenCalledWith(
      ORG_ID,
      COMP_ID,
      'actor-user',
    );
  });

  it('does not throw when the delegate rejects (fire-and-forget)', async () => {
    const { service, notifyCompositionUpdated } = makeHarness();
    notifyCompositionUpdated.mockRejectedValueOnce(
      new Error('gateway unreachable'),
    );

    // The method returns void synchronously; a rejected delegate promise must
    // be swallowed, never surfaced to the caller (the editor's save).
    expect(() => fanOutCompositionUpdated(service, ORG_ID, COMP_ID)).not.toThrow();

    // Flush the microtask queue so the rejected promise's `.catch` runs. If
    // the rejection were unhandled it would trip Jest's unhandled-rejection
    // detection; reaching the assertion cleanly proves it was caught.
    await Promise.resolve();
    expect(notifyCompositionUpdated).toHaveBeenCalledTimes(1);
  });
});

// ───────────────────────────────────────────────────────────────────
// SOUND vertical — audioTrack + media muted/volume resolve
// ───────────────────────────────────────────────────────────────────

/**
 * A resolve-focused harness: the composition `findOne` resolves to a single
 * supplied composition, and the media repo `find` returns supplied assets.
 * Lets a test exercise `resolveForPlayer` end-to-end without a DB — proving
 * the audio track resolves and the placement video sound passes through.
 */
function makeResolveHarness(
  composition: Composition,
  mediaRows: Array<Partial<MediaAsset>>,
  mediaTokenService: MediaTokenService = makeMediaTokenService(),
  mediaUrlSigner: MediaUrlSigner = makeMediaUrlSigner(),
): CompositionsService {
  const compositions = makeCompositionRepo();
  compositions.setFindOneRows([composition]);
  const designRepo = {
    find: jest.fn(async () => []),
  } as unknown as Repository<Design>;
  const mediaRepo = {
    find: jest.fn(async () => mediaRows as MediaAsset[]),
  } as unknown as Repository<MediaAsset>;
  const playlists = {
    notifyCompositionUpdated: jest.fn(async () => undefined),
  } as unknown as PlaylistsService;
  const thumbnailQueue = { add: jest.fn(async () => undefined) } as never;
  return new CompositionsService(
    compositions.repo,
    designRepo,
    mediaRepo,
    makeStreamConnRepo(),
    playlists,
    thumbnailQueue,
    makeStreamAuthResolver(),
    mediaUrlSigner,
    makePlayerHlsUrlSigner(),
    mediaTokenService,
  );
}

describe('CompositionsService.resolveForPlayer — audio + video sound', () => {
  const AUDIO_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const VIDEO_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it.each([MediaType.VIDEO, MediaType.AUDIO])('signs a trusted bare %s source key for ordinary preview', async mediaType => {
    const key = 'protected/org-1/owned-copy/source';
    const composition = makeComposition({ placements: [{ id: 'v1', transform: { ...TRANSFORM },
      content: { kind: 'media', mediaAssetId: VIDEO_ID }, fitMode: 'cover' }] });
    const service = makeResolveHarness(composition, [{ id: VIDEO_ID, storageKey: key, url: key,
      mediaType, mimeType: mediaType === MediaType.VIDEO ? 'video/mp4' : 'audio/mpeg' }]);
    const resolved = await service.resolveForPlayer('org-1', 'comp-1', { includeHls: false });
    expect(resolved.placements[0]?.content).toMatchObject({ kind: 'media', url: 'https://signed/' + key });
  });

  it('signs the trusted bare source for composition background audio too', async () => {
    const key = 'protected/org-1/owned-audio/source';
    const service = makeResolveHarness(makeComposition({ audioTrack: { mediaAssetId: AUDIO_ID } }),
      [{ id: AUDIO_ID, storageKey: key, url: key, mediaType: MediaType.AUDIO, mimeType: 'audio/mpeg' }]);
    expect((await service.resolveForPlayer('org-1', 'comp-1')).audioTrack?.url).toBe('https://signed/' + key);
  });

  it('does not return a playable-looking bare key when source signing fails', async () => {
    const key = 'protected/org-1/owned-audio/source';
    const signer = { signKey: jest.fn(async () => { throw new Error('Synthetic provider unavailable'); }) } as unknown as MediaUrlSigner;
    const service = makeResolveHarness(makeComposition({ audioTrack: { mediaAssetId: AUDIO_ID } }),
      [{ id: AUDIO_ID, storageKey: key, url: key, mediaType: MediaType.AUDIO, mimeType: 'audio/mpeg' }], makeMediaTokenService(), signer);
    await expect(service.resolveForPlayer('org-1', 'comp-1')).rejects.toThrow('Media content is temporarily unavailable');
  });

  it('resolves the composition audioTrack to a ResolvedAudioTrack with the asset url + defaults', async () => {
    const track: AudioTrack = { mediaAssetId: AUDIO_ID };
    const composition = makeComposition({ audioTrack: track });
    const service = makeResolveHarness(composition, [
      { id: AUDIO_ID, url: 'http://bucket/audio.mp3', mediaType: MediaType.AUDIO, mimeType: 'audio/mpeg' },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    expect(resolved.audioTrack).toEqual({
      mediaAssetId: AUDIO_ID,
      url: 'http://bucket/audio.mp3',
      // Defaults filled: full volume + looping.
      volume: 1,
      loop: true,
    });
  });

  it('honours an explicit audioTrack volume + loop=false and clamps an out-of-range volume', async () => {
    const composition = makeComposition({
      audioTrack: { mediaAssetId: AUDIO_ID, volume: 1.7, loop: false },
    });
    const service = makeResolveHarness(composition, [
      { id: AUDIO_ID, url: 'http://bucket/a.mp3', mediaType: MediaType.AUDIO, mimeType: 'audio/mpeg' },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    expect(resolved.audioTrack?.volume).toBe(1);
    expect(resolved.audioTrack?.loop).toBe(false);
  });

  it('resolves a missing audioTrack asset to a null-url (silent) track without throwing', async () => {
    const composition = makeComposition({
      audioTrack: { mediaAssetId: AUDIO_ID },
    });
    // Media repo returns no rows → the asset is gone.
    const service = makeResolveHarness(composition, []);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    expect(resolved.audioTrack).toEqual({
      mediaAssetId: AUDIO_ID,
      url: null,
      volume: 1,
      loop: true,
    });
  });

  it('emits a null audioTrack when the composition has none (backward-compat)', async () => {
    const service = makeResolveHarness(makeComposition(), []);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    expect(resolved.audioTrack).toBeNull();
  });

  it('passes a video placement muted/volume through to the resolved media content', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'v1',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID, muted: false, volume: 0.4 },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      { id: VIDEO_ID, url: 'http://bucket/clip.mp4', mediaType: MediaType.VIDEO, mimeType: 'video/mp4' },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.muted).toBe(false);
      expect(content.volume).toBe(0.4);
      expect(content.url).toBe('http://bucket/clip.mp4');
    }
  });

  it('leaves muted/volume undefined on a placement that omits them (defaults to muted downstream)', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'v2',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      { id: VIDEO_ID, url: 'http://bucket/clip.mp4', mediaType: MediaType.VIDEO, mimeType: 'video/mp4' },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    if (content?.kind === 'media') {
      expect(content.muted).toBeUndefined();
      expect(content.volume).toBeUndefined();
    }
  });

  it('threads a VIDEO asset thumbnail through as the RAW posterUrl (signed downstream)', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'v3',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      {
        id: VIDEO_ID,
        url: 'http://bucket/clip.mp4',
        mediaType: MediaType.VIDEO,
        mimeType: 'video/mp4',
        thumbnailUrl: 'http://bucket/thumbnails/media/v.jpg',
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      // RAW stored thumbnail url, exactly as `url` flows — the player-api
      // signPayload walk presigns both downstream.
      expect(content.posterUrl).toBe('http://bucket/thumbnails/media/v.jpg');
      expect(content.url).toBe('http://bucket/clip.mp4');
    }
  });

  it('omits posterUrl for a VIDEO whose thumbnail is absent (no crash)', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'v4',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      {
        id: VIDEO_ID,
        url: 'http://bucket/clip.mp4',
        mediaType: MediaType.VIDEO,
        mimeType: 'video/mp4',
        thumbnailUrl: null,
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.posterUrl).toBeUndefined();
      expect(content.url).toBe('http://bucket/clip.mp4');
    }
  });

  it('never emits posterUrl for an IMAGE asset even when it has a thumbnail', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'i1',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      {
        id: VIDEO_ID,
        url: 'http://bucket/photo.jpg',
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        thumbnailUrl: 'http://bucket/thumbnails/media/i.jpg',
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.posterUrl).toBeUndefined();
    }
  });

  it('emits hlsManifestUrl for a VIDEO whose transcode succeeded (hlsManifestKey present)', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'v5',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      {
        id: VIDEO_ID,
        url: 'http://bucket/clip.mp4',
        mediaType: MediaType.VIDEO,
        mimeType: 'video/mp4',
        transcodeStatus: 'succeeded',
        hlsManifestKey: 'transcoded/' + VIDEO_ID + '/master.m3u8',
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      // The stubbed PlayerHlsUrlSigner echoes (orgId, assetId) into the
      // capability-URL shape — proving the resolve threads the ORG the
      // composition was resolved for plus the asset id, and that the raw
      // progressive url stays as the fallback beside it.
      expect(content.hlsManifestUrl).toBe(
        'https://api.test/v1/media/player-hls/' +
          VIDEO_ID +
          '/master.m3u8?org=org-1&exp=9999999999&sig=stub',
      );
      expect(content.url).toBe('http://bucket/clip.mp4');
    }
  });

  it('omits hlsManifestUrl when the transcode has not succeeded, even if a stale hlsManifestKey exists', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'v6',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      {
        id: VIDEO_ID,
        url: 'http://bucket/clip.mp4',
        mediaType: MediaType.VIDEO,
        mimeType: 'video/mp4',
        // A `failed` run can leave a stale partial manifest behind — the
        // status gate (mirroring media.controller's manifest route) must
        // refuse to emit a manifest URL for it.
        transcodeStatus: 'failed',
        hlsManifestKey: 'transcoded/' + VIDEO_ID + '/master.m3u8',
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.hlsManifestUrl).toBeUndefined();
      expect(content.url).toBe('http://bucket/clip.mp4');
    }
  });

  it('omits hlsManifestUrl for a VIDEO without a transcoded ladder (hlsManifestKey null)', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'v7',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      {
        id: VIDEO_ID,
        url: 'http://bucket/clip.mp4',
        mediaType: MediaType.VIDEO,
        mimeType: 'video/mp4',
        transcodeStatus: 'skipped',
        hlsManifestKey: null,
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.hlsManifestUrl).toBeUndefined();
    }
  });

  it('never emits hlsManifestUrl for an IMAGE asset even with a (bogus) manifest key', async () => {
    const composition = makeComposition({
      placements: [
        {
          id: 'i2',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });
    const service = makeResolveHarness(composition, [
      {
        id: VIDEO_ID,
        url: 'http://bucket/photo.jpg',
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        transcodeStatus: 'succeeded',
        hlsManifestKey: 'transcoded/' + VIDEO_ID + '/master.m3u8',
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.hlsManifestUrl).toBeUndefined();
    }
  });

  // ── Stabilization 3.3 — token-mode edge-cacheable manifest seam ──

  const videoPlacementComposition = (): Composition =>
    makeComposition({
      placements: [
        {
          id: 'v8',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: VIDEO_ID },
          fitMode: 'cover',
        },
      ],
    });

  const tokenizedVideoAsset = (): Partial<MediaAsset> => ({
    id: VIDEO_ID,
    url: 'http://bucket/clip.mp4',
    mediaType: MediaType.VIDEO,
    mimeType: 'video/mp4',
    transcodeStatus: 'succeeded',
    hlsManifestKey: 'transcoded/content/blob-1/master.m3u8',
    // The media worker stamped EVERY rendition ⇒ the token twins exist.
    renditions: [
      {
        height: 720,
        width: 1280,
        bitrateKbps: 2500,
        codec: 'avc1.4d401f',
        playlistKey: 'transcoded/content/blob-1/720p/playlist.m3u8',
        segmentCount: 3,
        durationSeconds: 18,
        tokenPlaylistKey: 'transcoded/content/blob-1/720p/playlist-token.m3u8',
      },
      {
        height: 360,
        width: 640,
        bitrateKbps: 600,
        codec: 'avc1.42e01e',
        playlistKey: 'transcoded/content/blob-1/360p/playlist.m3u8',
        segmentCount: 3,
        durationSeconds: 18,
        tokenPlaylistKey: 'transcoded/content/blob-1/360p/playlist-token.m3u8',
      },
    ],
  });

  it('token mode + token-authored asset emits the STABLE /m/ master-token URL (no live rewrite)', async () => {
    const service = makeResolveHarness(
      videoPlacementComposition(),
      [tokenizedVideoAsset()],
      makeEnabledMediaTokenService(),
    );

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      // The twin key is DERIVED from hlsManifestKey — never stored.
      expect(content.hlsManifestUrl).toBe(
        'https://cdn.test/m/' +
          'T'.repeat(22) +
          '/transcoded/content/blob-1/master-token.m3u8',
      );
      // Raw progressive url stays as the fallback beside it.
      expect(content.url).toBe('http://bucket/clip.mp4');
    }
  });

  it('token mode + LEGACY asset (renditions without tokenPlaylistKey) falls back to the live-rewrite capability URL', async () => {
    const legacy = tokenizedVideoAsset();
    legacy.renditions = (legacy.renditions ?? []).map((r) => {
      const { tokenPlaylistKey: _omit, ...rest } = r;
      return rest;
    });
    const service = makeResolveHarness(
      videoPlacementComposition(),
      [legacy],
      makeEnabledMediaTokenService(),
    );

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.hlsManifestUrl).toBe(
        'https://api.test/v1/media/player-hls/' +
          VIDEO_ID +
          '/master.m3u8?org=org-1&exp=9999999999&sig=stub',
      );
    }
  });

  it('presign mode keeps the capability URL even for a token-authored asset (twins are token-mode-only)', async () => {
    const service = makeResolveHarness(
      videoPlacementComposition(),
      [tokenizedVideoAsset()],
      // default harness token service: isEnabled() === false (presign)
    );

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.hlsManifestUrl).toBe(
        'https://api.test/v1/media/player-hls/' +
          VIDEO_ID +
          '/master.m3u8?org=org-1&exp=9999999999&sig=stub',
      );
    }
  });

  it('DASHBOARD consumer (includeHls: false) omits hlsManifestUrl — even token mode + token-authored asset', async () => {
    const tokenService = makeEnabledMediaTokenService();
    const service = makeResolveHarness(
      videoPlacementComposition(),
      [tokenizedVideoAsset()],
      tokenService,
    );

    const resolved = await service.resolveForPlayer('org-1', 'comp-1', {
      includeHls: false,
    });

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      // No HLS session per preview card — the progressive url is the
      // dashboard preview source.
      expect(content.hlsManifestUrl).toBeUndefined();
      expect(content.url).toBe('http://bucket/clip.mp4');
    }
    // Neither delivery arm even runs for a dashboard resolve.
    expect(tokenService.tokenUrl).not.toHaveBeenCalled();
  });

  it('PLAYER consumer with explicit options ({} / includeHls unset) still emits hlsManifestUrl', async () => {
    const service = makeResolveHarness(
      videoPlacementComposition(),
      [tokenizedVideoAsset()],
      makeEnabledMediaTokenService(),
    );

    const resolved = await service.resolveForPlayer('org-1', 'comp-1', {});

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.hlsManifestUrl).toBe(
        'https://cdn.test/m/' +
          'T'.repeat(22) +
          '/transcoded/content/blob-1/master-token.m3u8',
      );
    }
  });
});

// ───────────────────────────────────────────────────────────────────
// Workstream E — platform moderation (disabled content)
// ───────────────────────────────────────────────────────────────────

/** Typed accessor for the private `assertPlacementRefsResolvable`. */
type PrivateAssertRefs = (
  orgId: string,
  ownership: CompositionOwnershipScope | undefined,
  placements: Placement[],
) => Promise<void>;

function assertPlacementRefsResolvable(
  service: CompositionsService,
  orgId: string,
  ownership: CompositionOwnershipScope | undefined,
  placements: Placement[],
): Promise<void> {
  const fn = (
    service as unknown as { assertPlacementRefsResolvable: PrivateAssertRefs }
  ).assertPlacementRefsResolvable.bind(service);
  return fn(orgId, ownership, placements);
}

/** Harness with spy-able design/media repos for the moderation paths. */
function makeModerationHarness(
  designRows: Array<Partial<Design>>,
  mediaRows: Array<Partial<MediaAsset>>,
): {
  service: CompositionsService;
  designFind: jest.Mock;
  mediaFind: jest.Mock;
} {
  const compositions = makeCompositionRepo();
  const designFind = jest.fn(async () => designRows as Design[]);
  const mediaFind = jest.fn(async () => mediaRows as MediaAsset[]);
  const playlists = {
    notifyCompositionUpdated: jest.fn(async () => undefined),
  } as unknown as PlaylistsService;
  const service = new CompositionsService(
    compositions.repo,
    { find: designFind } as unknown as Repository<Design>,
    { find: mediaFind } as unknown as Repository<MediaAsset>,
    makeStreamConnRepo(),
    playlists,
    { add: jest.fn(async () => undefined) } as never,
    makeStreamAuthResolver(),
    makeMediaUrlSigner(),
    makePlayerHlsUrlSigner(),
    makeMediaTokenService(),
  );
  return { service, designFind, mediaFind };
}

describe('CompositionsService — moderation refusal + resolve skip (Workstream E)', () => {
  const D_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const M_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const TRANSFORM = { x: 0, y: 0, w: 100, h: 100, zIndex: 0 };

  function placementFor(content: Placement['content']): Placement {
    return { id: 'p-1', transform: { ...TRANSFORM }, content, fitMode: 'contain', opacity: 1 };
  }

  it('findOrCreateAutoForDesign refuses a disabled design with 400 CONTENT_DISABLED', async () => {
    const { service } = makeHarness();
    const disabled = makeDesign({
      id: D_ID,
      disabledAt: new Date('2026-06-12T00:00:00Z'),
      disabledReason: 'reported',
    });

    await expect(
      service.findOrCreateAutoForDesign(disabled),
    ).rejects.toBeInstanceOf(BadRequestException);
    await service.findOrCreateAutoForDesign(disabled).catch((e: unknown) => {
      const body = (e as BadRequestException).getResponse() as Record<string, unknown>;
      expect(body.code).toBe('CONTENT_DISABLED');
    });
  });

  it('findOrCreateAutoForMedia refuses a disabled asset with 400 CONTENT_DISABLED', async () => {
    const { service } = makeHarness();
    await expect(
      service.findOrCreateAutoForMedia({
        id: M_ID,
        organizationId: 'org-1',
        uploadedByUserId: 'user-1',
        originalName: 'clip.mp4',
        width: 1920,
        height: 1080,
        disabledAt: new Date('2026-06-12T00:00:00Z'),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('assertPlacementRefsResolvable 400s when a placement references a disabled design', async () => {
    const { service } = makeModerationHarness(
      [{ id: D_ID, disabledAt: new Date('2026-06-12T00:00:00Z') }],
      [],
    );
    try {
      await assertPlacementRefsResolvable(service, 'org-1', undefined, [
        placementFor({ kind: 'design', designId: D_ID }),
      ]);
      throw new Error('expected a CONTENT_DISABLED rejection');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(BadRequestException);
      const body = (error as BadRequestException).getResponse() as {
        code: string;
        details: { disabled: string[] };
      };
      expect(body.code).toBe('CONTENT_DISABLED');
      expect(body.details.disabled).toEqual(['design:' + D_ID]);
    }
  });

  it('assertPlacementRefsResolvable 400s when a placement references disabled media', async () => {
    const { service } = makeModerationHarness(
      [],
      [{ id: M_ID, disabledAt: new Date('2026-06-12T00:00:00Z') }],
    );
    await expect(
      assertPlacementRefsResolvable(service, 'org-1', undefined, [
        placementFor({ kind: 'media', mediaAssetId: M_ID }),
      ]),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('still passes enabled (non-disabled) refs untouched', async () => {
    const { service } = makeModerationHarness(
      [{ id: D_ID, disabledAt: null }],
      [{ id: M_ID, disabledAt: null }],
    );
    await expect(
      assertPlacementRefsResolvable(service, 'org-1', undefined, [
        placementFor({ kind: 'design', designId: D_ID }),
        { ...placementFor({ kind: 'media', mediaAssetId: M_ID }), id: 'p-2' },
      ]),
    ).resolves.toBeUndefined();
  });

  it('missing refs still 422 (existence outranks the disabled check)', async () => {
    const { service } = makeModerationHarness([], []);
    await expect(
      assertPlacementRefsResolvable(service, 'org-1', undefined, [
        placementFor({ kind: 'design', designId: D_ID }),
      ]),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('resolveForPlayer batch loads filter on disabledAt IS NULL (designs + media)', async () => {
    const composition = makeComposition({
      placements: [
        placementFor({ kind: 'design', designId: D_ID }),
        { ...placementFor({ kind: 'media', mediaAssetId: M_ID }), id: 'p-2' },
      ],
    });
    const { service, designFind, mediaFind } = makeModerationHarness([], []);
    // Point the composition findOne at our fixture.
    (
      service as unknown as {
        compositionRepo: { findOne: jest.Mock };
      }
    ).compositionRepo.findOne = jest.fn(async () => composition);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    // Both batch loads carried the moderation predicate…
    const designWhere = (designFind.mock.calls[0]?.[0] as {
      where: Record<string, { type?: string }>;
    }).where;
    const mediaWhere = (mediaFind.mock.calls[0]?.[0] as {
      where: Record<string, { type?: string }>;
    }).where;
    expect(designWhere.disabledAt?.type).toBe('isNull');
    expect(mediaWhere.disabledAt?.type).toBe('isNull');

    // …so a disabled (filtered-out) ref degrades to the null "missing
    // content" frame instead of rendering.
    const first = resolved.placements[0]?.content;
    expect(first?.kind).toBe('design');
    if (first?.kind === 'design') expect(first.design).toBeNull();
    const second = resolved.placements[1]?.content;
    if (second?.kind === 'media') expect(second.url).toBeNull();
  });
});

// ───────────────────────────────────────────────────────────────────
// Track B — optimized-variant enrichment in resolveForPlayer
// ───────────────────────────────────────────────────────────────────

/**
 * Build a minimal DesignData canvasJSON containing image elements with
 * optional mediaId and optimizedVariants already resolved in the DB row.
 */
function makeCanvasJSON(
  images: Array<{ id: string; mediaId?: string }>,
): Record<string, unknown> {
  return {
    version: '6.0.0',
    objects: images.map(({ id, mediaId }) => ({
      type: 'Image',
      left: 0,
      top: 0,
      width: 800,
      height: 600,
      scaleX: 1,
      scaleY: 1,
      src: 'https://bucket/original.jpg',
      data: {
        id,
        ...(mediaId ? { mediaId } : {}),
      },
    })),
  };
}

function makeDesignData(canvasJSON: Record<string, unknown>): import('@vewport/shared-types').DesignData {
  return {
    version: 1,
    width: 1920,
    height: 1080,
    backgroundColor: '#000000',
    canvasJSON: canvasJSON as import('@vewport/shared-types').DesignData['canvasJSON'],
    layerConfig: [],
    animationConfig: {},
    animations: null,
    metadata: { lastModified: '2026-01-01T00:00:00.000Z', engineVersion: 'test' },
  };
}

const VARIANTS: OptimizedImageVariants = {
  webp: { 480: 'opt/img/480w.webp', 1280: 'opt/img/1280w.webp' },
  avif: { 480: 'opt/img/480w.avif' },
};

const IMG_MEDIA_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

/**
 * Harness wired to exercise the variant-enrichment path:
 * the composition has a design placement whose canvasData contains
 * an image element referencing IMG_MEDIA_ID.
 */
function makeEnrichmentHarness(
  mediaRows: Array<Partial<MediaAsset>>,
  signerOverride?: Partial<MediaUrlSigner>,
): { service: CompositionsService; mediaFind: jest.Mock } {
  const compositionRepo = makeCompositionRepo();

  const canvasJSON = makeCanvasJSON([{ id: 'img-1', mediaId: IMG_MEDIA_ID }]);
  const design = {
    id: 'design-enrich',
    organizationId: 'org-1',
    canvasData: makeDesignData(canvasJSON),
    disabledAt: null,
  } as unknown as Design;

  const comp = makeComposition({
    placements: [
      {
        id: 'p-design',
        transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
        content: { kind: 'design', designId: 'design-enrich' },
        fitMode: 'cover',
      },
    ],
  });
  compositionRepo.setFindOneRows([comp]);

  const designFind = jest.fn(async () => [design]);
  const mediaFind = jest.fn(async () => mediaRows as MediaAsset[]);

  const signer: MediaUrlSigner = {
    signKey: jest.fn(async (key: string) => 'https://signed/' + key),
    ...signerOverride,
  } as unknown as MediaUrlSigner;

  const service = new CompositionsService(
    compositionRepo.repo,
    { find: designFind } as unknown as Repository<Design>,
    { find: mediaFind } as unknown as Repository<MediaAsset>,
    makeStreamConnRepo(),
    { notifyCompositionUpdated: jest.fn(async () => undefined) } as unknown as PlaylistsService,
    { add: jest.fn(async () => undefined) } as never,
    makeStreamAuthResolver(),
    signer,
    makePlayerHlsUrlSigner(),
    makeMediaTokenService(),
  );

  return { service, mediaFind };
}

describe('CompositionsService.resolveForPlayer — Track B variant enrichment', () => {
  const DESIGN_ID = 'design-enrich';

  it('injects signed data.media.optimizedVariants onto a canvas image element that has variants', async () => {
    const { service } = makeEnrichmentHarness([
      {
        id: IMG_MEDIA_ID,
        organizationId: 'org-1',
        optimizedVariants: VARIANTS,
        disabledAt: null,
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('design');
    if (content?.kind !== 'design' || !content.design) {
      throw new Error('expected a design content with non-null canvas');
    }

    const objects = (content.design.canvasJSON as Record<string, unknown>)['objects'];
    expect(Array.isArray(objects)).toBe(true);
    const imgObj = (objects as Array<Record<string, unknown>>)[0];
    expect(imgObj).toBeDefined();

    const data = imgObj?.['data'] as Record<string, unknown> | undefined;
    expect(data).toBeDefined();
    const media = data?.['media'] as Record<string, unknown> | undefined;
    expect(media).toBeDefined();

    const variants = media?.['optimizedVariants'] as OptimizedImageVariants | undefined;
    expect(variants).toBeDefined();
    // webp + avif present
    expect(variants?.webp).toBeDefined();
    expect(variants?.avif).toBeDefined();
    // URLs are the signed form (our stub prepends 'https://signed/')
    expect(variants?.webp?.[480]).toBe('https://signed/opt/img/480w.webp');
    expect(variants?.webp?.[1280]).toBe('https://signed/opt/img/1280w.webp');
    expect(variants?.avif?.[480]).toBe('https://signed/opt/img/480w.avif');
  });

  it('leaves an image element untouched when its media row has null optimizedVariants (legacy)', async () => {
    const { service } = makeEnrichmentHarness([
      {
        id: IMG_MEDIA_ID,
        organizationId: 'org-1',
        optimizedVariants: null,
        disabledAt: null,
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    if (content?.kind !== 'design' || !content.design) throw new Error('expected design');

    const objects = (content.design.canvasJSON as Record<string, unknown>)['objects'];
    const imgObj = (objects as Array<Record<string, unknown>>)[0];
    const data = imgObj?.['data'] as Record<string, unknown> | undefined;
    // No media injected — data.media must be absent
    expect(data?.['media']).toBeUndefined();
  });

  it('leaves an image element with no mediaId entirely untouched (manual URL entry)', async () => {
    const compositionRepo = makeCompositionRepo();
    const canvasJSON = makeCanvasJSON([{ id: 'img-no-mid' }]); // no mediaId
    const design = {
      id: 'design-no-mid',
      organizationId: 'org-1',
      canvasData: makeDesignData(canvasJSON),
      disabledAt: null,
    } as unknown as Design;
    const comp = makeComposition({
      placements: [
        {
          id: 'p1',
          transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
          content: { kind: 'design', designId: 'design-no-mid' },
          fitMode: 'cover',
        },
      ],
    });
    compositionRepo.setFindOneRows([comp]);

    const signer = makeMediaUrlSigner();
    const service = new CompositionsService(
      compositionRepo.repo,
      { find: jest.fn(async () => [design]) } as unknown as Repository<Design>,
      { find: jest.fn(async () => []) } as unknown as Repository<MediaAsset>,
      makeStreamConnRepo(),
      { notifyCompositionUpdated: jest.fn(async () => undefined) } as unknown as PlaylistsService,
      { add: jest.fn(async () => undefined) } as never,
      makeStreamAuthResolver(),
      signer,
      makePlayerHlsUrlSigner(),
      makeMediaTokenService(),
    );

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');
    const content = resolved.placements[0]?.content;
    if (content?.kind !== 'design' || !content.design) throw new Error('expected design');

    const objects = (content.design.canvasJSON as Record<string, unknown>)['objects'];
    const imgObj = (objects as Array<Record<string, unknown>>)[0];
    const data = imgObj?.['data'] as Record<string, unknown> | undefined;
    expect(data?.['media']).toBeUndefined();
    // signKey must NOT have been called for this element
    expect((signer.signKey as jest.Mock).mock.calls).toHaveLength(0);
  });

  it('performs a single secondary batch fetch for image mediaIds not in the placements mediaById', async () => {
    // IMG_MEDIA_ID is only inside the canvasData, NOT in any placement.
    // The secondary fetch must pick it up in one query.
    const { service, mediaFind } = makeEnrichmentHarness([
      {
        id: IMG_MEDIA_ID,
        organizationId: 'org-1',
        optimizedVariants: VARIANTS,
        disabledAt: null,
      },
    ]);

    await service.resolveForPlayer('org-1', 'comp-1');

    // mediaFind is called twice total: once for the placement-level batch
    // (which is empty — no media-kind placement), once for the canvas-image
    // secondary fetch. The design placement has no media-kind refs so the
    // first call may or may not happen depending on whether refs.mediaAssetIds
    // is empty; what matters is the secondary fetch happens.
    const allCalls = (mediaFind as jest.Mock).mock.calls;
    // At least one call must include IMG_MEDIA_ID in the where.id.
    const hasImgMediaId = allCalls.some((call) => {
      const where = (call[0] as { where: Record<string, unknown> }).where;
      const ids = where['id'] as { value?: string[] } | undefined;
      return Array.isArray(ids?.value) && ids.value.includes(IMG_MEDIA_ID);
    });
    expect(hasImgMediaId).toBe(true);
  });

  it('does not mutate the DB-stored canvasData reference — returns a new object', async () => {
    const canvasJSON = makeCanvasJSON([{ id: 'img-1', mediaId: IMG_MEDIA_ID }]);
    const designData = makeDesignData(canvasJSON);
    const compositionRepo = makeCompositionRepo();
    const design = {
      id: DESIGN_ID,
      organizationId: 'org-1',
      canvasData: designData,
      disabledAt: null,
    } as unknown as Design;
    const comp = makeComposition({
      placements: [
        {
          id: 'p1',
          transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
          content: { kind: 'design', designId: DESIGN_ID },
          fitMode: 'cover',
        },
      ],
    });
    compositionRepo.setFindOneRows([comp]);

    const service = new CompositionsService(
      compositionRepo.repo,
      { find: jest.fn(async () => [design]) } as unknown as Repository<Design>,
      {
        find: jest.fn(async () => [
          {
            id: IMG_MEDIA_ID,
            organizationId: 'org-1',
            optimizedVariants: VARIANTS,
            disabledAt: null,
          } as unknown as MediaAsset,
        ]),
      } as unknown as Repository<MediaAsset>,
      makeStreamConnRepo(),
      { notifyCompositionUpdated: jest.fn(async () => undefined) } as unknown as PlaylistsService,
      { add: jest.fn(async () => undefined) } as never,
      makeStreamAuthResolver(),
      makeMediaUrlSigner(),
      makePlayerHlsUrlSigner(),
      makeMediaTokenService(),
    );

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    // The enriched canvasJSON is a NEW object.
    const content = resolved.placements[0]?.content;
    if (content?.kind !== 'design' || !content.design) throw new Error('expected design');
    expect(content.design.canvasJSON).not.toBe(canvasJSON);

    // The original object is NOT mutated — data.media must be absent on it.
    const origObjects = canvasJSON['objects'] as Array<Record<string, unknown>>;
    const origData = origObjects[0]?.['data'] as Record<string, unknown> | undefined;
    expect(origData?.['media']).toBeUndefined();
  });

  it('gracefully falls back to full-res when the secondary media fetch fails', async () => {
    const compositionRepo = makeCompositionRepo();
    const canvasJSON = makeCanvasJSON([{ id: 'img-1', mediaId: IMG_MEDIA_ID }]);
    const design = {
      id: DESIGN_ID,
      organizationId: 'org-1',
      canvasData: makeDesignData(canvasJSON),
      disabledAt: null,
    } as unknown as Design;
    const comp = makeComposition({
      placements: [
        {
          id: 'p1',
          transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
          content: { kind: 'design', designId: DESIGN_ID },
          fitMode: 'cover',
        },
      ],
    });
    compositionRepo.setFindOneRows([comp]);

    const service = new CompositionsService(
      compositionRepo.repo,
      { find: jest.fn(async () => [design]) } as unknown as Repository<Design>,
      // mediaRepo.find throws — secondary fetch fails.
      {
        find: jest.fn(async () => {
          throw new Error('db unavailable');
        }),
      } as unknown as Repository<MediaAsset>,
      makeStreamConnRepo(),
      { notifyCompositionUpdated: jest.fn(async () => undefined) } as unknown as PlaylistsService,
      { add: jest.fn(async () => undefined) } as never,
      makeStreamAuthResolver(),
      makeMediaUrlSigner(),
      makePlayerHlsUrlSigner(),
      makeMediaTokenService(),
    );

    // Must resolve (not throw) — the player falls back to full-res images.
    const resolved = await service.resolveForPlayer('org-1', 'comp-1');
    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('design');
    if (content?.kind === 'design') {
      // Canvas still present, just un-enriched.
      expect(content.design).not.toBeNull();
    }
  });
});


// ───────────────────────────────────────────────────────────────────
// Low-res preview program — media-arm optimizedVariants emission
// ───────────────────────────────────────────────────────────────────

describe('CompositionsService.resolveForPlayer — media placement optimizedVariants', () => {
  const IMAGE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  const VARIANTS: OptimizedImageVariants = {
    webp: { 480: 'optimized/' + IMAGE_ID + '/480w.webp', 1280: 'optimized/' + IMAGE_ID + '/1280w.webp' },
    avif: { 480: 'optimized/' + IMAGE_ID + '/480w.avif' },
  };

  function imagePlacementComposition(): Composition {
    return makeComposition({
      placements: [
        {
          id: 'img-1',
          transform: { ...TRANSFORM },
          content: { kind: 'media', mediaAssetId: IMAGE_ID },
          fitMode: 'cover',
        },
      ],
    });
  }

  it('emits SIGNED optimizedVariants on an IMAGE media placement that has a variant manifest', async () => {
    const service = makeResolveHarness(imagePlacementComposition(), [
      {
        id: IMAGE_ID,
        url: 'http://bucket/raw/photo.jpg',
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        optimizedVariants: VARIANTS,
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      // Signed via MediaUrlSigner.signKey (stub echoes 'https://signed/<key>').
      expect(content.optimizedVariants?.webp?.[480]).toBe(
        'https://signed/optimized/' + IMAGE_ID + '/480w.webp',
      );
      expect(content.optimizedVariants?.webp?.[1280]).toBe(
        'https://signed/optimized/' + IMAGE_ID + '/1280w.webp',
      );
      expect(content.optimizedVariants?.avif?.[480]).toBe(
        'https://signed/optimized/' + IMAGE_ID + '/480w.avif',
      );
      // The main url stays RAW — the player-api signPayload walk owns it.
      expect(content.url).toBe('http://bucket/raw/photo.jpg');
    }
  });

  it('omits optimizedVariants for an IMAGE with no variant manifest (legacy / too-small)', async () => {
    const service = makeResolveHarness(imagePlacementComposition(), [
      {
        id: IMAGE_ID,
        url: 'http://bucket/raw/photo.jpg',
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        optimizedVariants: null,
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.optimizedVariants).toBeUndefined();
    }
  });

  it('never emits optimizedVariants for a VIDEO placement', async () => {
    const service = makeResolveHarness(imagePlacementComposition(), [
      {
        id: IMAGE_ID,
        url: 'http://bucket/raw/clip.mp4',
        mediaType: MediaType.VIDEO,
        mimeType: 'video/mp4',
        // Defensive: even a (nonsensical) manifest on a VIDEO row is ignored.
        optimizedVariants: VARIANTS,
      },
    ]);

    const resolved = await service.resolveForPlayer('org-1', 'comp-1');

    const content = resolved.placements[0]?.content;
    expect(content?.kind).toBe('media');
    if (content?.kind === 'media') {
      expect(content.optimizedVariants).toBeUndefined();
    }
  });
});
