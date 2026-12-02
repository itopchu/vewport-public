import {
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { TemplateCategory, type DesignData } from '@vewport/shared-types';
import { TemplatesService } from '../templates.service';
import { Template } from '../entities/template.entity';
import type { Design } from '../../designs/entities/design.entity';

/**
 * Unit tests for TemplatesService.
 *
 * We mock:
 *   - the TypeORM Template repository (createQueryBuilder + findOne +
 *     create/save/delete for the user-template writes)
 *   - the TypeORM Design repository (findOne for tenant checks)
 *   - the DataSource (only `transaction` which resolves by running the
 *     callback against a stub EntityManager)
 *   - DesignsService (only `create` is exercised)
 *
 * The goal is fast, DB-free coverage of the paging / filter / transaction
 * / permission contracts - matches the style of
 * `schedule-resolver.service.spec.ts`.
 */

function makeCanvasData(): DesignData {
  return {
    version: 1,
    width: 1920,
    height: 1080,
    backgroundColor: '#0B0B10',
    canvasJSON: { version: '6.0.0', objects: [] },
    layerConfig: [],
    animationConfig: {},
    metadata: {
      lastModified: '2026-04-23T00:00:00.000Z',
      engineVersion: '0.1.0',
    },
  };
}

function makeTemplate(overrides: Partial<Template> = {}): Template {
  const now = new Date('2026-04-23T00:00:00.000Z');
  const base: Template = {
    id: 'tpl-1',
    name: 'Weekly Sale',
    description: 'Retail sale',
    category: TemplateCategory.RETAIL,
    thumbnailUrl: 'https://example.com/thumb.png',
    canvasData: makeCanvasData(),
    width: 1920,
    height: 1080,
    isSystem: true,
    usageCount: 0,
    organizationId: null,
    createdByUserId: null,
    createdAt: now,
    updatedAt: now,
  };
  return Object.assign(base, overrides);
}

function makeDesign(overrides: Partial<Design> = {}): Design {
  const now = new Date('2026-04-23T00:00:00.000Z');
  const base = {
    id: 'design-1',
    organizationId: 'org-1',
    name: 'Source',
    description: null,
    tags: [],
    width: 1920,
    height: 1080,
    status: 'DRAFT',
    thumbnailUrl: null,
    currentVersion: 1,
    canvasData: makeCanvasData(),
    animationData: null,
    createdById: null,
    lastEditedById: null,
    createdAt: now,
    updatedAt: now,
  } as unknown as Design;
  return Object.assign(base, overrides);
}

interface QueryBuilderCapture {
  select: jest.Mock;
  where: jest.Mock;
  andWhere: jest.Mock;
  orderBy: jest.Mock;
  addOrderBy: jest.Mock;
  skip: jest.Mock;
  take: jest.Mock;
  getManyAndCount: jest.Mock;
  getOne: jest.Mock;
  params: Record<string, unknown>;
  whereArgs: Array<[string, Record<string, unknown> | undefined]>;
  andWhereArgs: Array<[string, Record<string, unknown> | undefined]>;
  /** Columns passed to `select(...)` (the jsonb-exclusion list). */
  selectedColumns: string[][];
}

function makeQueryBuilder(opts: {
  manyAndCount?: [Template[], number];
  one?: Template | null;
}): QueryBuilderCapture {
  const params: Record<string, unknown> = {};
  const whereArgs: Array<[string, Record<string, unknown> | undefined]> = [];
  const andWhereArgs: Array<[string, Record<string, unknown> | undefined]> = [];
  const selectedColumns: string[][] = [];
  const qb: QueryBuilderCapture = {
    select: jest.fn((columns: string[]) => {
      selectedColumns.push(columns);
      return qb;
    }) as unknown as jest.Mock,
    where: jest.fn((sql: string, p?: Record<string, unknown>) => {
      whereArgs.push([sql, p]);
      if (p) Object.assign(params, p);
      return qb;
    }) as unknown as jest.Mock,
    andWhere: jest.fn((sql: string, p?: Record<string, unknown>) => {
      andWhereArgs.push([sql, p]);
      if (p) Object.assign(params, p);
      return qb;
    }) as unknown as jest.Mock,
    orderBy: jest.fn(() => qb) as unknown as jest.Mock,
    addOrderBy: jest.fn(() => qb) as unknown as jest.Mock,
    skip: jest.fn(() => qb) as unknown as jest.Mock,
    take: jest.fn(() => qb) as unknown as jest.Mock,
    getManyAndCount: jest.fn(async () => opts.manyAndCount ?? [[], 0]),
    getOne: jest.fn(async () => opts.one ?? null),
    params,
    whereArgs,
    andWhereArgs,
    selectedColumns,
  };
  return qb;
}

interface MakeServiceOpts {
  manyAndCount?: [Template[], number];
  one?: Template | null;
  designFindOneResult?: Design | null;
  incrementMock?: jest.Mock;
  designCreateMock?: jest.Mock;
  templateSaveMock?: jest.Mock;
  templateCreateMock?: jest.Mock;
  templateDeleteMock?: jest.Mock;
}

interface ServiceRig {
  service: TemplatesService;
  qb: QueryBuilderCapture;
  incrementMock: jest.Mock;
  designCreateMock: jest.Mock;
  templateSaveMock: jest.Mock;
  templateCreateMock: jest.Mock;
  templateDeleteMock: jest.Mock;
  designFindOneMock: jest.Mock;
}

function makeService(options: MakeServiceOpts = {}): ServiceRig {
  const qb = makeQueryBuilder({
    manyAndCount: options.manyAndCount,
    one: options.one,
  });
  const incrementMock =
    options.incrementMock ??
    (jest.fn(async () => ({ affected: 1 })) as jest.Mock);
  const designCreateMock =
    options.designCreateMock ??
    (jest.fn(async () => ({
      id: 'design-new',
      organizationId: 'org-1',
    })) as jest.Mock);
  const templateSaveMock =
    options.templateSaveMock ??
    (jest.fn(async (e: Template) => ({ ...e, id: 'tpl-new' })) as jest.Mock);
  const templateCreateMock =
    options.templateCreateMock ??
    (jest.fn((payload: Partial<Template>) => ({ ...payload })) as jest.Mock);
  const templateDeleteMock =
    options.templateDeleteMock ??
    (jest.fn(async () => ({ affected: 1 })) as jest.Mock);
  const designFindOneMock = jest.fn(
    async () => options.designFindOneResult ?? null,
  );

  const templateRepo = {
    createQueryBuilder: jest.fn(() => qb),
    // findAll builds its column list from entity metadata (jsonb exclusion).
    metadata: {
      columns: ['id', 'name', 'category', 'canvasData', 'thumbnailUrl'].map(
        (propertyName) => ({ propertyName }),
      ),
    },
    findOne: jest.fn(async () => options.one ?? null),
    create: templateCreateMock,
    save: templateSaveMock,
    delete: templateDeleteMock,
  } as unknown as import('typeorm').Repository<Template>;

  const designsRepo = {
    findOne: designFindOneMock,
  } as unknown as import('typeorm').Repository<Design>;

  const dataSource = {
    transaction: jest.fn(
      async <T>(cb: (manager: unknown) => Promise<T>): Promise<T> => {
        const stubManager = { increment: incrementMock };
        return cb(stubManager);
      },
    ),
  } as unknown as import('typeorm').DataSource;

  const designsService = {
    create: designCreateMock,
  } as unknown as import('../../designs/designs.service').DesignsService;

  const service = new TemplatesService(
    templateRepo,
    designsRepo,
    dataSource,
    designsService,
  );
  return {
    service,
    qb,
    incrementMock,
    designCreateMock,
    templateSaveMock,
    templateCreateMock,
    templateDeleteMock,
    designFindOneMock,
  };
}

describe('TemplatesService.findAll', () => {
  it('returns paginated list with computed meta', async () => {
    const items = [makeTemplate({ id: 'a' }), makeTemplate({ id: 'b' })];
    const { service, qb } = makeService({ manyAndCount: [items, 42] });

    const page = await service.findAll('org-1', { page: 1, pageSize: 10 });

    expect(page.data).toEqual(items);
    expect(page.meta).toEqual({
      page: 1,
      pageSize: 10,
      total: 42,
      totalPages: 5,
    });
    expect(qb.skip).toHaveBeenCalledWith(0);
    expect(qb.take).toHaveBeenCalledWith(10);
  });

  it('excludes the canvas jsonb from the gallery select (payload weight)', async () => {
    const { service, qb } = makeService({ manyAndCount: [[], 0] });

    await service.findAll('org-1', { page: 1, pageSize: 10 });

    expect(qb.selectedColumns).toHaveLength(1);
    expect(qb.selectedColumns[0]).not.toContain('t.canvasData');
    expect(qb.selectedColumns[0]).toContain('t.id');
  });

  it('applies a category filter when provided', async () => {
    const items = [makeTemplate({ category: TemplateCategory.RETAIL })];
    const { service, qb } = makeService({ manyAndCount: [items, 1] });

    const page = await service.findAll('org-1', {
      page: 1,
      pageSize: 10,
      category: TemplateCategory.RETAIL,
    });

    expect(page.data).toEqual(items);
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('t.category = :category'),
      { category: TemplateCategory.RETAIL },
    );
  });

  it('applies a case-insensitive search query when provided', async () => {
    const items = [makeTemplate({ name: 'Welcome Lobby' })];
    const { service, qb } = makeService({ manyAndCount: [items, 1] });

    await service.findAll('org-1', { page: 1, pageSize: 10, q: 'Welcome' });

    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('LOWER(t.name) LIKE :q'),
      { q: '%welcome%' },
    );
  });

  it('filters to system + own-org templates only', async () => {
    // Simulate three templates in the DB: a system row, a row for the
    // caller's org, and a row for a different org. The query builder
    // only surfaces the first two; this spec asserts the WHERE clause
    // that makes that happen.
    const systemRow = makeTemplate({ id: 's1', isSystem: true });
    const ownOrgRow = makeTemplate({
      id: 'o1',
      isSystem: false,
      organizationId: 'org-1',
    });
    const { service, qb } = makeService({
      manyAndCount: [[systemRow, ownOrgRow], 2],
    });

    const page = await service.findAll('org-1', { page: 1, pageSize: 10 });

    expect(page.data).toHaveLength(2);
    expect(page.data.map((t) => t.id)).toEqual(['s1', 'o1']);
    // The very first .where() call must be the visibility filter, bound
    // with the caller's orgId. Any template whose `organization_id` is a
    // different UUID is excluded by the SQL engine at query time.
    expect(qb.where).toHaveBeenCalledTimes(1);
    const [[visibilitySql, visibilityParams]] = qb.whereArgs;
    expect(visibilitySql).toContain('t.is_system = true');
    expect(visibilitySql).toContain('t.organization_id = :orgId');
    expect(visibilityParams).toEqual({ orgId: 'org-1' });
  });
});

describe('TemplatesService.findOne', () => {
  it('throws NotFoundException when the template does not exist', async () => {
    const { service } = makeService({ one: null });

    await expect(service.findOne('org-1', 'missing-id')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('TemplatesService.createDesignFromTemplate', () => {
  it('clones canvasData onto the newly created design', async () => {
    const tpl = makeTemplate({ id: 'tpl-42', name: 'Weekly Sale' });
    const designCreateMock = jest.fn(
      async (
        _org: string,
        _user: string | null,
        dto: Record<string, unknown>,
        seed?: Record<string, unknown>,
      ) => ({
        id: 'design-42',
        organizationId: 'org-1',
        name: (dto as { name: string }).name,
        seed,
      }),
    );
    const { service, designCreateMock: mock } = makeService({
      one: tpl,
      designCreateMock,
    });

    const design = await service.createDesignFromTemplate(
      'org-1',
      'user-1',
      'tpl-42',
      { name: 'My Sale Copy' },
    );

    expect(design.id).toBe('design-42');
    expect(mock).toHaveBeenCalledTimes(1);
    const callArgs = mock.mock.calls[0] as unknown as [
      string,
      string | null,
      { name: string; width: number; height: number },
      { canvasData: DesignData; manager: unknown },
    ];
    const [orgArg, userArg, dtoArg, seedArg] = callArgs;
    expect(orgArg).toBe('org-1');
    expect(userArg).toBe('user-1');
    expect(dtoArg.name).toBe('My Sale Copy');
    expect(dtoArg.width).toBe(tpl.width);
    expect(dtoArg.height).toBe(tpl.height);
    expect(seedArg.canvasData).toEqual(tpl.canvasData);
    expect(seedArg.manager).toBeDefined();
  });

  it('atomically increments usageCount on the template inside the txn', async () => {
    const tpl = makeTemplate({ id: 'tpl-99' });
    const incrementMock = jest.fn(async () => ({ affected: 1 }));
    const { service } = makeService({ one: tpl, incrementMock });

    await service.createDesignFromTemplate('org-1', 'user-1', 'tpl-99', {
      name: 'Copy',
    });

    expect(incrementMock).toHaveBeenCalledTimes(1);
    const callArgs = incrementMock.mock.calls[0] as unknown as [
      unknown,
      { id: string },
      string,
      number,
    ];
    const [entityArg, whereArg, columnArg, amountArg] = callArgs;
    expect(entityArg).toBeDefined();
    expect(whereArg).toEqual({ id: 'tpl-99' });
    expect(columnArg).toBe('usageCount');
    expect(amountArg).toBe(1);
  });
});

describe('TemplatesService.createFromDesign', () => {
  it('happy path: clones design payload into a new user template', async () => {
    const design = makeDesign({
      id: 'design-7',
      organizationId: 'org-1',
      width: 1600,
      height: 900,
      thumbnailUrl: 'https://example.com/d.png',
    });
    const {
      service,
      templateSaveMock,
      templateCreateMock,
      designFindOneMock,
    } = makeService({
      designFindOneResult: design,
    });

    const saved = await service.createFromDesign('org-1', 'user-1', {
      fromDesignId: 'design-7',
      name: 'My template',
      description: 'notes',
      category: TemplateCategory.OFFICE,
    });

    // Tenant-isolated lookup: Design MUST be filtered by orgId.
    expect(designFindOneMock).toHaveBeenCalledWith({
      where: { id: 'design-7', organizationId: 'org-1' },
    });

    // Entity materialized with every required field and ownership marks.
    expect(templateCreateMock).toHaveBeenCalledTimes(1);
    const createArg = templateCreateMock.mock.calls[0]![0] as Partial<Template>;
    expect(createArg.name).toBe('My template');
    expect(createArg.description).toBe('notes');
    expect(createArg.category).toBe(TemplateCategory.OFFICE);
    expect(createArg.width).toBe(1600);
    expect(createArg.height).toBe(900);
    expect(createArg.thumbnailUrl).toBe('https://example.com/d.png');
    expect(createArg.canvasData).toEqual(design.canvasData);
    expect(createArg.isSystem).toBe(false);
    expect(createArg.usageCount).toBe(0);
    expect(createArg.organizationId).toBe('org-1');
    expect(createArg.createdByUserId).toBe('user-1');

    expect(templateSaveMock).toHaveBeenCalledTimes(1);
    expect(saved.id).toBe('tpl-new');
  });

  it('forbids saving a Design that belongs to a different organization', async () => {
    const { service, designFindOneMock } = makeService({
      designFindOneResult: null, // filtered out by orgId guard
    });

    await expect(
      service.createFromDesign('org-1', 'user-1', {
        fromDesignId: 'design-from-other-org',
        name: 'Try to steal',
        category: TemplateCategory.RETAIL,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(designFindOneMock).toHaveBeenCalledWith({
      where: {
        id: 'design-from-other-org',
        organizationId: 'org-1',
      },
    });
  });
});

describe('TemplatesService.remove', () => {
  it('blocks deletion of system templates', async () => {
    const systemTpl = makeTemplate({
      id: 'sys-1',
      isSystem: true,
      organizationId: null,
    });
    const { service, templateDeleteMock } = makeService({ one: systemTpl });

    await expect(service.remove('org-1', 'sys-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(templateDeleteMock).not.toHaveBeenCalled();
  });

  it('404s on other-org templates (findOne filter catches them first)', async () => {
    // findOne filters by (isSystem OR organizationId=orgId), so a
    // template owned by a different org never loads - we get 404.
    const { service, templateDeleteMock } = makeService({ one: null });

    await expect(
      service.remove('org-1', 'tpl-foreign'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(templateDeleteMock).not.toHaveBeenCalled();
  });

  it('deletes an own-org template via the repository', async () => {
    const ownTpl = makeTemplate({
      id: 'own-1',
      isSystem: false,
      organizationId: 'org-1',
    });
    const { service, templateDeleteMock } = makeService({ one: ownTpl });

    await service.remove('org-1', 'own-1');

    expect(templateDeleteMock).toHaveBeenCalledTimes(1);
    expect(templateDeleteMock).toHaveBeenCalledWith({
      id: 'own-1',
      organizationId: 'org-1',
    });
  });
});
