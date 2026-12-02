import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { API_KEY_PREFIX, AuditAction } from '@vewport/shared-types';
import { ApiKeysService } from '../api-keys.service';
import type { ApiKey } from '../entities/api-key.entity';

interface KeyStore {
  rows: Map<string, ApiKey>;
}

function makeRepo(store: KeyStore) {
  return {
    create: jest.fn((input: Partial<ApiKey>): ApiKey => {
      return {
        id: 'will-be-set-on-save',
        organizationId: '',
        name: '',
        keyHash: '',
        prefix: '',
        scopes: [],
        lastUsedAt: null,
        revokedAt: null,
        createdAt: new Date(),
        createdByUserId: '',
        ...input,
      } as unknown as ApiKey;
    }),
    save: jest.fn(async (entity: ApiKey): Promise<ApiKey> => {
      if (!entity.id || entity.id === 'will-be-set-on-save') {
        entity.id = 'key-' + (store.rows.size + 1);
      }
      if (!entity.createdAt) {
        entity.createdAt = new Date();
      }
      store.rows.set(entity.id, entity);
      return entity;
    }),
    find: jest.fn(
      async (args: {
        where: Record<string, unknown>;
        order?: Record<string, 'ASC' | 'DESC'>;
      }): Promise<ApiKey[]> => {
        let results = Array.from(store.rows.values()).filter((row) => {
          if (args.where.organizationId !== row.organizationId) return false;
          if (
            'revokedAt' in args.where &&
            args.where.revokedAt &&
            typeof args.where.revokedAt === 'object' &&
            '_type' in (args.where.revokedAt as { _type?: string }) &&
            (args.where.revokedAt as { _type?: string })._type === 'isNull'
          ) {
            return row.revokedAt === null;
          }
          return true;
        });
        if (args.order?.createdAt === 'DESC') {
          results = results.sort(
            (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
          );
        }
        return results;
      },
    ),
    findOne: jest.fn(
      async (args: { where: Record<string, unknown> }): Promise<ApiKey | null> => {
        for (const row of store.rows.values()) {
          if ('id' in args.where && args.where.id !== row.id) continue;
          if (
            'keyHash' in args.where &&
            args.where.keyHash !== row.keyHash
          )
            continue;
          if (
            'revokedAt' in args.where &&
            args.where.revokedAt &&
            typeof args.where.revokedAt === 'object' &&
            '_type' in (args.where.revokedAt as { _type?: string }) &&
            (args.where.revokedAt as { _type?: string })._type === 'isNull' &&
            row.revokedAt !== null
          ) {
            continue;
          }
          return row;
        }
        return null;
      },
    ),
    createQueryBuilder: jest.fn(() => {
      let predicateId: string | null = null;
      let predicateOrg: string | null = null;
      let requireActive: boolean = false;
      let updates: Partial<ApiKey> = {};
      const qb = {
        update: () => qb,
        set: (partial: Record<string, unknown>) => {
          updates = {};
          for (const [k, v] of Object.entries(partial)) {
            if (typeof v === 'function') {
              // `() => 'now()'` — replace with a real Date.
              (updates as Record<string, unknown>)[k] = new Date();
            } else {
              (updates as Record<string, unknown>)[k] = v;
            }
          }
          return qb;
        },
        where: (
          clause: string,
          params: { id?: string; orgId?: string },
        ) => {
          predicateId = params.id ?? null;
          predicateOrg = params.orgId ?? null;
          requireActive = clause.includes('revoked_at IS NULL');
          return qb;
        },
        returning: () => qb,
        execute: async () => {
          if (!predicateId) {
            // last_used_at path — just bump if found.
            if (!predicateId && Object.keys(updates).length === 1 && 'lastUsedAt' in updates) {
              return { raw: [], affected: 0 };
            }
            return { raw: [], affected: 0 };
          }
          const row = store.rows.get(predicateId);
          if (!row) return { raw: [], affected: 0 };
          if (predicateOrg && row.organizationId !== predicateOrg) {
            return { raw: [], affected: 0 };
          }
          if (requireActive && row.revokedAt !== null) {
            return { raw: [], affected: 0 };
          }
          Object.assign(row, updates);
          store.rows.set(row.id, row);
          return { raw: [row], affected: 1 };
        },
      };
      return qb;
    }),
  };
}

/** Acting user passed to createKey/revokeKey. */
const ACTOR = { id: 'user-1', label: 'Test User' };

function buildService(initial: ApiKey[] = []) {
  const store: KeyStore = { rows: new Map(initial.map((r) => [r.id, r])) };
  const repo = makeRepo(store);
  // Stub AuditLogService — `record` resolves true and never throws so
  // the best-effort audit contract is honoured without a live DB.
  const auditLog = { record: jest.fn(async () => true) };
  const svc = new ApiKeysService(
    repo as unknown as ConstructorParameters<typeof ApiKeysService>[0],
    auditLog as unknown as ConstructorParameters<typeof ApiKeysService>[1],
  );
  return { svc, repo, store, auditLog };
}

describe('ApiKeysService', () => {
  it('1) createKey generates sc_live_* format, returns key once, stores hash only', async () => {
    const { svc, store } = buildService();
    const result = await svc.createKey('org-1', ACTOR, { name: 'Odoo prod' });

    // Full key format.
    expect(result.key.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(result.key.length).toBe(API_KEY_PREFIX.length + 28);

    // Persisted row carries only the hash, never the plaintext.
    const stored = Array.from(store.rows.values())[0];
    expect(stored).toBeDefined();
    expect(stored.keyHash).toBe(
      createHash('sha256').update(result.key, 'utf8').digest('hex'),
    );
    expect(stored.keyHash).not.toContain(result.key);
    expect(stored.prefix).toBe(result.key.slice(0, 12));
    expect(stored.organizationId).toBe('org-1');
    expect(stored.createdByUserId).toBe('user-1');
    expect(stored.name).toBe('Odoo prod');
    expect(stored.revokedAt).toBeNull();
    expect(stored.scopes).toEqual([]);
  });

  it('2) listKeys excludes revoked by default and includes them when flag set', async () => {
    const now = new Date();
    const active: ApiKey = {
      id: 'k-active',
      organizationId: 'org-1',
      name: 'active',
      keyHash: 'h1',
      prefix: 'sc_live_aaaa',
      scopes: [],
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(now.getTime() - 1000),
      createdByUserId: 'user-1',
    } as unknown as ApiKey;
    const revoked: ApiKey = {
      id: 'k-revoked',
      organizationId: 'org-1',
      name: 'revoked',
      keyHash: 'h2',
      prefix: 'sc_live_bbbb',
      scopes: [],
      lastUsedAt: null,
      revokedAt: new Date(),
      createdAt: now,
      createdByUserId: 'user-1',
    } as unknown as ApiKey;
    const { svc } = buildService([active, revoked]);

    const activeOnly = await svc.listKeys('org-1');
    expect(activeOnly.map((r) => r.id)).toEqual(['k-active']);

    const withRevoked = await svc.listKeys('org-1', true);
    expect(withRevoked.map((r) => r.id).sort()).toEqual(
      ['k-active', 'k-revoked'].sort(),
    );
  });

  it('3) revokeKey sets timestamp and throws NotFoundException on double-revoke', async () => {
    const row: ApiKey = {
      id: 'k1',
      organizationId: 'org-1',
      name: 'n',
      keyHash: 'h',
      prefix: 'sc_live_xxxx',
      scopes: [],
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(),
      createdByUserId: 'user-1',
    } as unknown as ApiKey;
    const { svc, store } = buildService([row]);

    await svc.revokeKey('org-1', 'k1', ACTOR);
    expect(store.rows.get('k1')?.revokedAt).toBeInstanceOf(Date);

    await expect(svc.revokeKey('org-1', 'k1', ACTOR)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('4) findByKey returns the entity on a valid key and null on a revoked key', async () => {
    const { svc, store } = buildService();
    const { key, entity } = await svc
      .createKey('org-1', ACTOR, { name: 'n' })
      .then((r) => ({ key: r.key, entity: r.entity }));

    const hit = await svc.findByKey(key);
    expect(hit?.id).toBe(entity.id);

    // Revoke the row and confirm findByKey returns null.
    const row = store.rows.get(entity.id);
    if (row) {
      row.revokedAt = new Date();
      store.rows.set(entity.id, row);
    }
    const miss = await svc.findByKey(key);
    expect(miss).toBeNull();

    // Non-sc_live_ prefix short-circuits to null.
    expect(await svc.findByKey('bogus')).toBeNull();
  });

  it('5) findByKey schedules a fire-and-forget last_used_at update', async () => {
    const { svc, store } = buildService();
    const { key, entity } = await svc
      .createKey('org-1', ACTOR, { name: 'n' })
      .then((r) => ({ key: r.key, entity: r.entity }));

    const before = store.rows.get(entity.id)?.lastUsedAt ?? null;
    expect(before).toBeNull();

    await svc.findByKey(key);
    // The update is fire-and-forget — wait a tick so the awaited query
    // builder execute() path completes.
    await new Promise<void>((resolve) => setImmediate(resolve));

    const after = store.rows.get(entity.id)?.lastUsedAt;
    expect(after).toBeInstanceOf(Date);
  });

  it('6) createKey records an API_KEY_CREATED audit entry (wired call site)', async () => {
    const { svc, auditLog } = buildService();
    const result = await svc.createKey('org-1', ACTOR, { name: 'Odoo prod' });

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        actorUserId: ACTOR.id,
        actorLabel: ACTOR.label,
        action: AuditAction.API_KEY_CREATED,
        targetType: 'api_key',
        targetId: result.entity.id,
        targetLabel: 'Odoo prod',
      }),
    );
  });

  it('7) revokeKey records an API_KEY_REVOKED audit entry (wired call site)', async () => {
    const row: ApiKey = {
      id: 'k1',
      organizationId: 'org-1',
      name: 'Retired key',
      keyHash: 'h',
      prefix: 'sc_live_xxxx',
      scopes: [],
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(),
      createdByUserId: 'user-1',
    } as unknown as ApiKey;
    const { svc, auditLog } = buildService([row]);

    await svc.revokeKey('org-1', 'k1', ACTOR);

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        actorUserId: ACTOR.id,
        action: AuditAction.API_KEY_REVOKED,
        targetType: 'api_key',
        targetId: 'k1',
        targetLabel: 'Retired key',
      }),
    );
  });
});

// Sanity: the service should never throw InternalServerErrorException
// under normal flows. This keeps the import used when ts-jest removes
// unused-import optimizations.
void InternalServerErrorException;
