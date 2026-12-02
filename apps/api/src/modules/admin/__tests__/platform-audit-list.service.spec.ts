import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { PlatformAuditAction } from '@vewport/shared-types';
import { PlatformAuditService } from '../platform-audit.service';
import type { PlatformAuditLogEntry } from '../entities/platform-audit-log.entity';

/**
 * Verifies the SUPER_ADMIN audit-log READ path: `PlatformAuditService.list`
 * returns wire-shaped rows newest-first, honours the action / actorEmail
 * filters, and keyset-paginates with an opaque cursor.
 *
 * The repository is stubbed with a minimal in-memory QueryBuilder that
 * captures the `where`/`take`/`order` calls the service makes and applies
 * them against an in-memory row set — no live Postgres.
 */

interface CapturedWhere {
  sql: string;
  params: Record<string, unknown>;
}

interface QbState {
  wheres: CapturedWhere[];
  take: number;
}

/**
 * Explicit shape of the stub QueryBuilder. Annotating `qb` with this type
 * breaks the self-referential inference cycle (chained methods return the
 * builder itself) that TypeScript cannot resolve on its own.
 */
interface MockQueryBuilder {
  orderBy: jest.Mock<MockQueryBuilder, []>;
  addOrderBy: jest.Mock<MockQueryBuilder, []>;
  take: jest.Mock<MockQueryBuilder, [number]>;
  andWhere: jest.Mock<MockQueryBuilder, [string, Record<string, unknown>]>;
  getMany: jest.Mock<Promise<PlatformAuditLogEntry[]>, []>;
}

function makeRow(partial: Partial<PlatformAuditLogEntry>): PlatformAuditLogEntry {
  return {
    id: 'row',
    actorUserId: 'admin-1',
    actorEmail: 'fixture-account-3@example.invalid',
    action: PlatformAuditAction.EDIT_PLAN_LIMITS,
    targetType: 'platform',
    targetId: 'starter',
    metadata: null,
    ip: '203.0.113.7',
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    ...partial,
  } as PlatformAuditLogEntry;
}

/**
 * Build a stub repo whose createQueryBuilder applies the captured filters
 * to `rows`, sorts created_at DESC / id DESC, and slices to `take`.
 */
function makeAuditRepo(rows: PlatformAuditLogEntry[]): {
  repo: { createQueryBuilder: jest.Mock };
  lastState: () => QbState;
} {
  let state: QbState = { wheres: [], take: Number.MAX_SAFE_INTEGER };

  const createQueryBuilder = jest.fn(() => {
    state = { wheres: [], take: Number.MAX_SAFE_INTEGER };
    const qb: MockQueryBuilder = {
      orderBy: jest.fn(() => qb),
      addOrderBy: jest.fn(() => qb),
      take: jest.fn((n: number) => {
        state.take = n;
        return qb;
      }),
      andWhere: jest.fn((sql: string, params: Record<string, unknown>) => {
        state.wheres.push({ sql, params });
        return qb;
      }),
      getMany: jest.fn(async (): Promise<PlatformAuditLogEntry[]> => {
        let result = [...rows];
        for (const w of state.wheres) {
          if (w.sql.includes('a.action =')) {
            result = result.filter((r) => r.action === w.params.action);
          } else if (w.sql.includes('LOWER(a.actorEmail) LIKE')) {
            // Unescape the LIKE term back to a plain substring for the
            // in-memory match (the real DB does this via ESCAPE).
            const raw = String(w.params.actorEmail)
              .replace(/^%|%$/g, '')
              .replace(/\\([\\%_])/g, '$1');
            result = result.filter((r) =>
              r.actorEmail.toLowerCase().includes(raw),
            );
          } else if (w.sql.includes('a.createdAt <')) {
            const cCreatedAt = String(w.params.cCreatedAt);
            const cId = String(w.params.cId);
            result = result.filter((r) => {
              const c = r.createdAt.toISOString();
              return c < cCreatedAt || (c === cCreatedAt && r.id < cId);
            });
          }
        }
        result.sort((a, b) => {
          const ca = a.createdAt.toISOString();
          const cb = b.createdAt.toISOString();
          if (ca !== cb) return cb < ca ? -1 : 1;
          return b.id < a.id ? -1 : 1;
        });
        return result.slice(0, state.take);
      }),
    };
    return qb;
  });

  return { repo: { createQueryBuilder }, lastState: () => state };
}

function buildService(rows: PlatformAuditLogEntry[]): PlatformAuditService {
  const { repo } = makeAuditRepo(rows);
  return new PlatformAuditService(
    repo as unknown as ConstructorParameters<typeof PlatformAuditService>[0],
  );
}

describe('PlatformAuditService.list', () => {
  it('returns rows newest-first as wire entries (createdAt ISO string)', async () => {
    const svc = buildService([
      makeRow({ id: 'a', createdAt: new Date('2026-06-01T00:00:00.000Z') }),
      makeRow({ id: 'b', createdAt: new Date('2026-06-03T00:00:00.000Z') }),
      makeRow({ id: 'c', createdAt: new Date('2026-06-02T00:00:00.000Z') }),
    ]);

    const page = await svc.list({});

    expect(page.data.map((r) => r.id)).toEqual(['b', 'c', 'a']);
    expect(page.nextCursor).toBeNull();
    // Wire shape: createdAt is a string, not a Date.
    expect(typeof page.data[0]!.createdAt).toBe('string');
    expect(page.data[0]!.createdAt).toBe('2026-06-03T00:00:00.000Z');
  });

  it('filters by action', async () => {
    const svc = buildService([
      makeRow({ id: 'grant', action: PlatformAuditAction.GRANT_SUPER_ADMIN }),
      makeRow({ id: 'limits', action: PlatformAuditAction.EDIT_PLAN_LIMITS }),
      makeRow({ id: 'revoke', action: PlatformAuditAction.REVOKE_SUPER_ADMIN }),
    ]);

    const page = await svc.list({ action: PlatformAuditAction.GRANT_SUPER_ADMIN });

    expect(page.data).toHaveLength(1);
    expect(page.data[0]!.id).toBe('grant');
  });

  it('filters by actorEmail substring (case-insensitive)', async () => {
    const svc = buildService([
      makeRow({ id: 'a', actorEmail: 'fixture-account-14@example.invalid' }),
      makeRow({ id: 'b', actorEmail: 'bob@other.com' }),
    ]);

    const page = await svc.list({ actorEmail: 'ALICE' });

    expect(page.data.map((r) => r.id)).toEqual(['a']);
  });

  it('keyset-paginates with an opaque cursor across pages', async () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      makeRow({
        id: 'r' + i,
        // Descending timestamps so r4 is newest.
        createdAt: new Date(Date.UTC(2026, 5, 1 + i)),
      }),
    );
    const svc = buildService(rows);

    const first = await svc.list({ limit: 2 });
    expect(first.data.map((r) => r.id)).toEqual(['r4', 'r3']);
    expect(first.nextCursor).not.toBeNull();

    const second = await svc.list({ limit: 2, cursor: first.nextCursor! });
    expect(second.data.map((r) => r.id)).toEqual(['r2', 'r1']);
    expect(second.nextCursor).not.toBeNull();

    const third = await svc.list({ limit: 2, cursor: second.nextCursor! });
    expect(third.data.map((r) => r.id)).toEqual(['r0']);
    expect(third.nextCursor).toBeNull();
  });

  it('rejects a malformed cursor with a 400', async () => {
    const svc = buildService([makeRow({ id: 'a' })]);
    await expect(svc.list({ cursor: 'not-a-real-cursor' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
