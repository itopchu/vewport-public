import { ConflictException, InternalServerErrorException } from '@nestjs/common';
import { CompositionStatus, type AgentPublicationAutoWrapAdmission } from '@vewport/shared-types';
import type { EntityManager } from 'typeorm';
import { Design } from '../../designs/entities/design.entity';
import { CompositionsService } from '../compositions.service';
import { Composition } from '../entities/composition.entity';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const DESIGN = '33333333-3333-4333-8333-333333333333';
const WRAPPER = '44444444-4444-4444-8444-444444444444';
const FRESH = '55555555-5555-4555-8555-555555555555';
const OTHER_ORG = '66666666-6666-4666-8666-666666666666';
const FOREIGN = '00000000-0000-4000-8000-000000000001';
const AUDIO = '77777777-7777-4777-8777-777777777777';

function copy(row: Composition): Composition {
  return Object.assign(new Composition(), JSON.parse(JSON.stringify(row)) as Partial<Composition>);
}

function canonical(): Composition {
  return Object.assign(new Composition(), {
    id: WRAPPER, organizationId: ORG, createdById: USER, lastEditedById: USER,
    name: 'Existing design wrapper', description: null, status: CompositionStatus.PUBLISHED,
    isAuto: true, isSample: false, canvasW: 640, canvasH: 360, backgroundColor: null,
    audioTrack: null, thumbnailUrl: null, currentVersion: 1,
    placements: [{ id: WRAPPER, transform: { x: 0, y: 0, w: 640, h: 360, zIndex: 0 },
      content: { kind: 'design', designId: DESIGN }, fitMode: 'contain', opacity: 1 }],
  });
}

/** Lookup-only fixture: follows actual query predicates, never wrapper admission rules. */
class WrapperQuery {
  readonly clauses: string[] = [];
  readonly params: Record<string, unknown> = {};
  order: [string, string] | null = null;
  lock: string | null = null;
  constructor(private readonly rows: Composition[], private readonly trace: string[]) {}
  where(clause: string, params: Record<string, unknown> = {}): this {
    this.clauses.push(clause); Object.assign(this.params, params); return this;
  }
  andWhere(clause: string, params: Record<string, unknown> = {}): this { return this.where(clause, params); }
  orderBy(column: string, direction: string): this { this.order = [column, direction]; return this; }
  setLock(mode: string): this { this.lock = mode; this.trace.push('lock:' + mode); return this; }
  async getOne(): Promise<Composition | null> {
    this.trace.push('select-wrapper');
    const rows = this.rows.filter(row => {
      if (this.clauses.includes('c.organizationId = :orgId') && row.organizationId !== this.params.orgId) return false;
      if (this.clauses.includes('c.isAuto = true') && !row.isAuto) return false;
      if (this.clauses.includes('jsonb_array_length(c.placements) = 1') && row.placements.length !== 1) return false;
      if (this.clauses.includes('c.placements @> CAST(:probe AS jsonb)')) {
        if (typeof this.params.probe !== 'string') throw new Error('Missing bounded design probe');
        const probe: unknown = JSON.parse(this.params.probe);
        if (!Array.isArray(probe) || probe.length !== 1) throw new Error('Invalid design probe');
        const item: unknown = probe[0];
        if (!item || typeof item !== 'object' || !('content' in item)) throw new Error('Invalid design probe');
        const content = item.content;
        if (!content || typeof content !== 'object' || !('designId' in content)) throw new Error('Invalid design probe');
        if (!row.placements.some(placement => placement.content.kind === 'design' && placement.content.designId === content.designId)) return false;
      }
      return true;
    });
    if (this.order) rows.sort((left, right) => left.id.localeCompare(right.id));
    return rows[0] ? copy(rows[0]) : null;
  }
}

function fixture(rows: Composition[] = [canonical()]) {
  const design = Object.assign(new Design(), { id: DESIGN, organizationId: ORG, createdById: USER,
    name: 'Reviewed design', width: 640, height: 360, disabledAt: null });
  const stored = rows.map(copy), trace: string[] = [], builders: WrapperQuery[] = [];
  const createQueryBuilder = jest.fn((_alias: string) => {
    const builder = new WrapperQuery(stored, trace); builders.push(builder); return builder;
  });
  const findOne = jest.fn(async ({ where }: { where: Partial<Pick<Composition, 'id' | 'organizationId' | 'isAuto'>> }) => {
    const row = stored.find(candidate => Object.entries(where).every(([key, value]) =>
      (candidate as unknown as Record<string, unknown>)[key] === value));
    return row ? copy(row) : null;
  });
  const create = jest.fn((value: Partial<Composition>) => Object.assign(new Composition(), value));
  const save = jest.fn(async (value: Composition) => {
    const saved = Object.assign(new Composition(), value, { id: FRESH, audioTrack: value.audioTrack ?? null });
    stored.push(copy(saved)); trace.push('save-wrapper'); return copy(saved);
  });
  const query = jest.fn(async (_sql: string, _parameters: unknown[]): Promise<unknown[]> => { trace.push('sync-reference'); return []; });
  const transaction = jest.fn(async <T>(work: (manager: EntityManager) => Promise<T>): Promise<T> => work(manager));
  const repository = { createQueryBuilder, findOne, create, save, manager: { transaction } };
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (target: unknown) => {
    if (target !== Composition) throw new Error('Unexpected publication repository'); return repository;
  }, query } as unknown as EntityManager;
  const service = Object.create(CompositionsService.prototype) as CompositionsService;
  Object.defineProperties(service, { compositionRepo: { value: repository }, logger: { value: { log: jest.fn(), error: jest.fn() } } });
  return { service, design, manager, stored, trace, builders, createQueryBuilder, findOne, create, save, query, transaction };
}

const defects: ReadonlyArray<readonly [string, (wrapper: Composition) => void]> = [
  ['opacity', wrapper => { wrapper.placements[0].opacity = 0.5; }],
  ['transform', wrapper => { wrapper.placements[0].transform.x = 1; }],
  ['rotation', wrapper => { wrapper.placements[0].transform.rotation = 0; }],
  ['dimensions', wrapper => { wrapper.canvasW = 641; }],
  ['background', wrapper => { wrapper.backgroundColor = 'transparent'; }],
  ['audio', wrapper => { wrapper.audioTrack = { mediaAssetId: AUDIO, volume: 1, loop: true }; }],
];

describe('Reviewed publication canonical design wrapper admission', () => {
  it('prepares a scoped, deterministically locked canonical candidate and reuses exactly that identity', async () => {
    const foreign = canonical(); foreign.id = FOREIGN; foreign.organizationId = OTHER_ORG;
    const f = fixture([foreign, canonical()]);
    const admission = await f.service.prepareAutoDesignPublication(f.design, f.manager);
    expect(admission).toEqual({ expectedCompositionId: WRAPPER });
    expect(f.builders[0].params).toEqual({ orgId: ORG, probe: JSON.stringify([{ content: { kind: 'design', designId: DESIGN } }]) });
    expect(f.builders[0].order).toEqual(['c.id', 'ASC']); expect(f.builders[0].lock).toBe('pessimistic_write');
    expect(f.trace).toEqual(['lock:pessimistic_write', 'select-wrapper']);
    const reused = await f.service.findOrCreateAutoForDesign(f.design, f.manager, admission);
    expect(reused.id).toBe(WRAPPER);
    expect(f.findOne).toHaveBeenCalledWith({ where: { id: WRAPPER, organizationId: ORG, isAuto: true } });
    expect(f.createQueryBuilder).toHaveBeenCalledTimes(1); expect(f.save).not.toHaveBeenCalled(); expect(f.query).not.toHaveBeenCalled();
  });

  it.each(defects)('refuses an existing wrapper with changed %s during preparation and exact-ID reuse', async (_name, mutate) => {
    const changed = canonical(); mutate(changed); const f = fixture([changed]);
    await expect(f.service.prepareAutoDesignPublication(f.design, f.manager)).rejects.toBeInstanceOf(ConflictException);
    await expect(f.service.findOrCreateAutoForDesign(f.design, f.manager, { expectedCompositionId: WRAPPER })).rejects.toBeInstanceOf(ConflictException);
    expect(f.save).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled(); expect(f.query).not.toHaveBeenCalled();
    expect(f.stored).toEqual([changed]);
  });

  it('creates a fresh canonical wrapper for explicit null admission without looking up an unlocked shared candidate', async () => {
    const foreign = canonical(); foreign.id = FOREIGN; foreign.organizationId = OTHER_ORG;
    const altered = canonical(); altered.placements[0].opacity = 0.5;
    const f = fixture([foreign, altered]);
    const saved = await f.service.findOrCreateAutoForDesign(f.design, f.manager, { expectedCompositionId: null });
    expect(saved).toMatchObject({ id: FRESH, organizationId: ORG, createdById: USER, isAuto: true,
      status: CompositionStatus.PUBLISHED, canvasW: 640, canvasH: 360, backgroundColor: null, audioTrack: null,
      placements: [{ transform: { x: 0, y: 0, w: 640, h: 360, zIndex: 0 }, content: { kind: 'design', designId: DESIGN }, fitMode: 'contain', opacity: 1 }] });
    expect(f.findOne).not.toHaveBeenCalled(); expect(f.createQueryBuilder).not.toHaveBeenCalled(); expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.query).toHaveBeenCalledTimes(3);
    expect(f.query).toHaveBeenLastCalledWith(expect.stringContaining('INSERT INTO "composition_design_refs"'), [FRESH, DESIGN]);
    expect(f.trace).toEqual(['save-wrapper', 'sync-reference', 'sync-reference', 'sync-reference']);
    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.stored.find(row => row.id === WRAPPER)?.placements[0].opacity).toBe(0.5);
  });

  it('returns null admission when no own candidate exists, without selecting another tenant wrapper', async () => {
    const foreign = canonical(); foreign.organizationId = OTHER_ORG;
    const f = fixture([foreign]);
    await expect(f.service.prepareAutoDesignPublication(f.design, f.manager)).resolves.toEqual({ expectedCompositionId: null });
    expect(f.save).not.toHaveBeenCalled();
  });

  it('refuses a missing or foreign exact expected identity instead of falling back to another shared wrapper', async () => {
    for (const rows of [[], [Object.assign(canonical(), { organizationId: OTHER_ORG })]]) {
      const f = fixture(rows);
      await expect(f.service.findOrCreateAutoForDesign(f.design, f.manager, { expectedCompositionId: WRAPPER })).rejects.toBeInstanceOf(ConflictException);
      expect(f.findOne).toHaveBeenCalledWith({ where: { id: WRAPPER, organizationId: ORG, isAuto: true } });
      expect(f.createQueryBuilder).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled(); expect(f.save).not.toHaveBeenCalled();
    }
  });

  it('preserves legacy reuse without imposing new canonical admission on explicitly unreviewed calls', async () => {
    const changed = canonical(); changed.placements[0].opacity = 0.5; changed.audioTrack = { mediaAssetId: AUDIO, volume: 1, loop: true };
    const f = fixture([changed]);
    const legacy = await f.service.findOrCreateAutoForDesign(f.design);
    expect(legacy).toEqual(changed); expect(f.builders[0].lock).toBeNull();
    expect(f.findOne).not.toHaveBeenCalled(); expect(f.save).not.toHaveBeenCalled();
  });

  it('requires the supplied active transaction for both preparation and reviewed wrapping', async () => {
    const f = fixture(), inactive = { queryRunner: { isTransactionActive: false } } as unknown as EntityManager;
    const admission: AgentPublicationAutoWrapAdmission = { expectedCompositionId: WRAPPER };
    await expect(f.service.prepareAutoDesignPublication(f.design, inactive)).rejects.toBeInstanceOf(InternalServerErrorException);
    await expect(f.service.findOrCreateAutoForDesign(f.design, undefined, admission)).rejects.toBeInstanceOf(InternalServerErrorException);
    await expect(f.service.findOrCreateAutoForDesign(f.design, inactive, admission)).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(f.createQueryBuilder).not.toHaveBeenCalled(); expect(f.findOne).not.toHaveBeenCalled(); expect(f.save).not.toHaveBeenCalled();
  });
});
