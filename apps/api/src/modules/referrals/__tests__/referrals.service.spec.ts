import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository, SelectQueryBuilder } from 'typeorm';
import { OrgPlan } from '@vewport/shared-types';
import type { ReferralReward } from '@vewport/shared-types';
import { ReferralsService } from '../referrals.service';
import type { Referral } from '../entities/referral.entity';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { EnvConfig } from '../../../config/app.config';

/**
 * Unit coverage for the referral service:
 *  - the share-code alphabet (no visually ambiguous glyphs) + length, the
 *    anti-typo property the whole "type your code" UX depends on;
 *  - the reward-sweep candidate query's orderBy criteria (the regression that
 *    crashed every scheduler tick in prod — see below);
 *  - grantReward's perk mechanics: the paid-org storage perk accumulates on
 *    the dedicated `referralStorageBonusMb` column (MB, 1 GB = 1000 MB) and
 *    NEVER touches the enforcement-dead `limits` jsonb snapshot (the defect
 *    the orderBy fix would otherwise have activated); the FREE-org
 *    free-period extension is unchanged.
 *
 * The DEEPER sweep semantics (locking, cap checks, idempotency) have no
 * integration suite today — an earlier version of this header claimed one
 * existed, which is exactly why the orderBy defect shipped unnoticed. The
 * regression below pins the query-builder inputs; the full lock/cap behaviour
 * still needs a real-database suite (tracked as a follow-up).
 */
describe('ReferralsService.generateCode', () => {
  const ALLOWED = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]+$/;

  it('produces an 8-character code', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(ReferralsService.generateCode()).toHaveLength(8);
    }
  });

  it('only uses the unambiguous alphabet (no 0, O, 1, I, or L)', () => {
    for (let i = 0; i < 500; i += 1) {
      const code = ReferralsService.generateCode();
      expect(code).toMatch(ALLOWED);
      expect(code).not.toMatch(/[01OIL]/);
    }
  });

  it('is non-deterministic across draws (not a constant)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      seen.add(ReferralsService.generateCode());
    }
    // 50 draws over a 32^8 space collapsing to one value would be a bug.
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('ReferralsService.qualifyAndReward — candidate query', () => {
  /**
   * REGRESSION (prod boot error, fixed 2026-07-16): the sweep combines
   * `.take(SWEEP_BATCH)` with an innerJoin, which puts TypeORM 0.3 on its
   * distinct-ids pagination path. That path resolves the `.orderBy()` argument
   * through entity METADATA (findColumnWithPropertyPath), so it must be the
   * PROPERTY path `r.createdAt` — the raw column name `r.created_at` resolves
   * to no property and throws `TypeError: Cannot read properties of undefined
   * (reading 'databaseName')` while BUILDING the query, on every scheduler
   * tick ('first reward sweep failed: …'), regardless of table contents.
   *
   * The TypeError itself only reproduces against live TypeORM metadata, so
   * this spec pins the query-builder INPUTS (the property-path orderBy) and
   * proves the sweep completes cleanly with zero candidates — the exact shape
   * of the hourly dark-feature tick in prod.
   */
  interface QbCapture {
    orderByCalls: Array<{ sort: string; order?: 'ASC' | 'DESC' }>;
    takeCalls: number[];
  }

  function makeService(): { service: ReferralsService; cap: QbCapture } {
    const cap: QbCapture = { orderByCalls: [], takeCalls: [] };

    const qb: Partial<SelectQueryBuilder<Referral>> = {
      innerJoin: (() => qb) as unknown as SelectQueryBuilder<Referral>['innerJoin'],
      where: (() => qb) as unknown as SelectQueryBuilder<Referral>['where'],
      andWhere: (() => qb) as unknown as SelectQueryBuilder<Referral>['andWhere'],
      orderBy: ((sort: string, order?: 'ASC' | 'DESC') => {
        cap.orderByCalls.push({ sort, order });
        return qb;
      }) as unknown as SelectQueryBuilder<Referral>['orderBy'],
      take: ((n: number) => {
        cap.takeCalls.push(n);
        return qb;
      }) as unknown as SelectQueryBuilder<Referral>['take'],
      async getMany(): Promise<Referral[]> {
        return [];
      },
    };

    const referralRepo: Partial<Repository<Referral>> = {
      createQueryBuilder: (() =>
        qb as SelectQueryBuilder<Referral>) as Repository<Referral>['createQueryBuilder'],
    };
    const orgRepo: Partial<Repository<Organization>> = {};
    const dataSource: Partial<DataSource> = {
      transaction: (async (): Promise<never> => {
        throw new Error('no candidates — the sweep must not open a transaction');
      }) as unknown as DataSource['transaction'],
    };
    const configValues: Record<string, string | number> = {
      MARKETING_URL: 'https://vewport.com',
      REFERRAL_MAX_REWARDS: 10,
      REFERRAL_REWARD_MONTHS: 1,
    };
    const config = {
      get: (key: string): string | number | undefined => configValues[key],
    } as unknown as ConfigService<EnvConfig, true>;

    const service = new ReferralsService(
      referralRepo as Repository<Referral>,
      orgRepo as Repository<Organization>,
      dataSource as DataSource,
      config,
    );
    return { service, cap };
  }

  it('orders by the createdAt PROPERTY path, never the raw created_at column', async () => {
    const { service, cap } = makeService();

    await service.qualifyAndReward();

    expect(cap.orderByCalls).toEqual([{ sort: 'r.createdAt', order: 'ASC' }]);
    // The batch cap must stay — removing .take() would load unbounded rows.
    expect(cap.takeCalls).toHaveLength(1);
  });

  it('returns a clean zero-work result when nothing is due (the hourly dark-feature tick)', async () => {
    const { service } = makeService();

    const result = await service.qualifyAndReward();

    expect(result).toEqual({ examined: 0, rewarded: 0, voided: 0, errors: [] });
  });

  describe('grantReward — perk mechanics (paid storage column, FREE period extension)', () => {
    type GrantReward = (org: Organization, now: Date) => ReferralReward;

    /** Typed access to the private method — no `any`, no behaviour change. */
    function grantOn(service: ReferralsService): GrantReward {
      const target = service as unknown as { grantReward: GrantReward };
      return target.grantReward.bind(service);
    }

    function makeOrgRow(partial: Partial<Organization>): Organization {
      return {
        id: 'org-1',
        plan: OrgPlan.STARTER,
        // Deliberately a realistic MB-denominated snapshot: grantReward must
        // leave it byte-for-byte alone (it is enforcement-dead AND writing
        // byte amounts into it corrupts the MB unit).
        limits: {
          maxScreens: 3,
          maxStorage: 5_000,
          maxDesigns: Number.MAX_SAFE_INTEGER,
          maxPreviewRecordings: Number.MAX_SAFE_INTEGER,
        },
        referralStorageBonusMb: 0,
        freeExpiresAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        ...partial,
      } as Organization;
    }

    const NOW = new Date('2026-07-16T12:00:00.000Z');

    it('paid org: +1000 MB on referralStorageBonusMb, reward {kind: storage_mb, amount: 1000}', () => {
      const { service } = makeService();
      const org = makeOrgRow({ plan: OrgPlan.STARTER });

      const reward = grantOn(service)(org, NOW);

      expect(reward).toEqual({ kind: 'storage_mb', amount: 1000 });
      expect(org.referralStorageBonusMb).toBe(1000);
    });

    it('paid org: org.limits jsonb snapshot is NEVER touched (same reference, same values)', () => {
      const { service } = makeService();
      const org = makeOrgRow({ plan: OrgPlan.PROFESSIONAL });
      const limitsRef = org.limits;
      const limitsSnapshot = { ...org.limits };

      grantOn(service)(org, NOW);

      expect(org.limits).toBe(limitsRef); // not even replaced
      expect(org.limits).toEqual(limitsSnapshot); // and value-identical
      expect(org.freeExpiresAt).toBeNull(); // paid branch leaves the period alone
    });

    it('paid org: repeat grants accumulate (2 referrals ⇒ 2000 MB)', () => {
      const { service } = makeService();
      const org = makeOrgRow({ plan: OrgPlan.CUSTOM });

      grantOn(service)(org, NOW);
      grantOn(service)(org, NOW);

      expect(org.referralStorageBonusMb).toBe(2000);
    });

    it('paid org: a legacy row with an unset column is treated as 0 (⇒ 1000)', () => {
      const { service } = makeService();
      const org = makeOrgRow({
        plan: OrgPlan.STARTER,
        referralStorageBonusMb: undefined as unknown as number,
      });

      grantOn(service)(org, NOW);

      expect(org.referralStorageBonusMb).toBe(1000);
    });

    it('FREE org: extends freeExpiresAt by REFERRAL_REWARD_MONTHS from the later of now/expiry — storage column untouched', () => {
      const { service } = makeService(); // REFERRAL_REWARD_MONTHS = 1
      const futureExpiry = new Date('2026-08-01T00:00:00.000Z');
      const org = makeOrgRow({
        plan: OrgPlan.FREE,
        freeExpiresAt: futureExpiry,
      });

      const reward = grantOn(service)(org, NOW);

      expect(reward).toEqual({ kind: 'free_period_months', amount: 1 });
      // Stacks from the CURRENT (future) expiry, never shortening it.
      expect(org.freeExpiresAt?.toISOString()).toBe('2026-09-01T00:00:00.000Z');
      expect(org.referralStorageBonusMb).toBe(0);
    });

    it('FREE org with a lapsed expiry: extends from NOW instead', () => {
      const { service } = makeService();
      const org = makeOrgRow({
        plan: OrgPlan.FREE,
        freeExpiresAt: new Date('2026-06-01T00:00:00.000Z'), // already lapsed
      });

      grantOn(service)(org, NOW);

      expect(org.freeExpiresAt?.toISOString()).toBe('2026-08-16T12:00:00.000Z');
    });
  });
});
