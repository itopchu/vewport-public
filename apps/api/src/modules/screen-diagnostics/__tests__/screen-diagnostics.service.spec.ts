import 'reflect-metadata';
import { InternalServerErrorException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { ScreenDiagnosticKind } from '@vewport/shared-types';
import { ScreenDiagnosticsService } from '../screen-diagnostics.service';
import type { ScreenDiagnostic } from '../entities/screen-diagnostic.entity';
import type { CreateScreenDiagnosticDto } from '../dto/create-screen-diagnostic.dto';

/**
 * The service touches only `create`, `save`, `find`, and a delete query
 * builder — so the fake repository implements exactly those call sites.
 */
interface FakeRepoState {
  saved: ScreenDiagnostic[];
  /** Rows returned by the next `find()` call, in declared order. */
  findQueue: ScreenDiagnostic[][];
  findArgs: Array<Record<string, unknown>>;
  deleteWhere: Record<string, unknown>;
  deletedAffected: number;
}

function makeRow(overrides: Partial<ScreenDiagnostic> = {}): ScreenDiagnostic {
  return {
    id: overrides.id ?? 'diag-' + Math.random().toString(36).slice(2),
    organizationId: overrides.organizationId ?? 'org-1',
    screenId: overrides.screenId ?? 'screen-1',
    kind: overrides.kind ?? ScreenDiagnosticKind.UNKNOWN,
    message: overrides.message ?? 'boom',
    stack: overrides.stack ?? null,
    payloadHash: overrides.payloadHash ?? null,
    userAgent: overrides.userAgent ?? null,
    recovered: overrides.recovered ?? false,
    createdAt: overrides.createdAt ?? new Date(),
  } as ScreenDiagnostic;
}

/** Chainable subset of TypeORM's delete query builder used by the service. */
interface FakeDeleteQb {
  delete(): FakeDeleteQb;
  from(): FakeDeleteQb;
  where(clause: string, params?: Record<string, unknown>): FakeDeleteQb;
  andWhere(clause: string, params?: Record<string, unknown>): FakeDeleteQb;
  execute(): Promise<{ affected: number; raw: unknown[] }>;
}

function makeRepo(state: FakeRepoState): Repository<ScreenDiagnostic> {
  // The service only calls a handful of repo/query-builder methods. The
  // fakes are built as plain objects and double-cast — TypeORM's real
  // method overloads are too rich to satisfy with a typed partial.
  const deleteQb: FakeDeleteQb = {
    delete(): FakeDeleteQb {
      return deleteQb;
    },
    from(): FakeDeleteQb {
      return deleteQb;
    },
    where(_clause: string, params?: Record<string, unknown>): FakeDeleteQb {
      if (params) Object.assign(state.deleteWhere, params);
      return deleteQb;
    },
    andWhere(
      _clause: string,
      params?: Record<string, unknown>,
    ): FakeDeleteQb {
      if (params) Object.assign(state.deleteWhere, params);
      return deleteQb;
    },
    async execute(): Promise<{ affected: number; raw: unknown[] }> {
      return { affected: state.deletedAffected, raw: [] };
    },
  };

  const repo = {
    create(input: unknown): ScreenDiagnostic {
      return makeRow(input as Partial<ScreenDiagnostic>);
    },
    async save(row: unknown): Promise<ScreenDiagnostic> {
      const saved = row as ScreenDiagnostic;
      state.saved.push(saved);
      return saved;
    },
    async find(args: Record<string, unknown>): Promise<ScreenDiagnostic[]> {
      state.findArgs.push(args);
      return state.findQueue.shift() ?? [];
    },
    createQueryBuilder(): FakeDeleteQb {
      return deleteQb;
    },
  };
  return repo as unknown as Repository<ScreenDiagnostic>;
}

const baseDto: CreateScreenDiagnosticDto = {
  kind: ScreenDiagnosticKind.ASSET_DECODE,
  message: 'image load failed',
  ts: '2026-05-21T18:30:00.000Z',
};

describe('ScreenDiagnosticsService', () => {
  it('record() persists a row stamped with the token-bound org + screen', async () => {
    const state: FakeRepoState = {
      saved: [],
      // prune boundary lookup -> fewer than 50 rows -> empty
      findQueue: [[]],
      findArgs: [],
      deleteWhere: {},
      deletedAffected: 0,
    };
    const svc = new ScreenDiagnosticsService(makeRepo(state));

    const saved = await svc.record('org-9', 'screen-9', baseDto);

    expect(state.saved).toHaveLength(1);
    expect(saved.organizationId).toBe('org-9');
    expect(saved.screenId).toBe('screen-9');
    expect(saved.kind).toBe(ScreenDiagnosticKind.ASSET_DECODE);
    expect(saved.recovered).toBe(false);
  });

  it('record() honours the recovered flag', async () => {
    const state: FakeRepoState = {
      saved: [],
      findQueue: [[]],
      findArgs: [],
      deleteWhere: {},
      deletedAffected: 0,
    };
    const svc = new ScreenDiagnosticsService(makeRepo(state));

    const saved = await svc.record('org-1', 'screen-1', {
      ...baseDto,
      kind: ScreenDiagnosticKind.NETWORK,
      recovered: true,
    });

    expect(saved.recovered).toBe(true);
  });

  it('record() prunes rows older than the 50th-newest when the trail is full', async () => {
    const cutoff = new Date('2026-05-20T00:00:00.000Z');
    const state: FakeRepoState = {
      saved: [],
      // boundary lookup returns the 50th-newest row's createdAt
      findQueue: [[makeRow({ createdAt: cutoff })]],
      findArgs: [],
      deleteWhere: {},
      deletedAffected: 3,
    };
    const svc = new ScreenDiagnosticsService(makeRepo(state));

    await svc.record('org-1', 'screen-1', baseDto);

    // The boundary query skipped 49 rows to find the keep-cutoff.
    expect(state.findArgs[0]?.skip).toBe(49);
    // The delete used that cutoff + the screen id.
    expect(state.deleteWhere.cutoff).toBe(cutoff);
    expect(state.deleteWhere.screenId).toBe('screen-1');
  });

  it('record() does not throw when the prune query fails (best-effort)', async () => {
    const state: FakeRepoState = {
      saved: [],
      findQueue: [], // find() returns [] then prune proceeds...
      findArgs: [],
      deleteWhere: {},
      deletedAffected: 0,
    };
    const repo = makeRepo(state);
    // Force the boundary lookup to reject.
    (repo.find as unknown) = async (): Promise<ScreenDiagnostic[]> => {
      throw new Error('db down');
    };
    const svc = new ScreenDiagnosticsService(repo);

    // Insert still succeeds; prune failure is swallowed.
    await expect(svc.record('org-1', 'screen-1', baseDto)).resolves.toBeDefined();
    expect(state.saved).toHaveLength(1);
  });

  it('record() throws InternalServerError when the insert fails', async () => {
    const state: FakeRepoState = {
      saved: [],
      findQueue: [[]],
      findArgs: [],
      deleteWhere: {},
      deletedAffected: 0,
    };
    const repo = makeRepo(state);
    (repo.save as unknown) = async (): Promise<ScreenDiagnostic> => {
      throw new Error('insert failed');
    };
    const svc = new ScreenDiagnosticsService(repo);

    await expect(svc.record('org-1', 'screen-1', baseDto)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });

  it('listForScreen() filters by org + screen, newest first, capped at 20', async () => {
    const rows = [makeRow(), makeRow()];
    const state: FakeRepoState = {
      saved: [],
      findQueue: [rows],
      findArgs: [],
      deleteWhere: {},
      deletedAffected: 0,
    };
    const svc = new ScreenDiagnosticsService(makeRepo(state));

    const result = await svc.listForScreen('org-2', 'screen-2');

    expect(result).toBe(rows);
    const args = state.findArgs[0];
    expect(args?.where).toEqual({ organizationId: 'org-2', screenId: 'screen-2' });
    expect(args?.order).toEqual({ createdAt: 'DESC' });
    expect(args?.take).toBe(20);
  });
});
