import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../config/app.config';

/**
 * Env keys any ONE of which makes a plan checkout actually completable:
 *
 *  - the named-tier monthly + annual prices — the exact allow-list
 *    `BillingService.resolveCheckoutPriceId` builds from `envPrices` /
 *    `annualEnvPrices` (STARTER / PROFESSIONAL / ENTERPRISE monthly, plus the
 *    STARTER / PROFESSIONAL annual SKUs);
 *  - `BILLING_PRICE_CUSTOM_SCREEN` — the self-serve CUSTOM checkout
 *    (`startCustomCheckout`) requires it and refuses to start without it, so
 *    it is a real upgrade path on its own.
 *
 * Deliberately EXCLUDED:
 *  - `BILLING_PRICE_SCREEN_ADDON` — an add-on for an already-paid plan, never
 *    a way OUT of the FREE tier.
 * (`BILLING_PRICE_CUSTOM_SEAT` was retired by ADR-174 — seats removed.)
 */
export const CHECKOUT_PRICE_ENV_KEYS = [
  'BILLING_PRICE_STARTER',
  'BILLING_PRICE_PROFESSIONAL',
  'BILLING_PRICE_ENTERPRISE',
  'BILLING_PRICE_STARTER_ANNUAL',
  'BILLING_PRICE_PROFESSIONAL_ANNUAL',
  'BILLING_PRICE_CUSTOM_SCREEN',
] as const;

/**
 * True when at least one checkout price id is configured — i.e. an org told
 * to "Upgrade" can actually complete SOME checkout.
 *
 * Why this exists: the FREE plan's complimentary period is enforced lazily in
 * two places (TenantGuard's mutation 403 and PlayerConfigBuilder's
 * `playbackLock`). Both point the operator at /billing to upgrade — but when
 * NO `BILLING_PRICE_*` is configured, `resolveCheckoutPriceId` /
 * `startCustomCheckout` reject every plan, so the expired org is locked out
 * with an un-purchasable "Upgrade" button. Both enforcement points therefore
 * suppress the free-expiry lock while this predicate is false.
 *
 * Decision — `BILLING_STUB_MODE` is deliberately IGNORED here: stub mode with
 * prices configured still "sells" (fake) subscriptions through the stub
 * checkout, so the org has a working way out of the lock. Prices-configured
 * is the purchasability signal, not stub-vs-live.
 *
 * Kept as a pure config-only function (NOT a BillingService method) so
 * TenantGuard and PlayerConfigBuilder can consume it without importing the
 * billing module — avoiding an Auth/PlayerApi ↔ Billing module cycle.
 */
export function isCheckoutPurchasable(
  config: ConfigService<EnvConfig, true>,
): boolean {
  return CHECKOUT_PRICE_ENV_KEYS.some((key) => {
    const value: string | undefined = config.get(key, { infer: true });
    return typeof value === 'string' && value.trim().length > 0;
  });
}
