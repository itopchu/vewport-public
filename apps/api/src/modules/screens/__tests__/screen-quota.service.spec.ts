import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { OrgPlan } from '@vewport/shared-types';
import { FindOperator, IsNull, Not } from 'typeorm';
import { ScreenQuotaService } from '../screen-quota.service';

/**
 * Unit coverage for the SINGLE source of truth for paired-display quota usage.
 *
 * Canonical predicate (must stay in lockstep with LimitsGuard's `screens` case
 * and the billing-grace sweep SQL):
 *   - Screens: is_sample = false AND token_hash IS NOT NULL
 *   - Tiles:   token_hash IS NOT NULL (no is_sample column)
 *   - Usage  = paired screens + paired tiles, compared to effectiveScreenLimit.
 */
describe('ScreenQuotaService', () => {
  const ORG = 'org-1';

  /** Assert a FindOperator is the `Not(IsNull())` we expect for paired columns. */
  function isNotNullOperator(value: unknown): boolean {
    return (
      value instanceof FindOperator &&
      // typeorm encodes Not(IsNull()) as a Not operator wrapping an isNull child.
      JSON.stringify(value) === JSON.stringify(Not(IsNull()))
    );
  }

  function makeService(opts: {
    pairedScreens: number;
    pairedTiles: number;
    org?: { plan: OrgPlan; screenAddonQuantity: number } | null;
  }): {
    svc: ScreenQuotaService;
    screenCount: jest.Mock;
    tileCount: jest.Mock;
    orgFindOne: jest.Mock;
  } {
    const screenCount = jest.fn(async () => opts.pairedScreens);
    const tileCount = jest.fn(async () => opts.pairedTiles);
    const orgFindOne = jest.fn(async () =>
      opts.org === undefined
        ? { id: ORG, plan: OrgPlan.FREE, screenAddonQuantity: 0 }
        : opts.org,
    );

    const screenRepo = { count: screenCount } as never;
    const tileRepo = { count: tileCount } as never;
    const orgRepo = { findOne: orgFindOne } as never;

    const svc = new ScreenQuotaService(screenRepo, tileRepo, orgRepo);
    return { svc, screenCount, tileCount, orgFindOne };
  }

  describe('countPairedDisplays', () => {
    it('returns 0 for an all-unpaired org', async () => {
      const { svc } = makeService({ pairedScreens: 0, pairedTiles: 0 });
      await expect(svc.countPairedDisplays(ORG)).resolves.toBe(0);
    });

    it('counts only non-sample paired screens (token NOT NULL, isSample=false) — excludes legacy sample-with-token and unpaired', async () => {
      const { svc, screenCount, tileCount } = makeService({
        pairedScreens: 2,
        pairedTiles: 0,
      });

      await expect(svc.countPairedDisplays(ORG)).resolves.toBe(2);

      // The screen predicate is exactly { org, isSample:false, token NOT NULL } —
      // so a sample screen holding a token, and any unpaired draft, are both
      // excluded by construction (the DB query never returns them). NOTE
      // (ADR 172, adopt-on-pair): every token-mint path now flips isSample to
      // false in the same save, so NEW sample-with-token rows can no longer be
      // created — the isSample:false term stays because LEGACY rows minted
      // before the rule may still exist and must stay excluded.
      const where = screenCount.mock.calls[0][0].where as {
        organizationId: string;
        isSample: boolean;
        tokenHash: unknown;
      };
      expect(where.organizationId).toBe(ORG);
      expect(where.isSample).toBe(false);
      expect(isNotNullOperator(where.tokenHash)).toBe(true);

      // The tile predicate is { org, token NOT NULL } — no isSample column.
      const tileWhere = tileCount.mock.calls[0][0].where as {
        organizationId: string;
        tokenHash: unknown;
      };
      expect(tileWhere.organizationId).toBe(ORG);
      expect('isSample' in tileWhere).toBe(false);
      expect(isNotNullOperator(tileWhere.tokenHash)).toBe(true);
    });

    it('INCLUDES paired tiles in the total (1 paired tile + 1 paired screen = 2)', async () => {
      const { svc } = makeService({ pairedScreens: 1, pairedTiles: 1 });
      await expect(svc.countPairedDisplays(ORG)).resolves.toBe(2);
    });

    it('does NOT filter on `enabled` — a disabled-but-paired display still holds its slot', async () => {
      const { svc, screenCount, tileCount } = makeService({
        pairedScreens: 1,
        pairedTiles: 0,
      });

      await svc.countPairedDisplays(ORG);

      // Neither predicate constrains `enabled` / `status`: a paired display that
      // is disabled or offline is still counted (it occupies the slot until the
      // token is released).
      const screenWhere = screenCount.mock.calls[0][0].where as Record<
        string,
        unknown
      >;
      const tileWhere = tileCount.mock.calls[0][0].where as Record<
        string,
        unknown
      >;
      expect('enabled' in screenWhere).toBe(false);
      expect('status' in screenWhere).toBe(false);
      expect('enabled' in tileWhere).toBe(false);
      expect('status' in tileWhere).toBe(false);
    });
  });

  describe('assertCanPairWithinQuota', () => {
    function makeTxManager(): {
      manager: { query: jest.Mock; getRepository: jest.Mock };
      advisoryCalls: Array<{ sql: string; params: unknown[] }>;
    } {
      const advisoryCalls: Array<{ sql: string; params: unknown[] }> = [];
      // The assert, when given a manager, runs its count via manager-scoped
      // repos AND takes the advisory lock through manager.query. We route the
      // manager-scoped repos back to the same stubs by returning a count that
      // mirrors the service-level stubs is not possible here; instead each test
      // passes NO manager so the service uses its own injected repos (simpler,
      // and still exercises the cap logic which is what we assert).
      const manager = {
        query: jest.fn(async (sql: string, params: unknown[]) => {
          advisoryCalls.push({ sql, params });
          return [];
        }),
        getRepository: jest.fn(),
      };
      return { manager, advisoryCalls };
    }
    void makeTxManager; // documented; the cap tests below run manager-less.

    it('throws ForbiddenException(PlanLimitError) when paired count === cap', async () => {
      // FREE cap is 1. One paired screen already => at cap => block.
      const { svc } = makeService({
        pairedScreens: 1,
        pairedTiles: 0,
        org: { plan: OrgPlan.FREE, screenAddonQuantity: 0 },
      });

      await expect(svc.assertCanPairWithinQuota(ORG)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      // The error carries the structured PLAN_LIMIT_EXCEEDED payload.
      await svc.assertCanPairWithinQuota(ORG).catch((err: unknown) => {
        const resp = (err as ForbiddenException).getResponse() as {
          code: string;
          kind: string;
          limit: number;
          current: number;
        };
        expect(resp.code).toBe('PLAN_LIMIT_EXCEEDED');
        expect(resp.kind).toBe('screens');
        expect(resp.limit).toBe(1);
        expect(resp.current).toBe(1);
      });
    });

    it('passes (no throw) when paired count is below the cap', async () => {
      // FREE cap 1, zero paired => one slot free => allowed.
      const { svc } = makeService({
        pairedScreens: 0,
        pairedTiles: 0,
        org: { plan: OrgPlan.FREE, screenAddonQuantity: 0 },
      });
      await expect(svc.assertCanPairWithinQuota(ORG)).resolves.toBeUndefined();
    });

    it('takes the per-org advisory lock in the SCRN namespace when a manager is supplied, and counts through it', async () => {
      // With a manager, the assert must take pg_advisory_xact_lock(SCRN, org)
      // and count via the manager-scoped repos. Route those repos to stubs that
      // report one free slot so the assert passes.
      const advisoryCalls: Array<{ sql: string; params: unknown[] }> = [];
      const mgrScreenCount = jest.fn(async () => 0);
      const mgrTileCount = jest.fn(async () => 0);
      const org = { id: ORG, plan: OrgPlan.FREE, screenAddonQuantity: 0 };
      // The assert reads the org AND both counts through the transactional
      // manager; route each entity's repo to the right stub by class name.
      const manager = {
        query: jest.fn(async (sql: string, params: unknown[]) => {
          advisoryCalls.push({ sql, params });
          return [];
        }),
        getRepository: jest.fn((entity: { name: string }) => {
          if (entity.name === 'VideoWallTile') return { count: mgrTileCount };
          if (entity.name === 'Organization') {
            return { findOne: jest.fn(async () => org) };
          }
          return { count: mgrScreenCount };
        }),
      };
      const { svc } = makeService({
        pairedScreens: 99, // service-level repos must NOT be consulted here
        pairedTiles: 99,
        org,
      });

      await expect(
        svc.assertCanPairWithinQuota(ORG, manager as never),
      ).resolves.toBeUndefined();

      expect(advisoryCalls).toHaveLength(1);
      expect(advisoryCalls[0].sql).toContain('pg_advisory_xact_lock');
      expect(advisoryCalls[0].params).toEqual([expect.any(Number), ORG]);
      // Counting went through the transactional repos, not the injected ones.
      expect(mgrScreenCount).toHaveBeenCalledTimes(1);
      expect(mgrTileCount).toHaveBeenCalledTimes(1);
    });

    it('ENTERPRISE (MAX_SAFE_INTEGER cap) never blocks and never counts/locks', async () => {
      const screenCount = jest.fn(async () => 0);
      const tileCount = jest.fn(async () => 0);
      const advisoryCalls: Array<unknown> = [];
      const entOrg = { id: ORG, plan: OrgPlan.ENTERPRISE, screenAddonQuantity: 0 };
      const manager = {
        query: jest.fn(async () => {
          advisoryCalls.push(1);
          return [];
        }),
        // The org is resolved through the manager; route it. The cap then
        // short-circuits BEFORE any lock or count.
        getRepository: jest.fn((entity: { name: string }) =>
          entity.name === 'Organization'
            ? { findOne: jest.fn(async () => entOrg) }
            : { count: jest.fn(async () => 0) },
        ),
      };
      const svc = new ScreenQuotaService(
        { count: screenCount } as never,
        { count: tileCount } as never,
        { findOne: jest.fn(async () => entOrg) } as never,
      );

      await expect(
        svc.assertCanPairWithinQuota(ORG, manager as never),
      ).resolves.toBeUndefined();
      // Short-circuit before any lock or count.
      expect(advisoryCalls).toHaveLength(0);
      expect(screenCount).not.toHaveBeenCalled();
      expect(tileCount).not.toHaveBeenCalled();
    });
  });
});
