'use client';

import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { BillingPlan } from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { QueryError } from '@/components/shared/query-error';
import { CurrentPlan } from '@/components/billing/current-plan';
import { FreePeriodBanner } from '@/components/billing/free-period-banner';
import { PastDueBanner } from '@/components/billing/past-due-banner';
import { InvoiceTable } from '@/components/billing/invoice-table';
import { PlanCard } from '@/components/billing/plan-card';
import { PlanComparison } from '@/components/billing/plan-comparison';
import {
  useLocalizedPlans,
  withPrices,
} from '@/components/billing/plan-definitions';
import { useInvoices, useSubscription, useSoftwareRights } from '@/hooks/useBilling';
import { useBillingStore } from '@/stores/billingStore';
import { SelfDeployedBilling } from '@/components/billing/SelfDeployedBilling';
import { Card } from '@/components/shared/card';
import { Loader2 } from 'lucide-react';

function normalizePlanParam(raw: string | null): BillingPlan | null {
  if (!raw) return null;
  switch (raw) {
    case BillingPlan.FREE:
    case BillingPlan.STARTER:
    case BillingPlan.PROFESSIONAL:
    case BillingPlan.CUSTOM:
      return raw;
    default:
      return null;
  }
}

export default function BillingPage(): JSX.Element {
  const t = useTranslations('billing.software');
  const rights = useSoftwareRights();
  if (rights.isError) return <div className="mx-auto max-w-[80rem] space-y-6"><PageHeader title={t('title')} /><QueryError testId="software-rights-error" message={t('loadError')} onRetry={() => void rights.refetch()} /></div>;
  if (!rights.data) return <div className="mx-auto max-w-[80rem] space-y-6"><PageHeader title={t('title')} /><Card role="status" data-testid="software-rights-loading" className="flex items-center gap-3"><Loader2 aria-hidden className="h-5 w-5 animate-spin text-text-secondary" /><p className="text-sm text-text-secondary">{t('loading')}</p></Card></div>;
  if (rights.data.profile === 'self-deployed') return <SelfDeployedBilling rights={rights.data} onRefresh={() => void rights.refetch()} refreshing={rights.isFetching} />;
  return <LegacyBillingPage />;
}

function LegacyBillingPage(): JSX.Element {
  const tPage = useTranslations('billing.page');
  const searchParams = useSearchParams();
  const suggested = normalizePlanParam(searchParams.get('suggested'));
  const setSuggestedPlan = useBillingStore((s) => s.setSuggestedPlan);
  // `billingStore` stays the upgrade-prompt coordination store; we keep the
  // subscription mirrored into it so cross-component readers (and the
  // org-switch flush in resetDomainStores) stay consistent. The page itself
  // now reads the subscription from the org-keyed TanStack Query cache.
  const setSubscription = useBillingStore((s) => s.setSubscription);

  const {
    data: subscription,
    isLoading: subscriptionLoading,
    isError: subscriptionIsError,
    error: subscriptionError,
    refetch: refetchSubscription,
  } = useSubscription();

  const { data: invoices, isLoading: invoicesLoading } = useInvoices();

  useEffect(() => {
    setSuggestedPlan(suggested);
  }, [suggested, setSuggestedPlan]);

  // Mirror the query result (including the org-switch reset to undefined)
  // into the coordination store so any reader outside this page sees the
  // same subscription the page is rendering.
  useEffect(() => {
    setSubscription(subscription ?? null);
  }, [subscription, setSubscription]);

  const localizedPlans = useLocalizedPlans();
  const catalog = useMemo(
    () =>
      withPrices(localizedPlans, {
        BILLING_PRICE_STARTER: process.env.NEXT_PUBLIC_BILLING_PRICE_STARTER,
        BILLING_PRICE_PROFESSIONAL:
          process.env.NEXT_PUBLIC_BILLING_PRICE_PROFESSIONAL,
      }),
    [localizedPlans],
  );

  const currentSubscription = subscription ?? null;
  const currentPlan = currentSubscription?.plan ?? null;

  // The named self-serve tiers (Free / Starter / Pro) render 3-up so each
  // card breathes; the Custom tier carries an inline calculator, so it gets
  // its own full-width row below where the stepper + summary can spread out.
  const standardPlans = catalog.filter((plan) => !plan.isCustom);
  const customPlan = catalog.find((plan) => plan.isCustom);

  return (
    <div className="mx-auto max-w-[80rem] space-y-6">
      <PageHeader title={tPage('title')} description={tPage('description')} />

      {subscriptionIsError && (
        <QueryError
          testId="billing-subscription-error"
          message={tPage('loadSubscriptionError')}
          error={subscriptionError}
          onRetry={() => void refetchSubscription()}
        />
      )}

      <PastDueBanner subscription={currentSubscription} />

      <FreePeriodBanner subscription={currentSubscription} />

      <CurrentPlan
        subscription={currentSubscription}
        loading={subscriptionLoading}
        onRefresh={async () => {
          await refetchSubscription();
        }}
      />

      <section data-testid="plan-cards" className="space-y-4">
        <h2 className="font-display text-lg font-semibold text-text-primary">
          {tPage('plansHeading')}
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {standardPlans.map((plan) => (
            <PlanCard
              key={plan.plan}
              plan={plan}
              currentPlan={currentPlan}
              subscription={currentSubscription}
            />
          ))}
        </div>
        {customPlan ? (
          <div className="grid grid-cols-1">
            <PlanCard
              key={customPlan.plan}
              plan={customPlan}
              currentPlan={currentPlan}
              subscription={currentSubscription}
            />
          </div>
        ) : null}
        <PlanComparison currentPlan={currentPlan} />
      </section>

      <InvoiceTable invoices={invoices ?? []} loading={invoicesLoading} />
    </div>
  );
}
