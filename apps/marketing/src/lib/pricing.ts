/**
 * Pricing data + math. Single source of truth for the marketing
 * pricing page.
 *
 * Model (decided 2026-06-03; seats removed 2026-07-22): FOUR packages —
 * Free, Starter, Professional, Custom. The ONLY things that differ
 * between plans are screens and storage, plus the Free-only on-screen
 * watermark and 1-month free period. Team members are UNLIMITED on
 * every plan — there is no seat count, no seat add-on, and no per-seat
 * fee, ever. Every plan includes every feature — all editor tools,
 * widgets, streaming/HLS, analytics, scheduling, REST API, and
 * unlimited designs/compositions/playlists/video walls/recordings.
 * There are NO tool or designer limitations on any plan.
 *
 * The Custom builder uses a deliberately simple model:
 *   price = screens × €5   (per month)
 * Each screen-unit bundles 1 screen + 5 GB of storage (storage is
 * never sold separately). Team members are unlimited, like every plan.
 *
 * All prices are EUR (NL/EU launch). Annual billing on the three fixed
 * tiers = 2 months free (~17% off; annual = 10× monthly). Custom is
 * monthly-only.
 */

export type TierId = 'free' | 'starter' | 'professional' | 'custom';

export interface Tier {
  id: TierId;
  name: string;
  tagline: string;
  /**
   * Monthly platform fee in EUR. `null` marks the build-your-own
   * Custom tier — the UI renders "from €5" instead of a single number.
   */
  monthlyEur: number | null;
  /** Highlight = visual emphasis on the recommended/most-popular tier. */
  highlight?: boolean;
  ctaLabel: string;
  bullets: string[];
  /**
   * The only quotas that differ between plans. Everything else (every
   * editor tool, widget, streaming, analytics, scheduling, API,
   * unlimited team members, and unlimited designs/compositions/
   * playlists/video walls/recordings) is included on every plan and is
   * NOT modelled here — see `UNIVERSAL_FEATURES`.
   */
  quotas: {
    /** Included screens. `null` = "your choice" (Custom). */
    screens: number | null;
    /** Human label for included storage, e.g. "100 MB" or "5 GB × screens". */
    storage: string;
    /** Free-only: holographic Vewport mark shown on the screen. */
    watermark: boolean;
    /** Free-only: the plan stops after this many months. `null` = no limit. */
    freePeriodMonths: number | null;
  };
}

/**
 * Included on EVERY plan — Free through Custom. These are surfaced as a
 * single "every plan includes every feature" block; they never gate a
 * tier and never appear as an upsell.
 */
export const UNIVERSAL_FEATURES: ReadonlyArray<string> = [
  'Unlimited designs',
  'Unlimited compositions & playlists',
  'Unlimited video walls',
  'Unlimited recordings',
  'All editor tools & widgets',
  'Livestream / HLS',
  'Analytics',
  'Scheduling',
  'REST API',
];

export const TIERS: Tier[] = [
  {
    id: 'free',
    name: 'Free',
    tagline: 'For trying it on one screen.',
    monthlyEur: 0,
    ctaLabel: 'Start free',
    bullets: [
      '1 screen · 100 MB storage',
      'Unlimited team members',
      'Every feature unlocked — no tool limits',
      'Holographic Vewport mark shown on the screen',
      '1-month free period',
      'Community support',
    ],
    quotas: {
      screens: 1,
      storage: '100 MB',
      watermark: true,
      freePeriodMonths: 1,
    },
  },
  {
    id: 'starter',
    name: 'Starter',
    tagline: 'For one bistro, café, or shop.',
    monthlyEur: 15,
    ctaLabel: 'Start with Starter',
    bullets: [
      '3 screens · 5 GB storage',
      'Everything in Free, plus:',
      'No on-screen watermark',
      'No time limit — runs as long as you do',
      'Email support',
    ],
    quotas: {
      screens: 3,
      storage: '5 GB',
      watermark: false,
      freePeriodMonths: null,
    },
  },
  {
    id: 'professional',
    name: 'Professional',
    tagline: 'For multi-location SMB.',
    monthlyEur: 50,
    ctaLabel: 'Start with Professional',
    bullets: [
      '10 screens · 50 GB storage',
      'Everything in Starter, plus:',
      'Room for a whole fleet of displays',
      '50 GB media library across the workspace',
      'Priority support',
    ],
    quotas: {
      screens: 10,
      storage: '50 GB',
      watermark: false,
      freePeriodMonths: null,
    },
  },
  {
    id: 'custom',
    name: 'Custom',
    tagline: 'Build exactly what you need.',
    monthlyEur: null,
    // Owner decision (2026-08-02): "Most popular" moved here from
    // Professional — the build-your-own tier is what owners want new
    // customers steered toward. Mirrored in the dashboard billing UI
    // (apps/web/src/components/billing/plan-definitions.ts `isRecommended`)
    // so both surfaces agree. `HomePricingTeaser` deliberately excludes
    // Custom (it has no single price to show), so the homepage teaser no
    // longer renders a "Most popular" badge — expected, not a regression.
    highlight: true,
    ctaLabel: 'Start with Custom',
    bullets: [
      'From €5/mo — dial in your own usage',
      'Every feature unlocked, same as every plan',
      '€5 per screen · each screen includes 5 GB',
      'Unlimited team members — no per-seat fees',
      'Self-serve — start in minutes, no sales call',
    ],
    quotas: {
      screens: null,
      storage: '5 GB × screens',
      watermark: false,
      freePeriodMonths: null,
    },
  },
];

/** Annual billing = 2 months free; ~16.67% off, rounded to 17% in copy. */
export const ANNUAL_DISCOUNT = 0.17;

export function annualMonthlyEquivalent(monthly: number): number {
  // Annual price = 10× monthly; per-month equivalent = monthly × 10/12
  return Math.round(((monthly * 10) / 12) * 100) / 100;
}

export function annualTotal(monthly: number): number {
  return monthly * 10;
}

export function formatEur(n: number, options: { fractional?: boolean } = {}): string {
  if (options.fractional) {
    return `€${n.toFixed(2)}`;
  }
  return `€${Math.round(n)}`;
}

// ============================================================
// Custom builder — all amounts in EUR
// ============================================================

/**
 * Simple, honest math. One screen-unit = 1 screen + 5 GB storage,
 * priced together at €5/mo. Storage is never sold on its own. Team
 * members are unlimited — they never appear in the price.
 *
 *   price = screens × BUILDER_SCREEN_FEE
 */
export const BUILDER_SCREEN_FEE = 5;
/** Storage bundled with each screen-unit, in GB. Not separately purchasable. */
export const BUILDER_STORAGE_PER_SCREEN_GB = 5;

/** Constraints surfaced by the stepper UI. */
export const BUILDER_MIN_SCREENS = 1;
/** Soft upper bound for the stepper (keeps the dial sane; no hard cap on the plan). */
export const BUILDER_MAX_SCREENS = 100;

export interface BuilderConfig {
  /** Number of screen-units. Each bundles 1 screen + 5 GB. Min 1. */
  screens: number;
}

export interface BuilderBreakdown {
  /** screens × €5 */
  screensTotal: number;
  /** Currently identical to screensTotal — screens are the only paid dial. */
  monthlyTotal: number;
  /** Derived: screens × 5 GB. */
  storageGb: number;
}

/**
 * Clamp a config to the builder's constraints (screens ≥ 1) and coerce
 * to integers. Centralised so the UI and the math agree on what a
 * valid config is.
 */
export function clampBuilderConfig(config: BuilderConfig): BuilderConfig {
  const screens = Math.min(
    BUILDER_MAX_SCREENS,
    Math.max(BUILDER_MIN_SCREENS, Math.floor(config.screens)),
  );
  return { screens };
}

export function computeBuilder(config: BuilderConfig): BuilderBreakdown {
  const { screens } = clampBuilderConfig(config);
  const screensTotal = screens * BUILDER_SCREEN_FEE;
  return {
    screensTotal,
    monthlyTotal: screensTotal,
    storageGb: screens * BUILDER_STORAGE_PER_SCREEN_GB,
  };
}

export function formatStorageGb(gb: number): string {
  if (gb < 1) return `${Math.round(gb * 1024)} MB`;
  if (gb >= 1024) return `${(gb / 1024).toFixed(gb % 1024 === 0 ? 0 : 1)} TB`;
  return `${gb} GB`;
}
