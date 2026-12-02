'use client';

import type { Dispatch, SetStateAction } from 'react';
import { ANNUAL_DISCOUNT } from '@/lib/pricing';

interface PricingHeroProps {
  billingCycle: 'monthly' | 'annual';
  setBillingCycle: Dispatch<SetStateAction<'monthly' | 'annual'>>;
}

/**
 * The annual-savings badge percentage, DERIVED from the single
 * {@link ANNUAL_DISCOUNT} source of truth (0.17) rather than hardcoded — so the
 * copy can never drift from the actual annual math (annual = 10× monthly).
 */
const ANNUAL_SAVINGS_PERCENT = Math.round(ANNUAL_DISCOUNT * 100);

export function PricingHero({ billingCycle, setBillingCycle }: PricingHeroProps): JSX.Element {
  return (
    <section className="bg-aurora">
      <div className="mx-auto max-w-screen px-4 pb-8 pt-14 sm:px-6 sm:pt-20 lg:px-8 lg:pb-10">
        <div className="mx-auto max-w-2xl text-center">
          <p className="eyebrow animate-fade-in">Pricing</p>
          <h1 className="mt-4 animate-fade-in-up font-display text-4xl font-semibold leading-[1.08] tracking-tight text-ink-1 sm:text-5xl lg:text-6xl">
            Every plan, every feature. You only choose screens and storage.
          </h1>
          <p className="mx-auto mt-4 max-w-xl animate-fade-in-up text-base text-ink-2 sm:text-lg">
            No tool limits on any plan — unlimited designs, video walls,
            streaming, analytics and the API are in all four. Start free for
            1 month, then pick a plan or build your own with the Custom dial
            below.
          </p>

          <div
            role="radiogroup"
            aria-label="Billing cycle"
            className="mx-auto mt-7 inline-flex items-center gap-1 rounded-full border border-line-strong bg-bg-raised p-1"
          >
            <button
              type="button"
              role="radio"
              aria-checked={billingCycle === 'monthly'}
              onClick={() => setBillingCycle('monthly')}
              className={
                'rounded-full px-4 py-1.5 text-sm font-medium transition-colors ' +
                (billingCycle === 'monthly'
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-ink-2 hover:text-ink-1')
              }
              data-testid="billing-cycle-monthly"
            >
              Monthly
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={billingCycle === 'annual'}
              onClick={() => setBillingCycle('annual')}
              className={
                'inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-medium transition-colors ' +
                (billingCycle === 'annual'
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-ink-2 hover:text-ink-1')
              }
              data-testid="billing-cycle-annual"
            >
              Annual
              <span
                className={
                  'rounded-full px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide ' +
                  (billingCycle === 'annual'
                    ? 'bg-white/20 text-white'
                    : 'bg-accent-soft text-accent-fg')
                }
              >
                {`–${ANNUAL_SAVINGS_PERCENT}%`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
