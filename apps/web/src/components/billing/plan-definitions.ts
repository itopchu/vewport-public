'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { BillingPlan } from '@vewport/shared-types';

/**
 * Suffix keys (relative to `billing.plans.<id>.*`) of every feature
 * bullet a given plan shows. Order in the array drives render order.
 *
 * Each plan's tuple is `readonly` + a literal-string array so a typo
 * (e.g. `'featureSceens'`) is caught at the boundary by the
 * `useTranslations` accessor rather than rendering as the literal key.
 *
 * The new model (2026-06-03, seats removed 2026-07-22): the ONLY
 * per-plan differences are screens / storage (+ Free-only watermark &
 * 3-month limit). Team membership is unlimited on every plan. Every
 * plan ships UNLIMITED designs, compositions, playlists, video walls,
 * recordings, and ALL tools/widgets/streaming/analytics/
 * scheduling/SSO/API — surfaced via the shared `featureUnlimited` +
 * `featureNoLimits` bullets rather than per-tier feature gating.
 */
export type FeatureKey =
  | 'featureScreens'
  | 'featureStorage'
  | 'featureUnlimited'
  | 'featureNoLimits'
  | 'featureWatermark'
  | 'featureFreePeriod'
  | 'featureNoWatermark'
  | 'featureNoTimeLimit'
  | 'featureCustomScreens'
  | 'featureCustomStorage'
  | 'featureSelfServe';

/**
 * Structural-only plan metadata. Translated strings (name, price,
 * features) are NOT stored here — they are pulled from the i18n catalog
 * by {@link useLocalizedPlans}. This keeps the catalog the single
 * source of truth for marketing copy and avoids EN/NL drift.
 */
export interface PlanDefinition {
  /** The canonical billing plan id (also the catalog key suffix). */
  plan: BillingPlan;
  /** `true` for the tier we steer new customers toward. */
  isRecommended: boolean;
  /**
   * `true` for the self-serve build-your-own Custom tier. Its card
   * renders the inline calculator + a custom-checkout CTA instead of
   * a fixed-price checkout button.
   */
  isCustom: boolean;
  /** Order on the plan-cards grid + the comparison-matrix columns. */
  sortOrder: number;
  /** Env var name that holds this plan's Stripe price id, if any. */
  envKey: 'BILLING_PRICE_STARTER' | 'BILLING_PRICE_PROFESSIONAL' | null;
  /**
   * Suffixes (relative to `billing.plans.<id>.*`) of every feature
   * bullet a given plan shows.
   */
  featureKeys: readonly FeatureKey[];
}

/**
 * Static structural catalog for the billing UI — FOUR packages: Free,
 * Starter, Professional, Custom (decided 2026-06-03). Marketing copy
 * (plan name, price label, price note, feature bullets) lives entirely
 * in the i18n catalog — see `billing.plans.<id>.*`.
 *
 * The only quotas that differ between plans are screens / storage.
 * Custom is self-serve: its limits are derived from purchased
 * quantities (each €5 screen-unit = 1 screen + 5 GB), so it has no
 * fixed Stripe price id — its CTA opens the inline builder and starts
 * a `/billing/checkout/custom` session.
 */
export const PLAN_CATALOG: readonly PlanDefinition[] = [
  {
    plan: BillingPlan.FREE,
    isRecommended: false,
    isCustom: false,
    sortOrder: 0,
    envKey: null,
    featureKeys: [
      'featureScreens',
      'featureStorage',
      'featureUnlimited',
      'featureNoLimits',
      'featureWatermark',
      'featureFreePeriod',
    ] as const,
  },
  {
    plan: BillingPlan.STARTER,
    isRecommended: false,
    isCustom: false,
    sortOrder: 1,
    envKey: 'BILLING_PRICE_STARTER',
    featureKeys: [
      'featureScreens',
      'featureStorage',
      'featureUnlimited',
      'featureNoLimits',
      'featureNoWatermark',
      'featureNoTimeLimit',
    ] as const,
  },
  {
    plan: BillingPlan.PROFESSIONAL,
    isRecommended: false,
    isCustom: false,
    sortOrder: 2,
    envKey: 'BILLING_PRICE_PROFESSIONAL',
    featureKeys: [
      'featureScreens',
      'featureStorage',
      'featureUnlimited',
      'featureNoLimits',
      'featureNoWatermark',
      'featureNoTimeLimit',
    ] as const,
  },
  {
    plan: BillingPlan.CUSTOM,
    // Owner decision (2026-08-02): the "Most popular" emphasis moved from
    // Professional to Custom — the build-your-own tier is the one owners
    // want new customers steered toward. Marketing's `TIERS[].highlight`
    // mirrors this (apps/marketing/src/lib/pricing.ts) so the two surfaces
    // tell one consistent story.
    isRecommended: true,
    isCustom: true,
    sortOrder: 3,
    envKey: null,
    featureKeys: [
      'featureCustomScreens',
      'featureCustomStorage',
      'featureUnlimited',
      'featureNoLimits',
      'featureSelfServe',
    ] as const,
  },
];

/**
 * Fully-localized view of a plan — the structural metadata combined
 * with the translated strings from the active locale's catalog. This
 * is what UI components consume; do NOT read translated strings from
 * `PlanDefinition` directly (it has none).
 */
export interface LocalizedPlan {
  plan: BillingPlan;
  name: string;
  priceLabel: string;
  priceNote: string;
  features: readonly string[];
  isRecommended: boolean;
  isCustom: boolean;
  envKey: PlanDefinition['envKey'];
  sortOrder: number;
}

/**
 * Returns the plan catalog hydrated with translated strings from the
 * active locale's `billing.plans.*` namespace. Mirrors the
 * {@link useFormatBytes} / {@link useFormatRelativeTime} architecture
 * (hook returning a derived value memoised on translator identity).
 *
 * Iteration order follows {@link PLAN_CATALOG} order, which already
 * encodes `sortOrder`.
 */
export function useLocalizedPlans(): readonly LocalizedPlan[] {
  const t = useTranslations('billing.plans');
  return useMemo(
    () =>
      PLAN_CATALOG.map((def) => ({
        plan: def.plan,
        name: t(`${def.plan}.name`),
        priceLabel: t(`${def.plan}.priceLabel`),
        priceNote: t(`${def.plan}.priceNote`),
        features: def.featureKeys.map((key) => t(`${def.plan}.${key}`)),
        isRecommended: def.isRecommended,
        isCustom: def.isCustom,
        envKey: def.envKey,
        sortOrder: def.sortOrder,
      })),
    [t],
  );
}

/**
 * Hydrates a {@link LocalizedPlan} array with the env-injected Stripe
 * price ids. Free + Custom have no fixed Stripe price (`null` — Free is
 * a downgrade/manage action, Custom is a derived self-serve checkout);
 * the named paid tiers fall back to `null` (button stays disabled) when
 * the env var is unset.
 */
export interface LocalizedPlanWithPrice extends LocalizedPlan {
  priceId: string | null;
}

export function withPrices(
  plans: readonly LocalizedPlan[],
  env: {
    BILLING_PRICE_STARTER?: string;
    BILLING_PRICE_PROFESSIONAL?: string;
  },
): readonly LocalizedPlanWithPrice[] {
  return plans.map((def) => ({
    ...def,
    priceId: def.envKey ? env[def.envKey] ?? null : null,
  }));
}
