import 'reflect-metadata';
import type { Request } from 'express';
import { PlatformAuditAction } from '@vewport/shared-types';
import type { OrgPlan } from '@vewport/shared-types';
import { AdminController } from '../admin.controller';
import { PlatformAuditService } from '../platform-audit.service';
import type { AdminGrowthService } from '../admin-growth.service';
import type { PlatformAuditLogEntry } from '../entities/platform-audit-log.entity';
import type { PlatformSettingsService } from '../platform-settings.service';
import type { AuthenticatedAdmin } from '../../admin-auth/types/authenticated-admin';
import type { OrganizationLimits } from '../../organizations/entities/organization.entity';
import type {
  HlsTokenBackfillResult,
  HlsTokenBackfillService,
} from '../../media/services/hls-token-backfill.service';

/**
 * Verifies the platform-admin audit trail: every privileged admin action
 * (edit plan-limits, edit retention) writes a durable `platform_audit_log`
 * row capturing actor + before/after. (The super-admin grant/revoke endpoint
 * was retired with the move to a separate admin identity — admin accounts are
 * now managed via AdminAuthController.)
 *
 * The `PlatformAuditService` is real but backed by a stubbed TypeORM
 * repo so we can assert exactly what was persisted. The settings/growth
 * services the controller depends on are stubbed; no live Postgres.
 */

interface PlatformAuditStore {
  rows: PlatformAuditLogEntry[];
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
  andWhere: jest.Mock<MockQueryBuilder, []>;
  getMany: jest.Mock<Promise<PlatformAuditLogEntry[]>, []>;
}

function makeAuditRepo(store: PlatformAuditStore) {
  return {
    create: jest.fn(
      (input: Partial<PlatformAuditLogEntry>): PlatformAuditLogEntry =>
        ({
          id: 'will-be-set-on-save',
          actorUserId: null,
          actorEmail: '',
          action: PlatformAuditAction.GRANT_SUPER_ADMIN,
          targetType: 'user',
          targetId: null,
          metadata: null,
          ip: null,
          createdAt: new Date(),
          ...input,
        }) as unknown as PlatformAuditLogEntry,
    ),
    save: jest.fn(
      async (entity: PlatformAuditLogEntry): Promise<PlatformAuditLogEntry> => {
        if (!entity.id || entity.id === 'will-be-set-on-save') {
          entity.id = 'pa-' + (store.rows.length + 1);
        }
        if (!entity.createdAt) {
          entity.createdAt = new Date();
        }
        store.rows.push(entity);
        return entity;
      },
    ),
    // Minimal QueryBuilder backing PlatformAuditService.list(): returns the
    // store's rows sorted newest-first, sliced to `take`. Filters/cursor are
    // exercised in platform-audit-list.service.spec.ts; here we just prove
    // the controller surfaces the service's page through the API envelope.
    createQueryBuilder: jest.fn(() => {
      let take = Number.MAX_SAFE_INTEGER;
      const qb: MockQueryBuilder = {
        orderBy: jest.fn(() => qb),
        addOrderBy: jest.fn(() => qb),
        take: jest.fn((n: number) => {
          take = n;
          return qb;
        }),
        andWhere: jest.fn(() => qb),
        getMany: jest.fn(async (): Promise<PlatformAuditLogEntry[]> => {
          return [...store.rows]
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
            .slice(0, take);
        }),
      };
      return qb;
    }),
  };
}

const STARTER_LIMITS: OrganizationLimits = {
  maxScreens: 3,
  maxStorageBytes: 1024,
  maxDesigns: 10,
} as unknown as OrganizationLimits;

const STARTER_LIMITS_AFTER: OrganizationLimits = {
  ...STARTER_LIMITS,
  maxScreens: 5,
} as unknown as OrganizationLimits;

function buildController() {
  const store: PlatformAuditStore = { rows: [] };
  const auditRepo = makeAuditRepo(store);
  const audit = new PlatformAuditService(
    auditRepo as unknown as ConstructorParameters<
      typeof PlatformAuditService
    >[0],
  );

  const planLimits: Record<string, OrganizationLimits> = {
    starter: STARTER_LIMITS,
  };
  const settings = {
    getEffectivePlanLimits: jest.fn(() => planLimits),
    updatePlanLimits: jest.fn(async (plan: OrgPlan) => {
      planLimits[plan] = STARTER_LIMITS_AFTER;
      return planLimits;
    }),
    getRetentionDays: jest.fn(() => 30),
    updateRetentionDays: jest.fn(async (days: number) => days),
  } as unknown as PlatformSettingsService;

  const growth = {
    getFunnel: jest.fn(async () => ({
      signupsByChannel: [],
      activation: { totalOrgs: 0, activatedOrgs: 0, activationRate: 0 },
      weeklyActiveFleets: 0,
      freeVsPaidByChannel: [],
      generatedAt: new Date().toISOString(),
    })),
  } as unknown as AdminGrowthService;

  const backfillResult: HlsTokenBackfillResult = {
    examined: 3,
    authored: 2,
    skipped: 5,
    failed: 1,
    remaining: 4,
    dryRun: false,
  };
  const hlsTokenBackfill = {
    backfill: jest.fn(async (): Promise<HlsTokenBackfillResult> => backfillResult),
  } as unknown as HlsTokenBackfillService;

  const controller = new AdminController(settings, audit, growth, hlsTokenBackfill);
  return { controller, store, settings, hlsTokenBackfill, backfillResult };
}

const ACTOR: AuthenticatedAdmin = {
  id: 'admin-1',
  email: 'fixture-account-3@example.invalid',
  displayName: 'Platform Owner',
  totpEnabled: true,
  pendingTotp: false,
};

function makeReq(): Request {
  return {
    ip: '203.0.113.7',
    headers: {},
    socket: { remoteAddress: '203.0.113.7' },
  } as unknown as Request;
}

describe('AdminController — platform-admin audit trail', () => {
  it('writes an EDIT_PLAN_LIMITS row capturing the before/after limits', async () => {
    const { controller, store } = buildController();

    await controller.updatePlanLimits(
      'starter',
      { maxScreens: 5 } as unknown as Parameters<
        AdminController['updatePlanLimits']
      >[1],
      ACTOR,
      makeReq(),
    );

    expect(store.rows).toHaveLength(1);
    const row = store.rows[0]!;
    expect(row.action).toBe(PlatformAuditAction.EDIT_PLAN_LIMITS);
    expect(row.targetType).toBe('platform');
    expect(row.targetId).toBe('starter');
    expect(row.metadata).toMatchObject({
      plan: 'starter',
      before: STARTER_LIMITS,
      after: STARTER_LIMITS_AFTER,
    });
  });

  it('writes an EDIT_RETENTION row capturing the before/after days', async () => {
    const { controller, store } = buildController();

    await controller.updateRetentionDays(
      { days: 90 } as unknown as Parameters<
        AdminController['updateRetentionDays']
      >[0],
      ACTOR,
      makeReq(),
    );

    expect(store.rows).toHaveLength(1);
    const row = store.rows[0]!;
    expect(row.action).toBe(PlatformAuditAction.EDIT_RETENTION);
    expect(row.targetType).toBe('platform');
    expect(row.metadata).toMatchObject({
      before: { days: 30 },
      after: { days: 90 },
    });
  });

  it('GET audit-log returns the recorded entries newest-first via the API envelope', async () => {
    const { controller } = buildController();

    // Two recorded actions become two audit rows.
    await controller.updateRetentionDays(
      { days: 90 } as unknown as Parameters<
        AdminController['updateRetentionDays']
      >[0],
      ACTOR,
      makeReq(),
    );
    await controller.updatePlanLimits(
      'starter',
      { maxScreens: 5 } as unknown as Parameters<
        AdminController['updatePlanLimits']
      >[1],
      ACTOR,
      makeReq(),
    );

    const res = await controller.listAuditLog({ limit: 50 });

    expect(res.success).toBe(true);
    expect(res.data.data).toHaveLength(2);
    // createdAt is serialised to an ISO string on the wire.
    expect(typeof res.data.data[0]!.createdAt).toBe('string');
    expect(res.data.nextCursor).toBeNull();
  });

  it('POST maintenance/hls-token-backfill runs a batch and writes a BACKFILL_HLS_TOKEN_MANIFESTS audit row', async () => {
    const { controller, store, hlsTokenBackfill, backfillResult } = buildController();

    const res = await controller.runHlsTokenBackfill(
      { limit: 100, dryRun: false },
      ACTOR,
      makeReq(),
    );

    // The counters surface through the API envelope…
    expect(res.success).toBe(true);
    expect(res.data).toEqual(backfillResult);
    expect(hlsTokenBackfill.backfill).toHaveBeenCalledWith({
      limit: 100,
      dryRun: false,
    });

    // …and the run is audited with the run counters as the `after` snapshot.
    expect(store.rows).toHaveLength(1);
    const row = store.rows[0]!;
    expect(row.action).toBe(PlatformAuditAction.BACKFILL_HLS_TOKEN_MANIFESTS);
    expect(row.targetType).toBe('platform');
    expect(row.targetId).toBeNull();
    expect(row.actorEmail).toBe(ACTOR.email);
    expect(row.metadata).toMatchObject({ after: backfillResult });
  });
});
