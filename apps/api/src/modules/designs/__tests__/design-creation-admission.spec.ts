import { ForbiddenException, InternalServerErrorException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Queue } from 'bullmq';
import { DataSource, type EntityManager, type Repository } from 'typeorm';
import { OrgPlan } from '@vewport/shared-types';
import { StorageUsageService } from '../../../common/storage-usage/storage-usage.service';
import { Organization } from '../../organizations/entities/organization.entity';
import { effectiveLimitsFor } from '../../organizations/organizations.service';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { ScreensService } from '../../screens/screens.service';
import type { ThumbnailJobData } from '../../../workers/thumbnail.constants';
import { DesignsService } from '../designs.service';
import { Design } from '../entities/design.entity';
import type { DesignVersion } from '../entities/design-version.entity';

function fixture() {
  const rows: Design[] = [], events: string[] = [];
  const org = Object.assign(new Organization(), { id: 'org', plan: OrgPlan.FREE });
  const repo = {
    create: (value: Partial<Design>) => Object.assign(new Design(), { id: randomUUID(), isSample: false }, value),
    save: jest.fn(async (row: Design) => { events.push('save'); rows.push(row); return row; }),
    findOne: jest.fn(async ({ where }: { where: { id: string; organizationId: string } }) => rows.find(row => row.id === where.id && row.organizationId === where.organizationId) ?? null),
    count: jest.fn(async () => rows.length),
  };
  const organizations = { findOne: jest.fn(async () => { events.push('org-lock'); return org; }) };
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (entity: unknown) => {
    if (entity === Design) return repo; if (entity === Organization) return organizations;
    throw new Error('Unexpected fixture entity');
  } } as unknown as EntityManager;
  const source = { transaction: jest.fn(async <T>(run: (manager: EntityManager) => Promise<T>) => {
    const before = rows.length;
    try { const result = await run(manager); events.push('commit'); return result; }
    catch (error: unknown) { rows.splice(before); events.push('rollback'); throw error; }
  }) } as unknown as DataSource;
  const storage = { usedBytes: jest.fn(async () => { events.push('measure'); return 4096; }) };
  const service = new DesignsService(repo as unknown as Repository<Design>, {} as Repository<DesignVersion>, {} as Repository<MediaAsset>,
    {} as Queue<ThumbnailJobData>, source, {} as ScreensService, storage as unknown as StorageUsageService);
  return { service, source, manager, storage, rows, events, organizations, org };
}

describe('Ordinary design creation admission (synthetic transactional storage)', () => {
  const input = { name: 'Draft', width: 1920, height: 1080 };
  it('locks before insert and measures actual transaction-visible bytes before commit', async () => {
    const f = fixture(); await f.service.create('org', 'owner', input);
    expect(f.events).toEqual(['org-lock', 'save', 'measure', 'commit']);
    expect(f.organizations.findOne).toHaveBeenCalledWith({ where: { id: 'org' }, lock: { mode: 'pessimistic_write' } });
    expect(f.storage.usedBytes).toHaveBeenCalledWith('org', f.manager);
    expect(f.rows[0].createdById).toBe('owner'); expect(f.rows[0].isSample).toBe(false);
  });
  it('rolls back over-budget creation using the existing structured storage limit error', async () => {
    const f = fixture(), cap = effectiveLimitsFor(f.org).maxStorage * 1024 * 1024;
    f.storage.usedBytes.mockResolvedValueOnce(cap + 1);
    await expect(f.service.create('org', 'owner', input)).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.rows).toHaveLength(0); expect(f.events.at(-1)).toBe('rollback');
  });
  it('routes duplication through the same admission and retains source on refused copy', async () => {
    const f = fixture(), original = await f.service.create('org', 'owner', input);
    f.storage.usedBytes.mockResolvedValueOnce(effectiveLimitsFor(f.org).maxStorage * 1024 * 1024 + 1);
    await expect(f.service.duplicate('org', 'owner', original.id, {})).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.rows).toHaveLength(1); expect(f.rows[0].id).toBe(original.id);
    expect(f.organizations.findOne).toHaveBeenCalledTimes(2);
  });
  it('rejects a nontransactional supplied manager before inserting', async () => {
    const f = fixture();
    const unsafe = { queryRunner: { isTransactionActive: false } } as unknown as EntityManager;
    await expect(f.service.create('org', 'owner', input, { manager: unsafe })).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(f.rows).toHaveLength(0); expect(f.events).toEqual([]);
  });
});
