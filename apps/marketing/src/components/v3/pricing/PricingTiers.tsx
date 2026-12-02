'use client';

import Link from 'next/link';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { Panel } from '@/components/v3/Panel';
import { DotItem } from '@/components/v3/DotItem';
import { buttonVariants } from '@/components/v3/button-variants';
import { siteConfig } from '@/lib/site-config';
import {
  BUILDER_SCREEN_FEE,
  BUILDER_STORAGE_PER_SCREEN_GB,
  TIERS,
  annualMonthlyEquivalent,
  annualTotal,
  formatEur,
  type Tier,
} from '@/lib/pricing';

type BillingCycle = 'monthly' | 'annual';

/**
 * The four tier cards plus the billing toggle. Type-led, not icon-led: feature
 * rows are plain text with a small accent dot marker (no check icons here — the
 * checks belong only to the comparison matrix). The Professional tier is the one
 * focal card: a gradient-hairline `emphasis` Panel with a faint accent-soft wash
 * and a plain-text "Most popular" pill. Prices use `.t-stat` tabular numerals so
 * they never jitter between the monthly/annual states.
 */
export function PricingTiers(): JSX.Element {
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('monthly');

  return (
    <section className="bg-bg-base">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-14 lg:px-8 lg:py-20">
        <BillingToggle value={billingCycle} onChange={setBillingCycle} />

        <div className="mt-8 grid grid-cols-2 gap-3 pt-2 sm:gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {TIERS.map((tier) => (
            <TierCard key={tier.id} tier={tier} billingCycle={billingCycle} />
          ))}
        </div>

        <p className="mt-8 text-center text-sm text-ink-3">
          Every plan includes every feature and unlimited team members — you
          only choose screens and storage.{' '}
          <a href="#custom-builder" className="link-underline font-medium text-accent-fg">
            Build a Custom plan below.
          </a>
        </p>
      </div>
    </section>
  );
}

function BillingToggle({
  value,
  onChange,
}: {
  value: BillingCycle;
  onChange: (next: BillingCycle) => void;
}): JSX.Element {
  return (
    <div className="flex flex-col items-center gap-3">
      <div
        role="radiogroup"
        aria-label="Billing cycle"
        className="inline-flex rounded-lg border border-line bg-bg-raised p-1"
      >
        {(['monthly', 'annual'] as const).map((cycle) => {
          const active = value === cycle;
          return (
            <button
              key={cycle}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`billing-cycle-${cycle}`}
              onClick={() => onChange(cycle)}
              className={cn(
                'inline-flex min-h-[2.75rem] items-center justify-center rounded-md px-5 text-sm font-medium transition-colors',
                active
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-ink-3 hover:text-ink-1',
              )}
            >
              {cycle === 'monthly' ? 'Monthly' : 'Annual'}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-ink-3">
        {value === 'annual'
          ? 'Billed yearly — 2 months free on every paid plan.'
          : 'Switch to annual for 2 months free.'}
      </p>
    </div>
  );
}

function TierCard({
  tier,
  billingCycle,
}: {
  tier: Tier;
  billingCycle: BillingCycle;
}): JSX.Element {
  const monthly = tier.monthlyEur;
  const isFree = monthly === 0;
  const isAnnual = billingCycle === 'annual';

  const registerHref = siteConfig.links.register();
  const ctaHref = isFree
    ? registerHref
    : `${registerHref}${registerHref.includes('?') ? '&' : '?'}plan=${tier.id}`;

  return (
    <article data-testid={`pricing-tier-${tier.id}`} className="flex min-w-0">
      <Panel
        interactive
        emphasis={tier.highlight}
        className={cn('flex w-full min-w-0 flex-col p-4 sm:p-6', tier.highlight && 'bg-accent-soft')}
      >
        {tier.highlight ? (
          <span className="t-label mb-3 self-start text-accent-fg">Most popular</span>
        ) : null}

        <header>
          <h3 className="t-card-title text-ink-1">{tier.name}</h3>
          <p className="mt-1 text-sm text-ink-3">{tier.tagline}</p>
        </header>

        <Price tier={tier} isAnnual={isAnnual} />

      <ul className="mt-6 flex-1 space-y-2 text-sm text-ink-2 sm:space-y-2.5">
        {tier.bullets.map((bullet) => {
          const isInheritanceHeader = /^Everything in .+, plus:$/.test(bullet);
          if (isInheritanceHeader) {
            return (
              <li
                key={bullet}
                className="t-label pb-1 pt-3 text-ink-3"
              >
                {bullet}
              </li>
            );
          }
          return (
            <DotItem key={bullet}>
              <span className="tnum">{bullet}</span>
            </DotItem>
          );
        })}
      </ul>

      <div className="mt-7">
        <Link
          href={ctaHref}
          data-testid={`pricing-cta-${tier.id}`}
          className={buttonVariants({
            variant: tier.highlight ? 'primary' : 'secondary',
            className: 'w-full',
          })}
        >
          {tier.ctaLabel}
        </Link>
        </div>
      </Panel>
    </article>
  );
}

function Price({ tier, isAnnual }: { tier: Tier; isAnnual: boolean }): JSX.Element {
  const monthly = tier.monthlyEur;
  const isFree = monthly === 0;
  const isCustom = monthly === null;
  const displayPrice =
    monthly !== null && isAnnual ? annualMonthlyEquivalent(monthly) : monthly;

  return (
    <div className="mt-6">
      <div className="flex items-baseline gap-1.5">
        {isCustom ? (
          <span className="text-sm font-medium text-ink-3">from</span>
        ) : null}
        <span className="t-stat tnum text-ink-1">
          {isCustom
            ? formatEur(BUILDER_SCREEN_FEE)
            : isFree
              ? '€0'
              : formatEur(displayPrice ?? 0, { fractional: isAnnual })}
        </span>
        {!isFree ? <span className="text-sm text-ink-3">/mo</span> : null}
      </div>

      {isCustom ? (
        <p className="mt-2 text-xs text-ink-3">
          €{BUILDER_SCREEN_FEE} per screen (incl. {BUILDER_STORAGE_PER_SCREEN_GB}{' '}
          GB) · unlimited team members
        </p>
      ) : !isFree && monthly !== null ? (
        <p className="mt-2 text-xs tnum text-ink-3">
          {isAnnual
            ? `Billed ${formatEur(annualTotal(monthly))}/yr — 2 months free`
            : `Or ${formatEur(annualMonthlyEquivalent(monthly), { fractional: true })}/mo billed annually`}
        </p>
      ) : (
        <p className="mt-2 text-xs text-ink-3">1 month free — no credit card</p>
      )}
    </div>
  );
}
