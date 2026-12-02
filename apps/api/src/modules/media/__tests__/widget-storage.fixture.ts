import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { DataSource, type EntityManager, FindOperator, type Repository } from 'typeorm';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { StorageUsageService } from '../../../common/storage-usage/storage-usage.service';
import type { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import { Organization } from '../../organizations/entities/organization.entity';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaContent } from '../entities/media-content.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { WidgetPlugin } from '../entities/widget-plugin.entity';
import { WidgetBundleInstall } from '../entities/widget-bundle-install.entity';
import { AgentMediaImport } from '../entities/agent-media-import.entity';
import { AgentOperation } from '../../agent/entities/agent-operation.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import type { CdnPurgeService } from '../cdn-purge.service';
import { MediaCleanupService } from '../services/media-cleanup.service';
import { WidgetBundleStorageService } from '../services/widget-bundle-storage.service';

type Constructor<T extends object> = new () => T;
type Fields = Record<string, unknown>;
const fields = (value: object): Fields => value as Fields;

/**
 * Database/object-storage boundary fixture with rollback and serialized transactions.
 * It does NOT emulate PostgreSQL row locks, SQL parsing, schema or network behavior.
 */
export function createStorageFixture() {
  let tables = new Map<Constructor<object>, object[]>();
  let transactionActive = false;
  let queue = Promise.resolve();
  const objects = new Map<string, Buffer>();
  const failures = { put: new Set<string>(), delete: new Set<string>(), head: new Set<string>(), purge: new Set<string>() };
  const hooks: {
    beforePut?: (key: string) => Promise<void>;
    afterPut?: (key: string) => Promise<void>;
    beforeSave?: (target: Constructor<object>, row: Fields) => void;
    beforeContentDelete?: (id: string) => void;
    beforeLockedRead?: (target: Constructor<object>) => void;
  } = {};
  const events: string[] = [];
  const settings: Record<string, unknown> = {
    BACKGROUND_SCHEDULERS_ENABLED: false, WIDGET_BUNDLE_INSTALL_LEASE_MS: 1_800_000,
    WIDGET_BUNDLE_MAX_PENDING_INSTALLS: 3, WIDGET_BUNDLE_IO_TIMEOUT_MS: 15_000,
    MEDIA_CLEANUP_INTERVAL_MS: 60_000, MEDIA_CLEANUP_BATCH_SIZE: 10, MEDIA_CLEANUP_KEYS_PER_SWEEP: 25,
    MEDIA_CLEANUP_RETRY_BASE_MS: 60_000, MEDIA_CLEANUP_RETRY_MAX_MS: 3_600_000,
    MEDIA_CLEANUP_IO_TIMEOUT_MS: 15_000,
  };
  const config = { get: (key: string) => settings[key] } as unknown as ConfigService<EnvConfig, true>;

  function rows<T extends object>(target: Constructor<T>): T[] {
    if (!tables.has(target)) tables.set(target, []);
    return tables.get(target) as T[];
  }

  function matches(row: object, where: Fields = {}): boolean {
    return Object.entries(where).every(([key, expected]) => {
      const actual = fields(row)[key];
      if (expected instanceof FindOperator) {
        const value: unknown = expected.value;
        if (expected.type === 'lessThanOrEqual') return Number(actual) <= Number(value);
        if (expected.type === 'moreThan') return Number(actual) > Number(value);
        if (expected.type === 'isNull') return actual === null;
        if (expected.type === 'in' && Array.isArray(value)) return value.includes(actual);
        if (expected.type === 'not') return actual !== value;
        throw new Error('Unsupported fixture predicate: ' + expected.type);
      }
      return actual === expected;
    });
  }

  function repo<T extends object>(target: Constructor<T>): Repository<T> {
    const result = {
      create(partial: Partial<T>): T {
        return Object.assign(new target(), { id: randomUUID() }, target === AgentOperation ? { result: null, completedAt: null, cancelledAt: null } : {}, structuredClone(partial));
      },
      async find(options: { where?: Fields; take?: number; order?: Record<string, string> } = {}): Promise<T[]> {
        let selected = rows(target).filter((row) => matches(row, options.where));
        const order = options.order;
        if (order) selected = [...selected].sort((left, right) => {
          for (const [key, direction] of Object.entries(order)) {
            const a = fields(left)[key]; const b = fields(right)[key];
            const av = Object.prototype.toString.call(a) === '[object Date]' ? Number(a) : String(a);
            const bv = Object.prototype.toString.call(b) === '[object Date]' ? Number(b) : String(b);
            if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'ASC' ? 1 : -1);
          }
          return 0;
        });
        return structuredClone(selected.slice(0, options.take));
      },
      async findOne(options: { where: Fields }): Promise<T | null> {
        const row = rows(target).find((value) => matches(value, options.where));
        return row ? structuredClone(row) : null;
      },
      async count(options: { where: Fields }): Promise<number> { return rows(target).filter((row) => matches(row, options.where)).length; },
      async save(row: T): Promise<T> {
        hooks.beforeSave?.(target, fields(row));
        const records = rows(target);
        const index = records.findIndex((value) => fields(value).id === fields(row).id);
        const copy = structuredClone(row);
        const value = fields(copy);
        value.createdAt ??= new Date(); value.updatedAt = new Date();
        if (target === WidgetPlugin) value.revision = index < 0 ? 1 : Number(fields(records[index]).revision) + 1;
        if (index < 0) records.push(copy); else records[index] = copy;
        events.push('save:' + target.name);
        return structuredClone(copy);
      },
      async delete(where: Fields): Promise<{ affected: number }> {
        const records = rows(target);
        const matching = records.filter((row) => matches(row, where));
        for (const row of matching) {
          if (target === MediaContent) {
            const id = fields(row).id;
            hooks.beforeContentDelete?.(String(id));
            if (rows(MediaAsset).some((item) => item.contentId === id) ||
                rows(WidgetPlugin).some((item) => item.bundleContentId === id) ||
                rows(WidgetBundleInstall).some((item) => item.contentId === id) ||
                rows(AgentMediaImport).some(item => item.contentId === id)) throw new Error('RESTRICT reference');
          }
          if (target === AgentOperation && rows(AgentMediaImport).some(item => item.operationId === fields(row).id)) throw new Error('RESTRICT operation reference');
          records.splice(records.indexOf(row), 1);
        }
        events.push('delete:' + target.name);
        return { affected: matching.length };
      },
      async update(where: Fields, patch: Fields): Promise<{ affected: number }> {
        const matching = rows(target).filter((row) => matches(row, where));
        for (const row of matching) Object.assign(row, structuredClone(patch));
        return { affected: matching.length };
      },
      createQueryBuilder() {
        const params: Fields = {};
        const ctes: Array<{ getRawOne(): Promise<{ bytes: number; unknown: number }> }> = [];
        let locked = false;
        const qb = {
          addCommonTableExpression: (query: { getRawOne(): Promise<{ bytes: number; unknown: number }> }) => { ctes.push(query); return qb; },
          select: () => qb, addSelect: () => qb,
          orderBy: () => qb, setLock: () => { locked = true; return qb; },
          where: (_text: string, values?: Fields) => { Object.assign(params, values); return qb; },
          andWhere: (_text: string, values?: Fields) => { Object.assign(params, values); return qb; },
          getMany: async () => {
            if (locked) { hooks.beforeLockedRead?.(target); events.push('lock:' + target.name); }
            return structuredClone(rows(target).filter((row) => fields(row).organizationId === params.orgId &&
              (params.pendingStatus === undefined || (fields(row).status === params.pendingStatus && fields(row).contentId === null))));
          },
          async getRawOne() {
            const own = (row: object): boolean => fields(row).organizationId === params.orgId;
            if (target === MediaContent) {
              const selected = rows(MediaContent).filter(own).filter((blob) => blob.isImmutable || blob.sourceSha256 != null || blob.widgetBundleKeys != null || rows(MediaAsset).some((asset) =>
                own(asset) && asset.contentId === blob.id && !asset.isSample && asset.status !== 'failed'));
              const reserved = rows(AgentMediaImport).filter(own).reduce((total,row) => total + row.reservedBytes,0);
              const pending = rows(MediaAsset).filter(own).filter(asset => asset.contentId === null && !asset.isSample && asset.status === 'pending_upload').reduce((total, asset) => total + asset.fileSize, 0);
              const joined = await Promise.all(ctes.map(query => query.getRawOne()));
              return { bytes: selected.reduce((total, blob) => total + blob.fileSize, reserved + pending), legacyBytes: joined[0]?.bytes ?? 0, cleanupBytes: joined[1]?.bytes ?? 0, unknown: selected.filter((blob) => blob.widgetBundleKeys != null && !blob.widgetBundleBytesKnown).length + joined.reduce((total, value) => total + value.unknown, 0) };
            }
            if (target === WidgetPlugin) {
              const selected = rows(WidgetPlugin).filter(own).filter((plugin) => plugin.bundleContentId === null);
              return { bytes: selected.reduce((total, plugin) => total + (plugin.legacyStoredBytes ?? 0), 0), unknown: selected.filter((plugin) => plugin.legacyStoredBytes === null).length };
            }
            if (target === MediaCleanupJob) {
              const selected = rows(MediaCleanupJob).filter(own);
              return { bytes: selected.reduce((total, job) => total + (job.chargedBytes ?? 0), 0), unknown: selected.filter((job) => job.chargedBytes === null).length };
            }
            return { bytes: 0, unknown: 0 };
          },
        };
        return qb;
      },
    };
    return result as unknown as Repository<T>;
  }

  const manager = {
    queryRunner: { get isTransactionActive() { return transactionActive; } },
    getRepository: repo,
    async query(sql: string, params: string[]) {
      if (sql.includes('DELETE FROM "signup_attributions"')) return [];
      if (sql.includes('DELETE FROM "organizations"')) {
        const organizationId = params[0];
        await repo(MediaAsset).delete({ organizationId });
        await repo(MediaContent).delete({ organizationId });
        await repo(AgentOperation).delete({ organizationId });
        await repo(Membership).delete({ organizationId });
        await repo(Organization).delete({ id: organizationId });
        return [];
      }
      throw new Error('Unsupported fixture SQL');
    },
  } as unknown as EntityManager;
  const db = {
    getRepository: repo,
    async transaction<T>(run: (value: EntityManager) => Promise<T>): Promise<T> {
      const previous = queue;
      let release: (() => void) | undefined;
      queue = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      const snapshot = new Map([...tables].map(([key, value]) => [key, structuredClone(value)]));
      transactionActive = true;
      try { const result = await run(manager); events.push('commit'); return result; }
      catch (error: unknown) { tables = snapshot; events.push('rollback'); throw error; }
      finally { transactionActive = false; release?.(); }
    },
  } as unknown as DataSource;
  const storage = {
    async putObject(key: string, body: Buffer, _type: string, _length?: number, signal?: AbortSignal) {
      signal?.throwIfAborted(); await hooks.beforePut?.(key);
      if (failures.put.has(key) || failures.put.has('*')) throw new Error('Fixture PUT failure');
      objects.set(key, Buffer.from(body)); events.push('put:' + key);
      await hooks.afterPut?.(key);
      signal?.throwIfAborted(); return { storageKey: key, url: 'https://fixture.invalid/' + key };
    },
    async deleteObject(key: string) {
      if (failures.delete.has(key) || failures.delete.has('*')) throw new Error('Fixture DELETE failure');
      objects.delete(key); events.push('object-delete:' + key);
    },
    async headObject(key: string) {
      if (failures.head.has(key) || failures.head.has('*')) throw new Error('Fixture HEAD forbidden');
      const data = objects.get(key); return data ? { contentLength: data.length, etag: 'fixture' } : null;
    },
  } as unknown as MediaStorage;
  const cdn = {
    async purgeRequired(key: string) {
      if (failures.purge.has(key) || failures.purge.has('*')) throw new Error('Fixture purge failure');
      events.push('purge:' + key);
    },
  } as unknown as CdnPurgeService;
  const sweeps = {
    withLeaderLock: async (_name: string, _interval: number, run: () => Promise<unknown>) => run(),
  } as unknown as SweepCoordinatorService;
  const zeros = { createQueryBuilder: () => {
    const qb = { select: () => qb, where: () => qb, andWhere: () => qb, getRawOne: async () => ({ bytes: 0 }) };
    return qb;
  } };
  const usage = new StorageUsageService(repo(MediaAsset), repo(MediaContent), zeros as never, zeros as never, zeros as never, zeros as never, zeros as never, repo(WidgetPlugin), repo(MediaCleanupJob));
  const cleanup = new MediaCleanupService(db, storage, cdn, config, sweeps);
  const bundles = new WidgetBundleStorageService(db, storage, usage, cleanup, config);
  rows(Organization).push(Object.assign(new Organization(), { id: 'org-1', name: 'Fixture', plan: OrgPlan.FREE, screenAddonQuantity: 0 }));
  rows(Organization).push(Object.assign(new Organization(), { id: 'org-2', name: 'Other fixture', plan: OrgPlan.FREE, screenAddonQuantity: 0 }));
  return { db, manager, repo, rows, objects, events, failures, hooks, settings, config, storage, cdn, sweeps, usage, cleanup, bundles };
}
