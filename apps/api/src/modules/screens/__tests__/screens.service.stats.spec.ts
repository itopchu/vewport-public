import 'reflect-metadata';
import { InternalServerErrorException } from '@nestjs/common';
import { ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService, type ScreenOwnershipScope } from '../screens.service';

/**
 * Unit tests for {@link ScreensService.getStats} (fleet-wide status tally).
 *
 * The stats path runs TWO query builders against the screen repository:
 *  1. a grouped per-status count — `.select/.addSelect/.groupBy/.getRawMany()`
 *  2. a small "needs attention" count — chained `.where/.andWhere/.getCount()`
 *
 * We hand back a recording fluent builder for each `createQueryBuilder` call so
 * the test can assert the exact predicates the service installed (tenant id,
 * ownership clause, enabled+error attention filter) AND the tally math, without
 * a live DB. Mirrors the stub style of screens.service.find.spec.ts.
 *
 * (The pre-P7 `scope` slice — standalone vs video-wall-owned screens — was
 * removed with the tile cutover: every screen is standalone now, so the tally
 * always covers the whole screen fleet.)
 */
describe('ScreensService — getStats', () => {
  /** Records every chained call (method + first SQL/param arg) for assertions. */
  interface CallLog {
    where: Array<[string, Record<string, unknown> | undefined]>;
    andWhere: Array<[string, Record<string, unknown> | undefined]>;
    select: string[];
    addSelect: string[];
    groupBy: string[];
  }

  type RecordingBuilder = Record<string, unknown> & { __log: CallLog };

  function makeBuilder(result: {
    rawMany?: Array<{ status: ScreenStatus; count: string }>;
    count?: number;
  }): RecordingBuilder {
    const log: CallLog = {
      where: [],
      andWhere: [],
      select: [],
      addSelect: [],
      groupBy: [],
    };
    const qb = { __log: log } as RecordingBuilder;
    const passthrough = ['leftJoin', 'orderBy', 'skip', 'take'] as const;
    for (const m of passthrough) {
      qb[m] = jest.fn(() => qb);
    }
    qb.where = jest.fn((sql: string, params?: Record<string, unknown>) => {
      log.where.push([sql, params]);
      return qb;
    });
    qb.andWhere = jest.fn((sql: string, params?: Record<string, unknown>) => {
      log.andWhere.push([sql, params]);
      return qb;
    });
    qb.select = jest.fn((sql: string) => {
      log.select.push(sql);
      return qb;
    });
    qb.addSelect = jest.fn((sql: string) => {
      log.addSelect.push(sql);
      return qb;
    });
    qb.groupBy = jest.fn((sql: string) => {
      log.groupBy.push(sql);
      return qb;
    });
    qb.getRawMany = jest.fn(async () => result.rawMany ?? []);
    qb.getCount = jest.fn(async () => result.count ?? 0);
    return qb;
  }

  /**
   * Construct a ScreensService whose only live dependency is the screen
   * repository. `createQueryBuilder` returns the supplied builders in call
   * order. Returns the service plus the list of builders handed out so the
   * test can inspect the recorded calls.
   */
  function makeService(builders: RecordingBuilder[]): {
    svc: ScreensService;
    handedOut: RecordingBuilder[];
  } {
    const handedOut: RecordingBuilder[] = [];
    let idx = 0;
    const screenRepo = {
      createQueryBuilder: jest.fn(() => {
        const b = builders[idx] ?? builders[builders.length - 1];
        idx += 1;
        handedOut.push(b);
        return b;
      }),
    } as unknown as Repository<Screen>;

    const svc = new ScreensService(
      screenRepo,
      {} as never, // videoWallRepo
      {} as never,
      {} as never, // sites
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      {} as never, // config
      {} as never, // alertRepo (P2)
      undefined, // pairingBurstAlert (@Optional)
      // getStats adds a `paired` field = canonical paired-display count. A fixed
      // stub (2) lets the assertions prove getStats surfaces it ORG-WIDE,
      // independent of the per-status breakdown the query builders compute.
      {
        countPairedDisplays: jest.fn(async () => 2),
        assertCanPairWithinQuota: jest.fn(async () => undefined),
      } as unknown as never, // screenQuota (@Optional)
    );
    return { svc, handedOut };
  }

  it('returns the correct per-status tally, total, and attention subset', async () => {
    const statusBuilder = makeBuilder({
      rawMany: [
        { status: ScreenStatus.ONLINE, count: '4' },
        { status: ScreenStatus.OFFLINE, count: '2' },
        { status: ScreenStatus.ERROR, count: '3' },
        { status: ScreenStatus.PAIRING, count: '1' },
      ],
    });
    const attentionBuilder = makeBuilder({ count: 2 });
    const { svc } = makeService([statusBuilder, attentionBuilder]);

    const stats = await svc.getStats('org-1');

    expect(stats).toEqual({
      total: 10,
      online: 4,
      offline: 2,
      pairing: 1,
      error: 3,
      attention: 2,
      // ORG-WIDE paired-display count from the canonical helper (stubbed 2).
      paired: 2,
    });
    // attention must never exceed error.
    expect(stats.attention).toBeLessThanOrEqual(stats.error);
    // Grouped query shape: one COUNT(*) grouped by status.
    expect(statusBuilder.__log.select).toContain('s.status');
    expect(statusBuilder.__log.addSelect).toContain('COUNT(*)');
    expect(statusBuilder.__log.groupBy).toContain('s.status');
  });

  it('defaults any missing status bucket to 0 and coerces count strings', async () => {
    // Only ONLINE present; every other bucket must default to 0.
    const statusBuilder = makeBuilder({
      rawMany: [{ status: ScreenStatus.ONLINE, count: '5' }],
    });
    const attentionBuilder = makeBuilder({ count: 0 });
    const { svc } = makeService([statusBuilder, attentionBuilder]);

    const stats = await svc.getStats('org-1');

    expect(stats).toEqual({
      total: 5,
      online: 5,
      offline: 0,
      pairing: 0,
      error: 0,
      attention: 0,
      paired: 2,
    });
    expect(typeof stats.total).toBe('number');
  });

  it('is tenant-isolated — every builder filters on organizationId', async () => {
    const statusBuilder = makeBuilder({ rawMany: [] });
    const attentionBuilder = makeBuilder({ count: 0 });
    const { svc } = makeService([statusBuilder, attentionBuilder]);

    await svc.getStats('org-xyz');

    for (const b of [statusBuilder, attentionBuilder]) {
      const orgClause = b.__log.where.find(([sql]) =>
        sql.includes('s.organizationId = :orgId'),
      );
      expect(orgClause).toBeDefined();
      expect(orgClause?.[1]).toEqual({ orgId: 'org-xyz' });
    }
  });

  it('adds no fleet-slice clause — the tally always covers the whole screen fleet', async () => {
    const statusBuilder = makeBuilder({ rawMany: [] });
    const attentionBuilder = makeBuilder({ count: 0 });
    const { svc } = makeService([statusBuilder, attentionBuilder]);

    await svc.getStats('org-1');

    // The status tally has NO extra andWhere at all (org filter only), and the
    // attention count adds exactly its two documented clauses — nothing ever
    // slices the fleet (e.g. by wall membership; wall panels are tiles, not
    // screens, since the P7 cutover).
    expect(statusBuilder.__log.andWhere).toHaveLength(0);
    const attentionClauses = attentionBuilder.__log.andWhere.map(([sql]) => sql);
    expect(attentionClauses).toEqual([
      's.enabled = :enabled',
      's.status = :errorStatus',
    ]);
  });

  it('applies the per-client ownership clause for a non-superadmin caller', async () => {
    const statusBuilder = makeBuilder({ rawMany: [] });
    const attentionBuilder = makeBuilder({ count: 0 });
    const { svc } = makeService([statusBuilder, attentionBuilder]);
    const ownership: ScreenOwnershipScope = {
      userId: 'user-7',
      isSuperAdmin: false,
    };

    await svc.getStats('org-1', ownership);

    for (const b of [statusBuilder, attentionBuilder]) {
      const ownerClause = b.__log.andWhere.find(([sql]) =>
        sql.includes('s.createdByUserId = :ownerId OR s.createdByUserId IS NULL'),
      );
      expect(ownerClause).toBeDefined();
      expect(ownerClause?.[1]).toEqual({ ownerId: 'user-7' });
    }
  });

  it('bypasses the ownership clause for a SUPER_ADMIN caller', async () => {
    const statusBuilder = makeBuilder({ rawMany: [] });
    const attentionBuilder = makeBuilder({ count: 0 });
    const { svc } = makeService([statusBuilder, attentionBuilder]);
    const ownership: ScreenOwnershipScope = {
      userId: 'super-1',
      isSuperAdmin: true,
    };

    await svc.getStats('org-1', ownership);

    for (const b of [statusBuilder, attentionBuilder]) {
      const ownerClause = b.__log.andWhere.find(([sql]) =>
        sql.includes('s.createdByUserId'),
      );
      expect(ownerClause).toBeUndefined();
    }
  });

  it('counts attention only as enabled AND error screens', async () => {
    const statusBuilder = makeBuilder({
      rawMany: [{ status: ScreenStatus.ERROR, count: '6' }],
    });
    const attentionBuilder = makeBuilder({ count: 4 });
    const { svc } = makeService([statusBuilder, attentionBuilder]);

    const stats = await svc.getStats('org-1');

    const attentionClauses = attentionBuilder.__log.andWhere;
    const enabledClause = attentionClauses.find(([sql]) =>
      sql.includes('s.enabled = :enabled'),
    );
    const errorClause = attentionClauses.find(([sql]) =>
      sql.includes('s.status = :errorStatus'),
    );
    expect(enabledClause?.[1]).toEqual({ enabled: true });
    expect(errorClause?.[1]).toEqual({ errorStatus: ScreenStatus.ERROR });
    // 4 attention <= 6 error.
    expect(stats.attention).toBe(4);
    expect(stats.attention).toBeLessThanOrEqual(stats.error);
  });

  it('wraps a repository failure in InternalServerErrorException', async () => {
    const failing = makeBuilder({});
    (failing.getRawMany as jest.Mock).mockRejectedValueOnce(
      new Error('db is down'),
    );
    const { svc } = makeService([failing]);

    await expect(svc.getStats('org-1')).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});
