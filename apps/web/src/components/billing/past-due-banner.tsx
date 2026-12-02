'use client';

import { AlertTriangle, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { BillingSubscription } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { openCustomerPortal } from '@/lib/billing-api';

interface PastDueBannerProps {
  subscription: BillingSubscription | null;
}

/**
 * In-page warning on the billing page while the org's subscription is in
 * the dunning grace window (`pastDueSince` set): a payment failed, the paid
 * plan is still active, and unless the payment method is fixed before
 * `graceDeadline` the workspace drops to the Free plan. The button opens
 * the Stripe customer portal (the same mutation the "Manage billing"
 * button uses) where the customer can update their card.
 */
export function PastDueBanner({ subscription }: PastDueBannerProps): JSX.Element | null {
  const t = useTranslations('billing.pastDue');
  const locale = useLocale();
  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
    [locale],
  );

  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const portalErrorFallback = t('portalError');

  if (!subscription || !subscription.pastDueSince) {
    return null;
  }

  const deadlineLabel = (() => {
    if (!subscription.graceDeadline) return null;
    const parsed = new Date(subscription.graceDeadline);
    return Number.isNaN(parsed.getTime())
      ? subscription.graceDeadline
      : dateFmt.format(parsed);
  })();

  async function handleUpdatePayment(): Promise<void> {
    setPortalError(null);
    setPortalLoading(true);
    try {
      const { url } = await openCustomerPortal(
        typeof window !== 'undefined' ? window.location.href : undefined,
      );
      if (typeof window !== 'undefined') {
        window.location.href = url;
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : portalErrorFallback;
      setPortalError(message);
    } finally {
      setPortalLoading(false);
    }
  }

  return (
    <div
      role="alert"
      data-testid="past-due-banner"
      className="flex flex-col gap-3 rounded-xl border border-status-warning/40 bg-status-warning/10 p-4 sm:flex-row sm:items-start"
    >
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-status-warning" aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium text-status-warning">{t('title')}</p>
        <p className="mt-0.5 text-text-secondary">
          {deadlineLabel
            ? t('body', { date: deadlineLabel })
            : t('bodyNoDate')}
        </p>
        {portalError ? (
          <p className="mt-1 text-status-error">{portalError}</p>
        ) : null}
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="shrink-0 self-start"
        disabled={portalLoading}
        onClick={() => void handleUpdatePayment()}
      >
        {portalLoading ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : null}
        {t('updatePayment')}
      </Button>
    </div>
  );
}
