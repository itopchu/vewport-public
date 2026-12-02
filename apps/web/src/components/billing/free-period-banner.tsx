'use client';

import { AlertTriangle, Clock } from 'lucide-react';
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { BillingPlan, type BillingSubscription } from '@vewport/shared-types';
import { cn } from '@/lib/utils';

interface FreePeriodBannerProps {
  subscription: BillingSubscription | null;
}

/** Show the "expiring soon" banner once the free period is within this window. */
const SOON_THRESHOLD_DAYS = 14;

/** Whole days from now until an ISO instant; negative once it has passed. */
function daysUntil(iso: string): number | null {
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return null;
  return Math.ceil((target - Date.now()) / 86_400_000);
}

/**
 * In-page banner on the billing page for FREE orgs whose 1-month free period
 * has ended (hard block) or is ending soon (heads-up). Non-Free / paid
 * plans, and Free orgs comfortably inside the window, render nothing.
 *
 * The modal upgrade WALL (`FreePeriodWall`) is the global, action-blocking
 * surface fired from the api-client on a 403 FREE_PERIOD_EXPIRED; this
 * banner is the always-visible reminder a user sees when they open
 * Billing, before they ever hit a blocked mutation.
 */
export function FreePeriodBanner({ subscription }: FreePeriodBannerProps): JSX.Element | null {
  const t = useTranslations('billing.freePeriodBanner');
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

  if (
    !subscription ||
    subscription.plan !== BillingPlan.FREE ||
    !subscription.freeExpiresAt
  ) {
    return null;
  }

  const expiresLabel = (() => {
    const parsed = new Date(subscription.freeExpiresAt);
    return Number.isNaN(parsed.getTime())
      ? subscription.freeExpiresAt
      : dateFmt.format(parsed);
  })();

  if (subscription.freeExpired) {
    return (
      <div
        role="alert"
        data-testid="free-period-banner-expired"
        className="flex items-start gap-3 rounded-xl border border-status-error/40 bg-status-error/10 p-4"
      >
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-status-error" aria-hidden />
        <div className="text-sm">
          <p className="font-medium text-status-error">{t('expiredTitle')}</p>
          <p className="mt-0.5 text-text-secondary">
            {t('expiredBody', { date: expiresLabel })}
          </p>
        </div>
      </div>
    );
  }

  const remaining = daysUntil(subscription.freeExpiresAt);
  if (remaining === null || remaining > SOON_THRESHOLD_DAYS) {
    return null;
  }

  const isUrgent = remaining <= 7;
  return (
    <div
      role="status"
      data-testid="free-period-banner-soon"
      className={cn(
        'flex items-start gap-3 rounded-xl border p-4',
        isUrgent
          ? 'border-status-warning/40 bg-status-warning/10'
          : 'border-border bg-bg-secondary',
      )}
    >
      <Clock
        className={cn('mt-0.5 h-5 w-5 shrink-0', isUrgent ? 'text-status-warning' : 'text-text-secondary')}
        aria-hidden
      />
      <div className="text-sm">
        <p className={cn('font-medium', isUrgent ? 'text-status-warning' : 'text-text-primary')}>
          {remaining <= 0
            ? t('soonTitleToday')
            : t('soonTitle', { days: remaining })}
        </p>
        <p className="mt-0.5 text-text-secondary">
          {t('soonBody', { date: expiresLabel })}
        </p>
      </div>
    </div>
  );
}
