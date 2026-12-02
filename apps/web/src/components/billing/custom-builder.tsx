'use client';

import { Loader2, Minus, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CUSTOM_PRICING, CUSTOM_STORAGE_GB_PER_SCREEN } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { cn } from '@/lib/utils';
import { startCustomCheckout } from '@/lib/billing-api';

/** Stepper constraints. screens ≥ 1. */
const MIN_SCREENS = 1;
const MAX_SCREENS = 100;

interface CustomBuilderConfig {
  screens: number;
}

interface CustomBuilderBreakdown {
  /** screens × €5 — the whole monthly total. */
  monthlyTotal: number;
  /** Derived: screens × 5 GB. */
  storageGb: number;
}

/**
 * The same honest math as the marketing calculator and the API-side
 * quote: price = screens × €5. One screen-unit bundles 1 screen + 5 GB
 * (never sold apart). Team membership is unlimited on every plan, so
 * screens are the only purchasable quantity. Pure + memoisable so the
 * UI and the price agree.
 */
function computeBreakdown(config: CustomBuilderConfig): CustomBuilderBreakdown {
  const screens = Math.min(MAX_SCREENS, Math.max(MIN_SCREENS, Math.floor(config.screens)));
  return {
    monthlyTotal: screens * CUSTOM_PRICING.screenUnitEur,
    storageGb: screens * CUSTOM_STORAGE_GB_PER_SCREEN,
  };
}

interface CustomBuilderProps {
  /** Whether the Custom plan is the org's current plan (CTA reflects it). */
  isCurrent: boolean;
  /** Compact variant used inside the plan card (drops surrounding chrome). */
  compact?: boolean;
}

/**
 * Self-serve Custom-tier builder. A single screens stepper drives a live
 * €/mo total and derived storage, then starts a `/billing/checkout/custom`
 * session. Mirrors the marketing calculator's model exactly so a price
 * quoted on the site matches one quoted in-app.
 */
export function CustomBuilder({ isCurrent, compact = false }: CustomBuilderProps): JSX.Element {
  const t = useTranslations('billing.customBuilder');
  const locale = useLocale();

  const [screens, setScreens] = useState(MIN_SCREENS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eurFmt = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: 'EUR',
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }),
    [locale],
  );

  const breakdown = useMemo(() => computeBreakdown({ screens }), [screens]);

  const storageLabel = t('storageValue', { gb: breakdown.storageGb });
  const checkoutErrorFallback = t('checkoutError');

  async function handleCheckout(): Promise<void> {
    setError(null);
    setLoading(true);
    try {
      const origin =
        typeof window !== 'undefined' ? window.location.origin + '/billing' : undefined;
      const session = await startCustomCheckout(
        screens,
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

  return (
    <div
      className={cn('flex flex-col gap-4', !compact && 'rounded-xl border border-border p-4')}
      data-testid="custom-builder"
    >
      <Stepper
        label={t('screensLabel')}
        hint={t('screensHint')}
        value={screens}
        min={MIN_SCREENS}
        max={MAX_SCREENS}
        unitLabel={t('screensUnit', { count: screens })}
        decAria={t('screensDecAria')}
        incAria={t('screensIncAria')}
        onChange={setScreens}
        testId="custom-builder-screens"
      />

      <dl className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-bg-secondary p-3 text-center text-xs">
        <div>
          <dt className="text-text-tertiary">{t('summaryStorage')}</dt>
          <dd className="mt-0.5 font-medium text-text-primary" data-testid="custom-builder-storage">
            {storageLabel}
          </dd>
        </div>
        <div>
          <dt className="text-text-tertiary">{t('summaryScreens')}</dt>
          <dd className="mt-0.5 font-medium text-text-primary">
            {t('screensValue', { count: screens })}
          </dd>
        </div>
      </dl>

      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-text-secondary">{t('totalLabel')}</span>
        <span className="font-display text-2xl font-bold text-text-primary" data-testid="custom-builder-total">
          {t('perMonth', { price: eurFmt.format(breakdown.monthlyTotal) })}
        </span>
      </div>

      <Button
        variant="primary"
        onClick={() => void handleCheckout()}
        disabled={loading || isCurrent}
        data-testid="custom-builder-checkout"
      >
        {loading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('ctaRedirecting')}
          </>
        ) : isCurrent ? (
          t('ctaCurrent')
        ) : (
          t('cta')
        )}
      </Button>

      {error ? (
        <p className="text-sm text-status-error" data-testid="custom-builder-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface StepperProps {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  unitLabel: string;
  decAria: string;
  incAria: string;
  onChange: (next: number) => void;
  testId: string;
}

function Stepper({
  label,
  hint,
  value,
  min,
  max,
  unitLabel,
  decAria,
  incAria,
  onChange,
  testId,
}: StepperProps): JSX.Element {
  const atMin = value <= min;
  const atMax = value >= max;
  return (
    <div data-testid={testId}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-text-primary">{label}</span>
        <span className="text-sm text-text-secondary" data-testid={testId + '-value'}>
          {unitLabel}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-text-tertiary">{hint}</p>
      <div className="mt-2 inline-flex items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(Math.max(min, value - 1))}
          disabled={atMin}
          aria-label={decAria}
          data-testid={testId + '-dec'}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-bg-tertiary text-text-secondary transition-colors hover:border-border-strong hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Minus className="h-4 w-4" aria-hidden />
        </button>
        <span
          className="min-w-[2.5rem] text-center font-mono text-base font-semibold tabular-nums text-text-primary"
          data-testid={testId + '-display'}
        >
          {value}
        </span>
        <button
          type="button"
          onClick={() => onChange(Math.min(max, value + 1))}
          disabled={atMax}
          aria-label={incAria}
          data-testid={testId + '-inc'}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-bg-tertiary text-text-secondary transition-colors hover:border-border-strong hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
