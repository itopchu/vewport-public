'use client';

import { Check, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { BillingPlan, type BillingSubscription } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/shared/card';
import { Badge } from '@/components/shared/badge';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/uiStore';
import { openCustomerPortal, startCheckout } from '@/lib/billing-api';
import { useLocalizedPlans, type LocalizedPlanWithPrice } from './plan-definitions';
import {
  ANNUAL_SAVINGS_PERCENT,
  NAMED_TIER_MONTHLY_EUR,
  annualMonthlyEquivalentEur,
  annualTotalEur,
} from './plan-comparison';
import { CustomBuilder } from './custom-builder';

/**
 * The configured annual Stripe price id for a named tier, if any. Mirrors how
 * the monthly price is exposed (NEXT_PUBLIC_BILLING_PRICE_*), but for the
 * annual SKU. NONE are configured today, so annual checkout is intentionally
 * disabled ("coming soon") rather than inventing a charge path. When an
 * operator later sets these, the annual button activates automatically.
 */
function annualPriceIdFor(plan: BillingPlan): string | undefined {
  switch (plan) {
    case BillingPlan.STARTER:
      return process.env.NEXT_PUBLIC_BILLING_PRICE_STARTER_ANNUAL;
    case BillingPlan.PROFESSIONAL:
      return process.env.NEXT_PUBLIC_BILLING_PRICE_PROFESSIONAL_ANNUAL;
    default:
      return undefined;
  }
}

interface PlanCardProps {
  plan: LocalizedPlanWithPrice;
  currentPlan: BillingPlan | null;
  subscription: BillingSubscription | null;
}

const PLAN_ORDER: BillingPlan[] = [
  BillingPlan.FREE,
  BillingPlan.STARTER,
  BillingPlan.PROFESSIONAL,
  BillingPlan.CUSTOM,
];

export function PlanCard({
  plan,
  currentPlan,
  subscription,
}: PlanCardProps): JSX.Element {
  const t = useTranslations('billing.planCard');
  const locale = useLocale();
  const allPlans = useLocalizedPlans();
  const billingCycle = useUIStore((s) => s.billingCycle);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isCurrent = currentPlan === plan.plan;
  const isRecommended = plan.isRecommended;
  const isAnnual = billingCycle === 'annual';

  // Annual per-month-equivalent + total, shown in place of the flat
  // priceLabel when annual is selected — the toggle's savings badge alone
  // ("save ~17%") was not "visibly beneficial": no concrete number changed
  // anywhere on the card. Only the fixed named tiers (Starter/Professional)
  // have a single monthly price to convert; Custom's price is derived from
  // the screens stepper and stays monthly-only (annual-for-Custom needs
  // per-quantity annual SKUs Stripe-side — nontrivial, deferred).
  const namedTierMonthlyEur = NAMED_TIER_MONTHLY_EUR[plan.plan];
  const showAnnualPrice =
    isAnnual &&
    !plan.isCustom &&
    plan.plan !== BillingPlan.FREE &&
    namedTierMonthlyEur !== undefined;
  const eurFmt = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: 'EUR',
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      }),
    [locale],
  );
  const annualPriceLabel =
    showAnnualPrice && namedTierMonthlyEur !== undefined
      ? t('annualPriceLabel', {
          perMonth: eurFmt.format(annualMonthlyEquivalentEur(namedTierMonthlyEur)),
          total: eurFmt.format(annualTotalEur(namedTierMonthlyEur)),
        })
      : null;
  // Monthly checkout uses the configured monthly price; annual uses the annual
  // SKU IF one is configured (none are today → annual stays "coming soon").
  const annualPriceId = annualPriceIdFor(plan.plan);
  const priceId = isAnnual ? annualPriceId : plan.priceId;
  // A null currentPlan (no subscription) behaves like FREE for ordering.
  // The deprecated ENTERPRISE tier (legacy rows) is treated as CUSTOM —
  // its closest live equivalent — so ordering never breaks.
  const normalizedCurrent =
    currentPlan === BillingPlan.ENTERPRISE
      ? BillingPlan.CUSTOM
      : currentPlan ?? BillingPlan.FREE;
  const currentIdx = PLAN_ORDER.indexOf(normalizedCurrent);
  const thisIdx = PLAN_ORDER.indexOf(plan.plan);
  const isUpgrade = thisIdx > currentIdx;

  const checkoutErrorFallback = t('checkoutError');
  const portalErrorFallback = t('portalError');

  async function handleCheckout(): Promise<void> {
    if (!priceId) return;
    setError(null);
    setLoading(true);
    try {
      const origin =
        typeof window !== 'undefined'
          ? window.location.origin + '/billing'
          : undefined;
      const session = await startCheckout(
        priceId,
        origin ? origin + '?status=success' : undefined,
        origin ? origin + '?status=cancel' : undefined,
      );
      if (typeof window !== 'undefined') window.location.href = session.url;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : checkoutErrorFallback);
    } finally {
      setLoading(false);
    }
  }

  async function handlePortal(): Promise<void> {
    setError(null);
    setLoading(true);
    try {
      const { url } = await openCustomerPortal(
        typeof window !== 'undefined' ? window.location.href : undefined,
      );
      if (typeof window !== 'undefined') window.location.href = url;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : portalErrorFallback);
    } finally {
      setLoading(false);
    }
  }

  function renderCta(): JSX.Element {
    if (isCurrent) {
      return (
        <Button
          variant="secondary"
          disabled
          data-testid={'plan-card-choose-' + plan.plan}
        >
          {t('ctaCurrent')}
        </Button>
      );
    }
    if (plan.plan === BillingPlan.FREE) {
      // Downgrading to Free is a cancel/manage action in the Stripe
      // portal — only reachable from a paid plan (this card isn't
      // current here). The CTA reuses the generic "Switch to {planName}"
      // catalog key with the Free plan's localized name.
      const freePlanName =
        allPlans.find((p) => p.plan === BillingPlan.FREE)?.name ?? plan.name;
      return (
        <Button
          variant="secondary"
          onClick={() => void handlePortal()}
          disabled={loading}
          data-testid={'plan-card-choose-' + plan.plan}
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('ctaOpening')}
            </>
          ) : (
            t('ctaSwitchTo', { planName: freePlanName })
          )}
        </Button>
      );
    }
    // Paid self-serve tier (Starter / Professional).
    const ctaLabel = isUpgrade
      ? t('ctaUpgradeTo', { planName: plan.name })
      : t('ctaSwitchTo', { planName: plan.name });
    // Annual is selected but no annual SKU is configured: disable checkout and
    // say so plainly — never silently fall back to the monthly price under an
    // "annual" toggle, and never invent a charge path.
    if (isAnnual && !priceId) {
      return (
        <div className="space-y-1.5">
          <Button
            variant="primary"
            disabled
            title={t('annualComingSoonTitle')}
            data-testid={'plan-card-choose-' + plan.plan}
          >
            {ctaLabel}
          </Button>
          <p
            className="text-xs text-text-secondary"
            data-testid={'plan-card-annual-coming-soon-' + plan.plan}
          >
            {t('annualComingSoon')}
          </p>
        </div>
      );
    }
    if (!priceId) {
      return (
        <Button
          variant="primary"
          disabled
          title={t('ctaDisabledTitle')}
          data-testid={'plan-card-choose-' + plan.plan}
        >
          {ctaLabel}
        </Button>
      );
    }
    return (
      <Button
        variant="primary"
        onClick={() => void handleCheckout()}
        disabled={loading}
        data-testid={'plan-card-choose-' + plan.plan}
      >
        {loading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('ctaRedirecting')}
          </>
        ) : (
          ctaLabel
        )}
      </Button>
    );
  }

  return (
    <Card
      data-testid={'plan-card-' + plan.plan}
      className={cn(
        'relative flex flex-col',
        isCurrent && 'border-[var(--accent)]',
        isRecommended &&
          !isCurrent &&
          'border-[var(--accent)] ring-1 ring-[var(--accent)]',
      )}
    >
      <CardHeader>
        <div className="flex items-baseline justify-between gap-2">
          <CardTitle>{plan.name}</CardTitle>
          {isCurrent ? (
            <Badge tone="brand" size="sm">
              {t('badgeCurrent')}
            </Badge>
          ) : isRecommended ? (
            <Badge tone="brand" size="sm">
              {t('badgeRecommended')}
            </Badge>
          ) : null}
        </div>
        <CardDescription data-testid={'plan-card-price-' + plan.plan}>
          {annualPriceLabel ?? plan.priceLabel}
        </CardDescription>
        {plan.priceNote ? (
          <p className="mt-1 text-xs text-text-secondary">{plan.priceNote}</p>
        ) : null}
        {isAnnual && !plan.isCustom && plan.plan !== BillingPlan.FREE ? (
          <p
            className="mt-1 text-xs font-medium text-[var(--tone-brand-fg)]"
            data-testid={'plan-card-annual-note-' + plan.plan}
          >
            {t('annualSaveNote', { percent: ANNUAL_SAVINGS_PERCENT })}
          </p>
        ) : null}
      </CardHeader>

      {plan.isCustom ? (
        // Full-width Custom card: the feature list and the inline calculator
        // sit side-by-side on large screens so the stepper/summary can spread
        // into the extra horizontal room the full-width row affords.
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
          <ul className="flex-1 space-y-2 text-sm text-text-secondary">
            {plan.features.map((feature) => (
              <li key={feature} className="flex items-start gap-2">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <span>{feature}</span>
              </li>
            ))}
          </ul>
          <div className="lg:w-[28rem] lg:shrink-0">
            <CustomBuilder isCurrent={isCurrent} compact />
          </div>
        </div>
      ) : (
        <>
          <ul className="mb-6 flex-1 space-y-2 text-sm text-text-secondary">
            {plan.features.map((feature) => (
              <li key={feature} className="flex items-start gap-2">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <span>{feature}</span>
              </li>
            ))}
          </ul>
          {renderCta()}
        </>
      )}
      {error && !plan.isCustom ? (
        <p className="mt-2 text-sm text-status-error">{error}</p>
      ) : null}
      {subscription?.cancelAtPeriodEnd && isCurrent ? (
        <p className="mt-2 text-xs text-status-warning">
          {t('cancelAtPeriodEndNotice')}
        </p>
      ) : null}
    </Card>
  );
}
