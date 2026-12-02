import { describe, expect, it } from 'vitest';
import {
  ANNUAL_DISCOUNT,
  BUILDER_MAX_SCREENS,
  BUILDER_MIN_SCREENS,
  BUILDER_SCREEN_FEE,
  BUILDER_STORAGE_PER_SCREEN_GB,
  TIERS,
  UNIVERSAL_FEATURES,
  annualMonthlyEquivalent,
  annualTotal,
  clampBuilderConfig,
  computeBuilder,
  formatEur,
  formatStorageGb,
} from '../pricing';

describe('annual pricing helpers', () => {
  it('annualTotal is monthly × 10', () => {
    expect(annualTotal(15)).toBe(150);
    expect(annualTotal(50)).toBe(500);
  });

  it('annualMonthlyEquivalent is monthly × 10 / 12', () => {
    // 15 × 10 / 12 = 12.50
    expect(annualMonthlyEquivalent(15)).toBe(12.5);
    // 50 × 10 / 12 = 41.67
    expect(annualMonthlyEquivalent(50)).toBe(41.67);
  });

  it('ANNUAL_DISCOUNT is 0.17 — used in copy ("2 months free, ~17% off")', () => {
    // The published math is "10/12 of monthly" which is exactly the
    // 16.67% discount; we round-up to 17% in the marketing copy.
    expect(ANNUAL_DISCOUNT).toBeCloseTo(0.17, 2);
  });
});

describe('formatEur', () => {
  it('rounds to whole euros by default', () => {
    expect(formatEur(15.4)).toBe('€15');
    expect(formatEur(15.6)).toBe('€16');
  });

  it('shows two decimals when fractional=true', () => {
    expect(formatEur(15.5, { fractional: true })).toBe('€15.50');
    expect(formatEur(0, { fractional: true })).toBe('€0.00');
  });
});

describe('formatStorageGb', () => {
  it('formats sub-1 GB as MB', () => {
    expect(formatStorageGb(0.5)).toBe('512 MB');
    expect(formatStorageGb(0.1)).toBe('102 MB');
  });

  it('formats integer GB without decimal', () => {
    expect(formatStorageGb(25)).toBe('25 GB');
    expect(formatStorageGb(150)).toBe('150 GB');
  });

  it('formats 1024 GB as 1 TB', () => {
    expect(formatStorageGb(1024)).toBe('1 TB');
    expect(formatStorageGb(2000)).toBe('2.0 TB');
  });
});

describe('clampBuilderConfig', () => {
  it('floors screens to the minimum', () => {
    expect(clampBuilderConfig({ screens: 0 })).toEqual({
      screens: BUILDER_MIN_SCREENS,
    });
  });

  it('caps at the soft maximum', () => {
    expect(clampBuilderConfig({ screens: 9999 })).toEqual({
      screens: BUILDER_MAX_SCREENS,
    });
  });

  it('coerces fractional input to integers', () => {
    expect(clampBuilderConfig({ screens: 3.9 })).toEqual({ screens: 3 });
  });
});

describe('computeBuilder — price = screens × €5 (no seat fees, ever)', () => {
  it('minimum config (1 screen) = €5', () => {
    const b = computeBuilder({ screens: 1 });
    expect(b.screensTotal).toBe(5);
    expect(b.monthlyTotal).toBe(5);
  });

  it('matches the formula across a range of configs', () => {
    for (const screens of [1, 2, 3, 10, 25, 100]) {
      const b = computeBuilder({ screens });
      expect(b.monthlyTotal).toBe(screens * BUILDER_SCREEN_FEE);
    }
  });

  it('10 screens = 10×€5 = €50', () => {
    const b = computeBuilder({ screens: 10 });
    expect(b.screensTotal).toBe(50);
    expect(b.monthlyTotal).toBe(50);
  });

  it('derives storage as screens × 5 GB', () => {
    expect(computeBuilder({ screens: 1 }).storageGb).toBe(5);
    expect(computeBuilder({ screens: 4 }).storageGb).toBe(
      4 * BUILDER_STORAGE_PER_SCREEN_GB,
    );
  });

  it('clamps out-of-range input before computing', () => {
    const b = computeBuilder({ screens: 0 });
    expect(b.monthlyTotal).toBe(BUILDER_MIN_SCREENS * BUILDER_SCREEN_FEE);
  });
});

describe('TIERS data', () => {
  it('exposes Free / Starter / Professional / Custom in order', () => {
    expect(TIERS.map((t) => t.id)).toEqual([
      'free',
      'starter',
      'professional',
      'custom',
    ]);
  });

  it('only Custom is highlighted (owner decision 2026-08-02)', () => {
    const highlighted = TIERS.filter((t) => t.highlight);
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0]?.id).toBe('custom');
  });

  it('fixed prices are EUR-denominated (Free €0, Starter €15, Professional €50)', () => {
    const price = (id: string): number | null =>
      TIERS.find((t) => t.id === id)?.monthlyEur ?? null;
    expect(price('free')).toBe(0);
    expect(price('starter')).toBe(15);
    expect(price('professional')).toBe(50);
    // Custom is build-your-own — no single fixed monthly price.
    expect(price('custom')).toBeNull();
  });

  it('included screen counts are 1 / 3 / 10, Custom = your choice (null)', () => {
    const screens = (id: string): number | null =>
      TIERS.find((t) => t.id === id)?.quotas.screens ?? null;
    expect(screens('free')).toBe(1);
    expect(screens('starter')).toBe(3);
    expect(screens('professional')).toBe(10);
    expect(screens('custom')).toBeNull();
  });

  it('storage labels are 100 MB / 5 GB / 50 GB / 5 GB × screens', () => {
    const storage = (id: string): string | undefined =>
      TIERS.find((t) => t.id === id)?.quotas.storage;
    expect(storage('free')).toBe('100 MB');
    expect(storage('starter')).toBe('5 GB');
    expect(storage('professional')).toBe('50 GB');
    expect(storage('custom')).toBe('5 GB × screens');
  });

  it('no tier models seats — team membership is unlimited on every plan', () => {
    for (const t of TIERS) {
      // The seat concept was removed (owner decision, 2026-07-22): no seat
      // quota may reappear on any tier, and no bullet may sell seat counts.
      expect('seats' in t.quotas).toBe(false);
      for (const bullet of t.bullets) {
        expect(bullet.toLowerCase()).not.toMatch(/\d+\s*seats?\b/);
      }
    }
  });

  it('the on-screen watermark is Free-only', () => {
    for (const t of TIERS) {
      expect(t.quotas.watermark).toBe(t.id === 'free');
    }
  });

  it('the 1-month free-period limit is Free-only', () => {
    for (const t of TIERS) {
      expect(t.quotas.freePeriodMonths).toBe(t.id === 'free' ? 1 : null);
    }
  });

  it('Custom CTA is self-serve ("Start with Custom"), not contact-sales', () => {
    const custom = TIERS.find((t) => t.id === 'custom');
    expect(custom?.ctaLabel).toBe('Start with Custom');
  });
});

describe('UNIVERSAL_FEATURES', () => {
  it('lists the features that are included on every plan', () => {
    // These never gate a tier — they are the same across Free → Custom.
    expect(UNIVERSAL_FEATURES).toContain('Unlimited designs');
    expect(UNIVERSAL_FEATURES).toContain('Livestream / HLS');
    expect(UNIVERSAL_FEATURES).toContain('REST API');
    // SSO deliberately absent — it is no longer marketed (owner decision,
    // 2026-07-23); the list must not re-grow an SSO entry.
    expect(UNIVERSAL_FEATURES).not.toContain('SSO');
    expect(UNIVERSAL_FEATURES.length).toBeGreaterThanOrEqual(9);
  });
});
