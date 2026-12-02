import { BadRequestException, ConflictException, InternalServerErrorException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { EntityManager, FindManyOptions, FindOneOptions, Repository } from 'typeorm';
import { isPublicationRevision } from '@vewport/shared-types';
import type { PublicationResourceRef, PublicationRevisionRef } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { PublicationResourceRevision } from '../entities/publication-resource-revision.entity';
import { PublicationRevisionsService } from '../publication-revisions.service';

const orgId = 'aaaaaaaa-1111-4111-8111-111111111111';
const first: PublicationResourceRef = { kind: 'screen', resourceId: 'bbbbbbbb-1111-4111-8111-111111111111' };
const second: PublicationResourceRef = { kind: 'design', resourceId: 'cccccccc-1111-4111-8111-111111111111' };
const incarnationId = 'dddddddd-1111-4111-8111-111111111111';
const revision = (ref: PublicationResourceRef, value = '1'): PublicationRevisionRef => ({ ...ref, revision: value, incarnationId });
const entity = (ref: PublicationRevisionRef, organizationId = orgId): PublicationResourceRevision => Object.assign(new PublicationResourceRevision(), {
  organizationId, resourceKind: ref.kind, resourceId: ref.resourceId, revision: ref.revision, incarnationId: ref.incarnationId,
});

function fixture() {
  const rows = [entity(revision(first)), entity(revision(second, '9007199254740993'))];
  const repo = {
    find: jest.fn(async (_options: FindManyOptions<PublicationResourceRevision>) => rows),
    findOne: jest.fn(async (options: FindOneOptions<PublicationResourceRevision>) => rows.find(row => {
      const where = options.where;
      return where && !Array.isArray(where) && row.organizationId === where.organizationId && row.resourceKind === where.resourceKind
        && row.resourceId === where.resourceId && row.revision === where.revision && row.incarnationId === where.incarnationId;
    }) ?? null),
  };
  const settings = { maximum: 256 };
  const config = { get: () => settings.maximum } as unknown as ConfigService<EnvConfig, true>;
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: jest.fn(() => repo) } as unknown as EntityManager;
  return { service: new PublicationRevisionsService(repo as unknown as Repository<PublicationResourceRevision>, config), repo, rows, settings, manager };
}

describe('Publication revision reader and final fence (synthetic repositories)', () => {
  it('keeps bigint generations as exact positive decimal text', () => {
    for (const value of ['1', '9007199254740993', '9223372036854775807']) expect(isPublicationRevision(value)).toBe(true);
    for (const value of ['0', '-1', '01', '1.5', '1e3', '9223372036854775808', '99999999999999999999', 1, null, {}]) expect(isPublicationRevision(value)).toBe(false);
  });

  it('scopes every OR arm and returns only counters in a stable order', async () => {
    const f = fixture();
    expect(await f.service.readMany(orgId.toUpperCase(), [first, second])).toEqual([revision(second, '9007199254740993'), revision(first)]);
    const options = f.repo.find.mock.calls[0][0];
    expect(options.select).toEqual({ organizationId: true, resourceKind: true, resourceId: true, revision: true, incarnationId: true });
    expect(options.where).toEqual([
      { organizationId: orgId, resourceKind: 'design', resourceId: expect.objectContaining({ _type: 'in', _value: [second.resourceId] }) },
      { organizationId: orgId, resourceKind: 'screen', resourceId: expect.objectContaining({ _type: 'in', _value: [first.resourceId] }) },
    ]);
  });

  it('uses the caller transaction repository for a consistent capture', async () => {
    const f = fixture();
    await f.service.readMany(orgId, [first, second], f.manager);
    expect(f.manager.getRepository).toHaveBeenCalledWith(PublicationResourceRevision);
  });

  it('refuses empty, duplicate, over-budget or malformed references before querying', async () => {
    const f = fixture(); f.settings.maximum = 1;
    const cases: PublicationResourceRef[][] = [[], [first, second], [first, { ...first, resourceId: first.resourceId.toUpperCase() }],
      [{ ...first, resourceId: 'not-a-uuid' }], [{ ...first, kind: 'foreign' as PublicationResourceRef['kind'] }]];
    for (const refs of cases) await expect(f.service.readMany(orgId, refs)).rejects.toBeInstanceOf(BadRequestException);
    await expect(f.service.readMany('org-a', [first])).rejects.toBeInstanceOf(BadRequestException);
    f.settings.maximum = 4;
    await expect(f.service.readMany(orgId, [first, { ...first, resourceId: first.resourceId.toUpperCase() }])).rejects.toBeInstanceOf(BadRequestException);
    expect(f.repo.find).not.toHaveBeenCalled();
  });

  it('fails closed when the configured reference budget is invalid', async () => {
    const f = fixture();
    for (const value of [0, 513, 1.1, Number.NaN]) {
      f.settings.maximum = value;
      await expect(f.service.readMany(orgId, [first])).rejects.toBeInstanceOf(InternalServerErrorException);
    }
    expect(f.repo.find).not.toHaveBeenCalled();
  });

  it('returns the same generic unavailable result for a missing resource', async () => {
    const f = fixture(); f.rows.length = 0;
    await expect(f.service.readMany(orgId, [first])).rejects.toThrow(new NotFoundException('Publication resource is unavailable'));
  });

  it.each(['foreign-org', 'unrequested-resource', 'invalid-revision', 'invalid-incarnation'] as const)('rejects invalid storage output: %s', async problem => {
    const f = fixture();
    if (problem === 'foreign-org') f.rows[0].organizationId = randomUUID();
    if (problem === 'unrequested-resource') f.rows[0].resourceId = randomUUID();
    if (problem === 'invalid-revision') f.rows[0].revision = '0';
    if (problem === 'invalid-incarnation') f.rows[0].incarnationId = 'invalid';
    await expect(f.service.readMany(orgId, [first, second])).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('takes exact org/kind/id/revision write locks in the database helper order', async () => {
    const f = fixture();
    await f.service.lockExpected(orgId.toUpperCase(), [revision(first), revision(second, '9007199254740993')], f.manager);
    expect(f.repo.findOne.mock.calls.map(([options]) => options)).toEqual([
      { where: { organizationId: orgId, resourceKind: second.kind, resourceId: second.resourceId, revision: '9007199254740993', incarnationId }, lock: { mode: 'pessimistic_write' } },
      { where: { organizationId: orgId, resourceKind: first.kind, resourceId: first.resourceId, revision: '1', incarnationId }, lock: { mode: 'pessimistic_write' } },
    ]);
  });

  it.each(['changed', 'deleted', 'recreated'] as const)('refuses the reviewed generation when %s', async problem => {
    const f = fixture();
    if (problem === 'changed') f.rows[0].revision = '3';
    if (problem === 'deleted') f.rows.splice(0, 1);
    if (problem === 'recreated') f.rows[0].incarnationId = randomUUID();
    await expect(f.service.lockExpected(orgId, [revision(first)], f.manager)).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses inactive supplied managers and invalid expected generations without locking', async () => {
    const f = fixture();
    const inactive = { ...f.manager, queryRunner: { isTransactionActive: false } } as unknown as EntityManager;
    await expect(f.service.lockExpected(orgId, [revision(first)], inactive)).rejects.toBeInstanceOf(InternalServerErrorException);
    await expect(f.service.readMany(orgId, [first], inactive)).rejects.toBeInstanceOf(InternalServerErrorException);
    await expect(f.service.lockExpected(orgId, [revision(first, '9223372036854775808')], f.manager)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.repo.findOne).not.toHaveBeenCalled(); expect(f.repo.find).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected storage failures without returning driver content', async () => {
    const f = fixture(); const secret = 'private_customer_content_and_token';
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      f.repo.find.mockRejectedValueOnce(new Error(secret));
      await expect(f.service.readMany(orgId, [first])).rejects.toBeInstanceOf(ServiceUnavailableException);
      f.repo.findOne.mockRejectedValueOnce(new Error(secret));
      await expect(f.service.lockExpected(orgId, [revision(first)], f.manager)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(log).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
      expect(log.mock.calls[0][1]).toContain('Sanitized publication revision storage failure');
    } finally { log.mockRestore(); }
  });
});
