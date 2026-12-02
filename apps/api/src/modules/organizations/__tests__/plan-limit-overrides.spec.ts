import 'reflect-metadata';
import { OrgPlan } from '@vewport/shared-types';
import {
  defaultLimitsFor,
  effectiveLimitsFor,
  effectiveScreenLimit,
  getEffectivePlanLimits,
  setPlanLimitOverrides,
} from '../organizations.service';
import type { Organization } from '../entities/organization.entity';

describe('plan-limit overrides', () => {
  afterEach(() => {
    setPlanLimitOverrides({}); // never leak an override into other suites
  });

  it('defaults are unchanged when no override is set', () => {
    setPlanLimitOverrides({});
    const free = defaultLimitsFor(OrgPlan.FREE);
    expect(free.maxScreens).toBe(1); // shipped FREE default
    expect(free.maxDesigns).toBe(Number.MAX_SAFE_INTEGER); // designs unlimited on every plan
  });

  it('an override replaces only the given fields, others fall back', () => {
    const base = defaultLimitsFor(OrgPlan.STARTER);
    setPlanLimitOverrides({ [OrgPlan.STARTER]: { maxScreens: 99 } });
    const eff = defaultLimitsFor(OrgPlan.STARTER);
    expect(eff.maxScreens).toBe(99);
    expect(eff.maxStorage).toBe(base.maxStorage); // untouched
    expect(eff.maxDesigns).toBe(base.maxDesigns);
    // Other plans are unaffected.
    expect(defaultLimitsFor(OrgPlan.FREE).maxScreens).toBe(1);
  });

  it('getEffectivePlanLimits reflects overrides for every plan', () => {
    setPlanLimitOverrides({ [OrgPlan.PROFESSIONAL]: { maxStorage: 42_000 } });
    const all = getEffectivePlanLimits();
    expect(all[OrgPlan.PROFESSIONAL].maxStorage).toBe(42_000);
    expect(Object.keys(all).sort()).toEqual(
      [...Object.values(OrgPlan)].sort(),
    );
  });

  it('clearing overrides restores the shipped defaults', () => {
    setPlanLimitOverrides({ [OrgPlan.FREE]: { maxScreens: 1000 } });
    expect(defaultLimitsFor(OrgPlan.FREE).maxScreens).toBe(1000);
    setPlanLimitOverrides(null);
    expect(defaultLimitsFor(OrgPlan.FREE).maxScreens).toBe(1);
  });

  it('returns a fresh object (callers can mutate without poisoning state)', () => {
    const a = defaultLimitsFor(OrgPlan.FREE);
    a.maxScreens = -1;
    expect(defaultLimitsFor(OrgPlan.FREE).maxScreens).toBe(1);
  });
});

describe('effectiveScreenLimit', () => {
  afterEach(() => {
    setPlanLimitOverrides({}); // never leak an override into other suites
  });

  const org = (
    plan: OrgPlan,
    screenAddonQuantity: number,
  ): Pick<Organization, 'plan' | 'screenAddonQuantity'> =>
    ({ plan, screenAddonQuantity }) as Organization;

  it('named tiers are fixed bundles (+1 paid bonus) — the screen add-on does NOT extend them', () => {
    expect(effectiveScreenLimit(org(OrgPlan.STARTER, 0))).toBe(4); // 3 nominal + 1 bonus
    expect(effectiveScreenLimit(org(OrgPlan.STARTER, 2))).toBe(4); // add-on ignored
    expect(effectiveScreenLimit(org(OrgPlan.PROFESSIONAL, 5))).toBe(11); // add-on ignored
  });

  it('CUSTOM screens equal the purchased screen-units + 1 paid bonus (units clamped at 0)', () => {
    expect(effectiveScreenLimit(org(OrgPlan.CUSTOM, 1))).toBe(2);
    expect(effectiveScreenLimit(org(OrgPlan.CUSTOM, 12))).toBe(13);
    // Deliberate: negative units clamp to 0 PURCHASED screens, and the
    // uniform paid +1 still applies on top → 1 screen (with 0 MB storage).
    expect(effectiveScreenLimit(org(OrgPlan.CUSTOM, -3))).toBe(1);
  });

  it('does not extend an unlimited (Enterprise) cap past MAX_SAFE_INTEGER', () => {
    expect(effectiveScreenLimit(org(OrgPlan.ENTERPRISE, 50))).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('tolerates a null/undefined add-on column (legacy rows)', () => {
    expect(
      effectiveScreenLimit({
        plan: OrgPlan.STARTER,
        screenAddonQuantity: null as unknown as number,
      }),
    ).toBe(4); // 3 nominal + 1 bonus
  });

  it('honours admin overrides for a named tier (still no add-on extension)', () => {
    setPlanLimitOverrides({ [OrgPlan.STARTER]: { maxScreens: 8 } });
    // The paid +1 bonus applies AFTER the override merge: 8 nominal → 9.
    expect(effectiveScreenLimit(org(OrgPlan.STARTER, 2))).toBe(9);
  });
});

describe('paid-plan +1 screen bonus (free-tier screen carries over on upgrade)', () => {
  const org = (
    plan: OrgPlan,
    screenAddonQuantity = 0,
  ): Pick<Organization, 'plan' | 'screenAddonQuantity'> =>
    ({ plan, screenAddonQuantity }) as Organization;

  afterEach(() => {
    setPlanLimitOverrides({}); // never leak an override into other suites
  });

  it('every finite paid tier enforces nominal + 1 (STARTER 4, PROFESSIONAL 11)', () => {
    expect(effectiveScreenLimit(org(OrgPlan.STARTER))).toBe(4);
    expect(effectiveScreenLimit(org(OrgPlan.PROFESSIONAL))).toBe(11);
  });

  it('FREE gets NO bonus — stays at exactly 1 screen', () => {
    expect(effectiveScreenLimit(org(OrgPlan.FREE))).toBe(1);
  });

  it('unlimited plans are untouched — no MAX_SAFE_INTEGER + 1 overflow', () => {
    expect(effectiveScreenLimit(org(OrgPlan.ENTERPRISE))).toBe(Number.MAX_SAFE_INTEGER);
    expect(effectiveScreenLimit(org(OrgPlan.BUSINESS))).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('the bonus stacks on top of an admin override (STARTER override 8 → enforces 9)', () => {
    setPlanLimitOverrides({ [OrgPlan.STARTER]: { maxScreens: 8 } });
    expect(effectiveScreenLimit(org(OrgPlan.STARTER))).toBe(9);
  });

  it('an admin override raising a paid tier to unlimited gets no bonus', () => {
    setPlanLimitOverrides({
      [OrgPlan.STARTER]: { maxScreens: Number.MAX_SAFE_INTEGER },
    });
    expect(effectiveScreenLimit(org(OrgPlan.STARTER))).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('CUSTOM: N purchased units → N+1 screens while storage stays N×5000 MB', () => {
    const l = effectiveLimitsFor(org(OrgPlan.CUSTOM, 3));
    expect(l.maxScreens).toBe(4); // 3 purchased + 1 bonus
    expect(l.maxStorage).toBe(3 * 5_000); // purchased-derived; bonus grants 0 GB
  });

  it('admin-facing nominal views are NOT inflated (defaultLimitsFor / getEffectivePlanLimits)', () => {
    // The admin console shows and edits base numbers; the bonus layers on
    // only at enforcement time via effectiveLimitsFor.
    expect(defaultLimitsFor(OrgPlan.STARTER).maxScreens).toBe(3);
    expect(getEffectivePlanLimits()[OrgPlan.PROFESSIONAL].maxScreens).toBe(10);
  });
});

describe('referral storage bonus (give-get perk, MB — 1 GB = 1000 MB)', () => {
  const org = (
    plan: OrgPlan,
    referralStorageBonusMb?: number,
    screenAddonQuantity = 0,
  ): Pick<
    Organization,
    'plan' | 'screenAddonQuantity' | 'referralStorageBonusMb'
  > =>
    ({
      plan,
      screenAddonQuantity,
      referralStorageBonusMb,
    }) as Organization;

  it('adds to maxStorage on the named-tier branch (STARTER 5000 → 6000, PROFESSIONAL 50000 → 51000)', () => {
    expect(effectiveLimitsFor(org(OrgPlan.STARTER, 1000)).maxStorage).toBe(6_000);
    expect(effectiveLimitsFor(org(OrgPlan.PROFESSIONAL, 1000)).maxStorage).toBe(51_000);
  });

  it('adds to maxStorage on the CUSTOM branch, ON TOP of the purchased-derived budget', () => {
    const l = effectiveLimitsFor(org(OrgPlan.CUSTOM, 1000, 3));
    expect(l.maxStorage).toBe(3 * 5_000 + 1_000); // purchased 15 GB + 1 GB perk
  });

  it('is plan-independent — an earned perk survives a downgrade to FREE (100 → 1100)', () => {
    expect(effectiveLimitsFor(org(OrgPlan.FREE, 1000)).maxStorage).toBe(1_100);
  });

  it('is ignored on plans with an UNLIMITED storage cap (no MAX_SAFE_INTEGER overflow)', () => {
    expect(effectiveLimitsFor(org(OrgPlan.ENTERPRISE, 1000)).maxStorage).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(effectiveLimitsFor(org(OrgPlan.BUSINESS, 1000)).maxStorage).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it('clamps negative / garbage column values to 0 and tolerates an unset column', () => {
    expect(effectiveLimitsFor(org(OrgPlan.STARTER, -500)).maxStorage).toBe(5_000);
    expect(effectiveLimitsFor(org(OrgPlan.STARTER, Number.NaN)).maxStorage).toBe(5_000);
    expect(effectiveLimitsFor(org(OrgPlan.STARTER, undefined)).maxStorage).toBe(5_000);
    // Fractional garbage truncates toward zero, never rounds up.
    expect(effectiveLimitsFor(org(OrgPlan.STARTER, 1000.9)).maxStorage).toBe(6_000);
  });

  it('stacks independently of the paid +1 screen bonus — storage grows, screens are untouched', () => {
    const named = effectiveLimitsFor(org(OrgPlan.STARTER, 1000));
    expect(named.maxScreens).toBe(4); // 3 nominal + 1 paid bonus, no storage interaction
    expect(named.maxStorage).toBe(6_000);

    const custom = effectiveLimitsFor(org(OrgPlan.CUSTOM, 2000, 3));
    expect(custom.maxScreens).toBe(4); // 3 purchased + 1 paid bonus
    expect(custom.maxStorage).toBe(17_000); // 15 GB purchased + 2 GB perk
  });
});
