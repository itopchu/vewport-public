import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BillingPlan, OrgPlan, type PlanLimitError } from '@vewport/shared-types';
import { CHECK_LIMIT_KEY } from '../../decorators/check-limit.decorator';
import { LimitsGuard } from '../limits.guard';
import type { Organization } from '../../../modules/organizations/entities/organization.entity';

function makeCtx(options: {
  metadata?: { kind: string; incomingSizeHeader?: string };
  orgId?: string;
  headers?: Record<string, string | undefined>;
}): ExecutionContext {
  const handler = () => undefined;
  const cls = class {};
  const req = {
    orgId: options.orgId ?? 'org-1',
    headers: options.headers ?? {},
  };
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    getType: () => 'http',
    getArgs: () => [],
    getArgByIndex: () => undefined,
    switchToRpc: () => ({}) as never,
    switchToWs: () => ({}) as never,
  } as unknown as ExecutionContext;
}

function makeReflectorWith(metadata: unknown): Reflector {
  const r = new Reflector();
  jest.spyOn(r, 'getAllAndOverride').mockImplementation((key: unknown) => {
    if (key === CHECK_LIMIT_KEY) return metadata;
    return undefined;
  });
  return r;
}

function makeOrg(partial: Partial<Organization>): Organization {
  return {
    id: 'org-1',
    name: 'Acme',
    slug: 'acme',
    branding: null,
    plan: OrgPlan.FREE,
    settings: {},
    // The guard recomputes limits from the plan (+ custom quantities), so this
    // snapshot is irrelevant to enforcement — kept only to satisfy the type.
    limits: { maxScreens: 1, maxStorage: 100, maxDesigns: 0, maxPreviewRecordings: 0 },
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    stripePriceId: null,
    screenAddonQuantity: 0,
    seatAddonQuantity: 0,
    referralStorageBonusMb: 0,
    freeExpiresAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    memberships: [],
    ...partial,
  } as Organization;
}

interface RepoOverrides {
  screens?: number;
  designs?: number;
  storageBytes?: number;
  previewRecordings?: number;
}

function buildGuard(opts: {
  metadata: unknown;
  org: Organization;
  counts?: RepoOverrides;
}): LimitsGuard {
  const counts: Required<RepoOverrides> = {
    screens: opts.counts?.screens ?? 0,
    designs: opts.counts?.designs ?? 0,
    storageBytes: opts.counts?.storageBytes ?? 0,
    previewRecordings: opts.counts?.previewRecordings ?? 0,
  };

  const orgRepo = { findOne: jest.fn(async () => opts.org) };
  const screenRepo = { count: jest.fn(async () => counts.screens) };
  const designRepo = { count: jest.fn(async () => counts.designs) };
  const previewRecordingRepo = {
    count: jest.fn(async () => counts.previewRecordings),
  };
  // Storage is now resolved by StorageUsageService (media + structural bytes).
  const storageUsage = { usedBytes: jest.fn(async () => counts.storageBytes) };
  // The `screens` kind now delegates to ScreenQuotaService.countPairedDisplays
  // (paired screens + paired tiles) instead of a raw screenRepo.count. The stub
  // returns the same `counts.screens` figure so the existing cap assertions hold.
  const screenQuota = {
    countPairedDisplays: jest.fn(async () => counts.screens),
  };

  return new LimitsGuard(
    makeReflectorWith(opts.metadata),
    orgRepo as never,
    screenRepo as never,
    designRepo as never,
    previewRecordingRepo as never,
    storageUsage as never,
    screenQuota as never,
  );
}

describe('LimitsGuard', () => {
  it('1) FREE plan blocks 2nd screen creation', async () => {
    const guard = buildGuard({
      metadata: { kind: 'screens' },
      org: makeOrg({ plan: OrgPlan.FREE }),
      counts: { screens: 1 },
    });
    const ctx = makeCtx({ metadata: { kind: 'screens' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('2) STARTER plan allows up to its effective cap (3 nominal + 1 paid bonus = 4) and blocks at it', async () => {
    const ctx = makeCtx({ metadata: { kind: 'screens' } });
    const below = buildGuard({
      metadata: { kind: 'screens' },
      org: makeOrg({ plan: OrgPlan.STARTER }),
      counts: { screens: 3 }, // 3 < 4 → allowed (the +1 bonus grants headroom)
    });
    await expect(below.canActivate(ctx)).resolves.toBe(true);

    const atCap = buildGuard({
      metadata: { kind: 'screens' },
      org: makeOrg({ plan: OrgPlan.STARTER }),
      counts: { screens: 4 },
    });
    await expect(atCap.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('3) Guard throws ForbiddenException with correct payload', async () => {
    const guard = buildGuard({
      metadata: { kind: 'screens' },
      org: makeOrg({ plan: OrgPlan.FREE }),
      counts: { screens: 1 },
    });
    const ctx = makeCtx({ metadata: { kind: 'screens' } });

    let thrown: unknown;
    try {
      await guard.canActivate(ctx);
    } catch (err: unknown) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ForbiddenException);
    const payload = (thrown as ForbiddenException).getResponse() as PlanLimitError;
    expect(payload.code).toBe('PLAN_LIMIT_EXCEEDED');
    expect(payload.kind).toBe('screens');
    expect(payload.limit).toBe(1);
    expect(payload.current).toBe(1);
    expect(payload.plan).toBe(BillingPlan.FREE);
    expect(payload.upgradePath).toBe('/billing?suggested=' + BillingPlan.STARTER);
  });

  it('4) Guard is bypassed when no @CheckLimit metadata', async () => {
    const guard = buildGuard({
      metadata: undefined,
      org: makeOrg({ plan: OrgPlan.FREE }),
      counts: { screens: 99 },
    });
    const ctx = makeCtx({ metadata: undefined });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  // The 'teamMembers' kind no longer exists — team membership is unlimited on
  // every plan (ADR-174). Coverage of the removal lives in
  // members.service.unlimited-members.spec.ts.

  it('designs — UNLIMITED on every plan (guard passes even at a huge count)', async () => {
    const guard = buildGuard({
      metadata: { kind: 'designs' },
      org: makeOrg({ plan: OrgPlan.FREE }),
      counts: { designs: 100_000 },
    });
    const ctx = makeCtx({ metadata: { kind: 'designs' } });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('previewRecordings — UNLIMITED on every plan (governed by storage, not count)', async () => {
    const guard = buildGuard({
      metadata: { kind: 'previewRecordings' },
      org: makeOrg({ plan: OrgPlan.FREE }),
      counts: { previewRecordings: 100_000 },
    });
    const ctx = makeCtx({ metadata: { kind: 'previewRecordings' } });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('storageBytes uses Content-Length to reject an oversized upload (FREE = 100 MB)', async () => {
    const guard = buildGuard({
      metadata: { kind: 'storageBytes', incomingSizeHeader: 'content-length' },
      org: makeOrg({ plan: OrgPlan.FREE }),
      counts: { storageBytes: 0 },
    });
    // FREE storage = 100 MB. A 200 MB incoming upload exceeds it.
    const ctx = makeCtx({
      metadata: { kind: 'storageBytes', incomingSizeHeader: 'content-length' },
      headers: { 'content-length': String(200 * 1024 * 1024) },
    });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('storageBytes — the referral storage bonus grows the byte budget (+1000 MB = +1 GB)', async () => {
    // STARTER base storage = 5000 MB. Usage of 5500 MB + a 100 MB upload
    // exceeds the base budget, but fits inside the referral-boosted 6000 MB.
    const MB = 1024 * 1024;
    const meta = { kind: 'storageBytes', incomingSizeHeader: 'content-length' };
    const ctx = makeCtx({
      metadata: meta,
      headers: { 'content-length': String(100 * MB) },
    });

    const withoutBonus = buildGuard({
      metadata: meta,
      org: makeOrg({ plan: OrgPlan.STARTER }),
      counts: { storageBytes: 5_500 * MB },
    });
    await expect(withoutBonus.canActivate(ctx)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    const withBonus = buildGuard({
      metadata: meta,
      org: makeOrg({ plan: OrgPlan.STARTER, referralStorageBonusMb: 1000 }),
      counts: { storageBytes: 5_500 * MB },
    });
    await expect(withBonus.canActivate(ctx)).resolves.toBe(true);
  });

  // ── CUSTOM tier: caps derive from purchased quantities ──────────────────────

  it('CUSTOM screens — cap equals the purchased screen-units + 1 paid bonus', async () => {
    const ctx = makeCtx({ metadata: { kind: 'screens' } });
    const below = buildGuard({
      metadata: { kind: 'screens' },
      org: makeOrg({ plan: OrgPlan.CUSTOM, screenAddonQuantity: 5 }),
      counts: { screens: 5 }, // 5 < 6 (5 purchased + 1 bonus) → allowed
    });
    await expect(below.canActivate(ctx)).resolves.toBe(true);

    const atCap = buildGuard({
      metadata: { kind: 'screens' },
      org: makeOrg({ plan: OrgPlan.CUSTOM, screenAddonQuantity: 5 }),
      counts: { screens: 6 },
    });
    let thrown: unknown;
    try {
      await atCap.canActivate(ctx);
    } catch (err: unknown) {
      thrown = err;
      const payload = (err as ForbiddenException).getResponse() as PlanLimitError;
      expect(payload.limit).toBe(6);
      expect(payload.plan).toBe(BillingPlan.CUSTOM);
    }
    expect(thrown).toBeInstanceOf(ForbiddenException);
  });

  it('named tiers ignore screenAddonQuantity — no overage extension', async () => {
    // A Starter org with a stray add-on quantity is still capped at 4 (3
    // nominal + 1 paid bonus; named tiers are fixed bundles now; overage
    // means upgrading or going Custom).
    const guard = buildGuard({
      metadata: { kind: 'screens' },
      org: makeOrg({ plan: OrgPlan.STARTER, screenAddonQuantity: 99 }),
      counts: { screens: 4 },
    });
    const ctx = makeCtx({ metadata: { kind: 'screens' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });

  // ── screens cap counts PAIRED displays via the canonical helper ─────────────

  it('screens cap delegates to ScreenQuotaService.countPairedDisplays (paired basis), not a raw screenRepo.count', async () => {
    // A FREE org (cap 1) with zero PAIRED displays must NOT be blocked — the
    // guard now asks the single canonical paired-count helper, which counts
    // paired non-sample screens + paired tiles (not created drafts).
    const org = makeOrg({ plan: OrgPlan.FREE });
    const screenRepo = { count: jest.fn(async () => 0) };
    const screenQuota = { countPairedDisplays: jest.fn(async () => 0) };
    const guard = new LimitsGuard(
      makeReflectorWith({ kind: 'screens' }),
      { findOne: jest.fn(async () => org) } as never,
      screenRepo as never,
      { count: jest.fn(async () => 0) } as never,
      { count: jest.fn(async () => 0) } as never,
      { usedBytes: jest.fn(async () => 0) } as never,
      screenQuota as never,
    );
    const ctx = makeCtx({ metadata: { kind: 'screens' } });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    // The paired-count helper is the source of truth; the raw repo count is
    // never used for the screens kind any more.
    expect(screenQuota.countPairedDisplays).toHaveBeenCalledWith('org-1');
    expect(screenRepo.count).not.toHaveBeenCalled();
  });
});
