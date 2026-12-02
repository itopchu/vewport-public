import 'reflect-metadata';
import { OrgPlan } from '@vewport/shared-types';
import {
  addMonths,
  effectiveLimitsFor,
  isFreeExpired,
  resolveFreeExpiresAt,
  resolveOriginalFreeExpiresAt,
} from '../organizations.service';
import type { Organization } from '../entities/organization.entity';

const U = Number.MAX_SAFE_INTEGER;

function org(p: Partial<Organization>): Organization {
  return {
    plan: OrgPlan.FREE,
    screenAddonQuantity: 0,
    freeExpiresAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...p,
  } as Organization;
}

describe('effectiveLimitsFor — named tiers (2 real caps; designs/recordings/members unlimited)', () => {
  it('FREE = 1 screen / 100 MB (no paid bonus)', () => {
    expect(effectiveLimitsFor(org({ plan: OrgPlan.FREE }))).toEqual({
      maxScreens: 1,
      maxStorage: 100,
      maxDesigns: U,
      maxPreviewRecordings: U,
    });
  });

  it('STARTER = 3 nominal + 1 paid bonus = 4 screens / 5000 MB', () => {
    const l = effectiveLimitsFor(org({ plan: OrgPlan.STARTER }));
    expect([l.maxScreens, l.maxStorage]).toEqual([4, 5_000]);
  });

  it('PROFESSIONAL = 10 nominal + 1 paid bonus = 11 screens / 50000 MB', () => {
    const l = effectiveLimitsFor(org({ plan: OrgPlan.PROFESSIONAL }));
    expect([l.maxScreens, l.maxStorage]).toEqual([11, 50_000]);
  });

  it('ADR-174: no plan carries a member cap of any kind', () => {
    for (const plan of [
      OrgPlan.FREE,
      OrgPlan.STARTER,
      OrgPlan.PROFESSIONAL,
      OrgPlan.CUSTOM,
      OrgPlan.BUSINESS,
      OrgPlan.ENTERPRISE,
    ]) {
      const limits = effectiveLimitsFor(org({ plan })) as unknown as Record<
        string,
        unknown
      >;
      expect(limits['maxUsers']).toBeUndefined();
    }
  });
});

describe('effectiveLimitsFor — CUSTOM derives from purchased quantities', () => {
  it('N screen-units → N+1 screens but only N×5 GB', () => {
    const l = effectiveLimitsFor(
      org({ plan: OrgPlan.CUSTOM, screenAddonQuantity: 4 }),
    );
    expect(l.maxScreens).toBe(5); // 4 purchased + 1 paid bonus
    // Storage stays PURCHASED-derived: the +1 bonus screen grants zero GB.
    expect(l.maxStorage).toBe(4 * 5 * 1000); // 20 GB in MB
    expect(l.maxDesigns).toBe(U);
    expect(l.maxPreviewRecordings).toBe(U);
  });

  it('clamps negative quantities to 0, then the paid bonus still applies (1 screen / 0 MB)', () => {
    // Deliberate: a degenerate CUSTOM org (0 purchased units after clamping)
    // is still a PAID plan, so the uniform +1 rule grants it 1 screen with
    // 0 MB storage. Normally unreachable — checkout enforces >= 1 screen-unit.
    const l = effectiveLimitsFor(
      org({ plan: OrgPlan.CUSTOM, screenAddonQuantity: -2 }),
    );
    expect([l.maxScreens, l.maxStorage]).toEqual([1, 0]);
  });
});

describe('free-period expiry helpers', () => {
  it.each([OrgPlan.FREE, OrgPlan.STARTER, OrgPlan.CUSTOM])('resolves the retained original deadline independently of plan %s', plan => {
    const expired = new Date('2010-02-15T00:00:00.000Z');
    const staff = new Date('2030-02-15T00:00:00.000Z');
    expect(resolveOriginalFreeExpiresAt(org({ plan, freeExpiresAt: expired }))).toEqual(expired);
    expect(resolveOriginalFreeExpiresAt(org({ plan, freeExpiresAt: staff }))).toEqual(staff);
    expect(resolveOriginalFreeExpiresAt(org({ plan, freeExpiresAt: null }))).toEqual(new Date('2026-02-01T00:00:00.000Z'));
  });
  it('resolveFreeExpiresAt falls back to createdAt + 1 month when the column is null', () => {
    const created = new Date('2026-01-01T00:00:00.000Z');
    const exp = resolveFreeExpiresAt(
      org({ plan: OrgPlan.FREE, freeExpiresAt: null, createdAt: created }),
    );
    expect(exp?.toISOString()).toBe(addMonths(created, 1).toISOString());
  });

  it('adds calendar months in UTC so DST cannot shift the stored expiry', () => {
    const beforeAutumnDst = new Date('2026-08-01T00:00:00.000Z');
    expect(addMonths(beforeAutumnDst, 3).toISOString()).toBe(
      '2026-11-01T00:00:00.000Z',
    );
  });

  it('returns null for any paid plan', () => {
    expect(resolveFreeExpiresAt(org({ plan: OrgPlan.STARTER }))).toBeNull();
    expect(resolveFreeExpiresAt(org({ plan: OrgPlan.CUSTOM }))).toBeNull();
  });

  it('isFreeExpired is true after the window and false before it', () => {
    const now = new Date('2026-06-01T00:00:00.000Z');
    const past = org({ plan: OrgPlan.FREE, freeExpiresAt: new Date('2026-01-01T00:00:00.000Z') });
    const future = org({ plan: OrgPlan.FREE, freeExpiresAt: new Date('2999-01-01T00:00:00.000Z') });
    expect(isFreeExpired(past, now)).toBe(true);
    expect(isFreeExpired(future, now)).toBe(false);
  });

  it('a paid plan is never free-expired even with a stale freeExpiresAt', () => {
    const now = new Date('2026-06-01T00:00:00.000Z');
    const paidStale = org({
      plan: OrgPlan.PROFESSIONAL,
      freeExpiresAt: new Date('2000-01-01T00:00:00.000Z'),
    });
    expect(isFreeExpired(paidStale, now)).toBe(false);
  });
});
