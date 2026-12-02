import 'reflect-metadata';
import { AuditAction } from '@vewport/shared-types';
import { PaginationDto } from '../../../common/dto/pagination.dto';
import { AuditLogService } from '../audit-log.service';
import type { AuditLogEntry } from '../entities/audit-log-entry.entity';
import type { RecordAuditParams } from '../audit-log.service';

/**
 * Unit tests for {@link AuditLogService}.
 *
 * Two behaviours under test:
 *  - `record` persists a row and, crucially, NEVER throws — an
 *    audit-write failure must not break the business operation it
 *    records (best-effort contract).
 *  - `list` is org-scoped, paginated, and newest-first.
 *
 * The TypeORM repository is stubbed; no live Postgres.
 */

interface AuditStore {
  rows: AuditLogEntry[];
  /** When true, `save` rejects — exercises the swallow path. */
  failSave: boolean;
}

function makeRepo(store: AuditStore) {
  return {
    create: jest.fn((input: Partial<AuditLogEntry>): AuditLogEntry => {
      return {
        id: 'will-be-set-on-save',
        organizationId: '',
        actorUserId: null,
        actorLabel: '',
        action: AuditAction.MEMBER_INVITED,
        targetType: 'member',
        targetId: null,
        targetLabel: '',
        metadata: null,
        createdAt: new Date(),
        ...input,
      } as unknown as AuditLogEntry;
    }),
    save: jest.fn(async (entity: AuditLogEntry): Promise<AuditLogEntry> => {
      if (store.failSave) {
        throw new Error('simulated DB write failure');
      }
      if (!entity.id || entity.id === 'will-be-set-on-save') {
        entity.id = 'audit-' + (store.rows.length + 1);
      }
      if (!entity.createdAt) {
        entity.createdAt = new Date();
      }
      store.rows.push(entity);
      return entity;
    }),
    findAndCount: jest.fn(
      async (args: {
        where: { organizationId: string };
        order?: Record<string, 'ASC' | 'DESC'>;
        skip?: number;
        take?: number;
      }): Promise<[AuditLogEntry[], number]> => {
        let rows = store.rows.filter(
          (r) => r.organizationId === args.where.organizationId,
        );
        if (args.order?.createdAt === 'DESC') {
          rows = [...rows].sort(
            (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
          );
        }
        const total = rows.length;
        const skip = args.skip ?? 0;
        const take = args.take ?? rows.length;
        return [rows.slice(skip, skip + take), total];
      },
    ),
  };
}

function buildService(initial: AuditLogEntry[] = []) {
  const store: AuditStore = { rows: [...initial], failSave: false };
  const repo = makeRepo(store);
  const svc = new AuditLogService(
    repo as unknown as ConstructorParameters<typeof AuditLogService>[0],
  );
  return { svc, repo, store };
}

function makePagination(page = 1, pageSize = 20): PaginationDto {
  const dto = new PaginationDto();
  dto.page = page;
  dto.pageSize = pageSize;
  return dto;
}

const BASE_PARAMS: RecordAuditParams = {
  organizationId: 'org-1',
  actorUserId: 'user-1',
  actorLabel: 'Jane Doe',
  action: AuditAction.MEMBER_INVITED,
  targetType: 'member',
  targetId: 'membership-1',
  targetLabel: 'newhire@example.com',
  metadata: { invitedEmail: 'newhire@example.com', invitedRole: 'editor' },
};

function makeEntry(overrides: Partial<AuditLogEntry> = {}): AuditLogEntry {
  return {
    id: overrides.id ?? 'audit-x',
    organizationId: overrides.organizationId ?? 'org-1',
    actorUserId: overrides.actorUserId ?? 'user-1',
    actorLabel: overrides.actorLabel ?? 'Jane Doe',
    action: overrides.action ?? AuditAction.MEMBER_INVITED,
    targetType: overrides.targetType ?? 'member',
    targetId: overrides.targetId ?? 'membership-1',
    targetLabel: overrides.targetLabel ?? 'newhire@example.com',
    metadata: overrides.metadata ?? null,
    createdAt: overrides.createdAt ?? new Date(),
  } as AuditLogEntry;
}

describe('AuditLogService.record', () => {
  it('persists a row and returns true on success', async () => {
    const { svc, store } = buildService();

    const ok = await svc.record(BASE_PARAMS);

    expect(ok).toBe(true);
    expect(store.rows).toHaveLength(1);
    const saved = store.rows[0]!;
    expect(saved.organizationId).toBe('org-1');
    expect(saved.actorUserId).toBe('user-1');
    expect(saved.actorLabel).toBe('Jane Doe');
    expect(saved.action).toBe(AuditAction.MEMBER_INVITED);
    expect(saved.targetType).toBe('member');
    expect(saved.targetLabel).toBe('newhire@example.com');
    expect(saved.metadata).toEqual({
      invitedEmail: 'newhire@example.com',
      invitedRole: 'editor',
    });
  });

  it('accepts a null actor (system action) and a null target id', async () => {
    const { svc, store } = buildService();

    const ok = await svc.record({
      ...BASE_PARAMS,
      actorUserId: null,
      actorLabel: 'System',
      targetId: null,
    });

    expect(ok).toBe(true);
    expect(store.rows[0]!.actorUserId).toBeNull();
    expect(store.rows[0]!.targetId).toBeNull();
  });

  it('normalises an omitted metadata field to null', async () => {
    const { svc, store } = buildService();
    const { metadata: _omit, ...withoutMetadata } = BASE_PARAMS;
    void _omit;

    await svc.record(withoutMetadata);

    expect(store.rows[0]!.metadata).toBeNull();
  });

  it('SWALLOWS a persistence failure — returns false and never throws', async () => {
    const { svc, store } = buildService();
    store.failSave = true;

    // The whole point of the best-effort contract: a broken audit
    // write must not bubble into the caller's path.
    await expect(svc.record(BASE_PARAMS)).resolves.toBe(false);
    expect(store.rows).toHaveLength(0);
  });
});

describe('AuditLogService.list', () => {
  it('returns only rows for the requested org (tenant isolation)', async () => {
    const { svc } = buildService([
      makeEntry({ id: 'a1', organizationId: 'org-1' }),
      makeEntry({ id: 'a2', organizationId: 'org-2' }),
      makeEntry({ id: 'a3', organizationId: 'org-1' }),
    ]);

    const result = await svc.list('org-1', makePagination());

    expect(result.data.map((r) => r.id).sort()).toEqual(['a1', 'a3']);
    expect(result.meta.total).toBe(2);
    expect(result.data.every((r) => r.organizationId === 'org-1')).toBe(true);
  });

  it('orders newest-first and paginates', async () => {
    const { svc } = buildService([
      makeEntry({ id: 'old', createdAt: new Date('2026-05-01T00:00:00Z') }),
      makeEntry({ id: 'new', createdAt: new Date('2026-05-20T00:00:00Z') }),
      makeEntry({ id: 'mid', createdAt: new Date('2026-05-10T00:00:00Z') }),
    ]);

    const page1 = await svc.list('org-1', makePagination(1, 2));
    expect(page1.data.map((r) => r.id)).toEqual(['new', 'mid']);
    expect(page1.meta.total).toBe(3);
    expect(page1.meta.totalPages).toBe(2);

    const page2 = await svc.list('org-1', makePagination(2, 2));
    expect(page2.data.map((r) => r.id)).toEqual(['old']);
    expect(page2.meta.page).toBe(2);
  });

  it('returns an empty page (totalPages >= 1) when the org has no entries', async () => {
    const { svc } = buildService();

    const result = await svc.list('org-empty', makePagination());

    expect(result.data).toEqual([]);
    expect(result.meta.total).toBe(0);
    expect(result.meta.totalPages).toBe(1);
  });
});
