'use client';

import { Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { type BillingSubscription, BillingPlan } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/shared/card';
import { openCustomerPortal } from '@/lib/billing-api';
import {
  planNameKey,
  subscriptionStatusKey,
} from '@/lib/format-billing';

interface CurrentPlanProps {
  subscription: BillingSubscription | null;
  loading: boolean;
  onRefresh: () => void;
}

/** Whole days from now until an ISO instant; negative once it has passed. */
function daysUntil(iso: string): number | null {
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return null;
  const ms = target - Date.now();
  return Math.ceil(ms / 86_400_000);
}

export function CurrentPlan({ subscription, loading }: CurrentPlanProps): JSX.Element {
  const t = useTranslations('billing.currentPlan');
  const tStatus = useTranslations('billing.subscriptionStatus');
  const tPlanName = useTranslations('billing.plans');
  const tCommon = useTranslations('common');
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

  const portalErrorFallback = t('openPortalError');

  async function handleManage(): Promise<void> {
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

  function formatDate(iso: string | null): string {
    if (!iso) return tCommon('dashPlaceholder');
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    return dateFmt.format(parsed);
  }

  if (loading) {
    return (
      <Card className="flex items-center gap-3" data-testid="current-plan-loading">
        <Loader2 className="h-5 w-5 animate-spin text-text-secondary" />
        <span className="text-sm text-text-secondary">{t('loading')}</span>
      </Card>
    );
  }

  if (!subscription) {
    return (
      <Card data-testid="current-plan">
        <CardHeader>
          <CardTitle>{t('title')}</CardTitle>
          <CardDescription>{t('empty')}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const planLabel = tPlanName(`${planNameKey(subscription.plan)}.name`);
  const statusLabel = tStatus(
    subscriptionStatusKey(subscription.status, subscription.plan),
  );
  const isFree = subscription.plan === BillingPlan.FREE;
  const isCustom = subscription.plan === BillingPlan.CUSTOM;

  // Free-period countdown copy: "ends in N days" / "ends today" / "ended".
  let freePeriodLabel: string | null = null;
  let freePeriodTone: 'normal' | 'warning' | 'error' = 'normal';
  if (isFree && subscription.freeExpiresAt) {
    if (subscription.freeExpired) {
      freePeriodLabel = t('freePeriodEnded', {
        date: formatDate(subscription.freeExpiresAt),
      });
      freePeriodTone = 'error';
    } else {
      const remaining = daysUntil(subscription.freeExpiresAt);
      if (remaining !== null) {
        freePeriodLabel =
          remaining <= 0
            ? t('freePeriodEndsToday')
            : t('freePeriodEndsIn', { days: remaining });
        freePeriodTone = remaining <= 7 ? 'warning' : 'normal';
      }
    }
  }

  // Custom: each paid screen-unit = 1 screen + 5 GB.
  const customScreens = subscription.screenAddonQuantity;

  return (
    <Card data-testid="current-plan">
      <CardHeader>
        <CardTitle>{t('titleWithPlan', { planName: planLabel })}</CardTitle>
        <CardDescription>{statusLabel}</CardDescription>
      </CardHeader>

      <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-text-tertiary">{t('fieldNextBillingDate')}</dt>
          <dd className="text-text-primary">{formatDate(subscription.currentPeriodEnd)}</dd>
        </div>

        {isFree ? (
          <div>
            <dt className="text-text-tertiary">{t('fieldFreePeriod')}</dt>
            <dd
              data-testid="current-plan-free-period"
              className={
                freePeriodTone === 'error'
                  ? 'text-status-error'
                  : freePeriodTone === 'warning'
                    ? 'text-status-warning'
                    : 'text-text-primary'
              }
            >
              {freePeriodLabel ?? tCommon('dashPlaceholder')}
            </dd>
          </div>
        ) : isCustom ? (
          <div>
            <dt className="text-text-tertiary">{t('fieldScreens')}</dt>
            <dd className="text-text-primary" data-testid="current-plan-screens">
              {t('screensValue', { count: customScreens })}
            </dd>
          </div>
        ) : null}

        <div>
          <dt className="text-text-tertiary">{t('fieldCancelsAtPeriodEnd')}</dt>
          <dd className="text-text-primary">
            {subscription.cancelAtPeriodEnd ? tCommon('yes') : tCommon('no')}
          </dd>
        </div>
      </dl>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          onClick={handleManage}
          disabled={portalLoading || subscription.plan === BillingPlan.FREE}
          data-testid="manage-stripe-button"
        >
          {portalLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('manageLoading')}
            </>
          ) : (
            t('manageCta')
          )}
        </Button>
        {portalError ? (
          <span className="text-sm text-status-error">{portalError}</span>
        ) : null}
      </div>
    </Card>
  );
}
