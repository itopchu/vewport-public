'use client';

import Link from 'next/link';
import { Check, Sparkles } from 'lucide-react';
import { siteConfig } from '@/lib/site-config';
import {
  BUILDER_SCREEN_FEE,
  TIERS,
  annualMonthlyEquivalent,
  formatEur,
  type Tier,
} from '@/lib/pricing';

interface TierCardsProps {
  billingCycle: 'monthly' | 'annual';
}

export function TierCards({ billingCycle }: TierCardsProps): JSX.Element {
  return (
    <section className="bg-bg-base">
      <div className="mx-auto max-w-screen px-4 pb-10 pt-4 sm:px-6 lg:px-8 lg:pb-14">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          {TIERS.map((tier) => (
            <TierCard key={tier.id} tier={tier} billingCycle={billingCycle} />
          ))}
        </div>
        <p className="mt-6 text-center text-sm text-ink-3">
          Every plan includes every feature and unlimited team members — you
          only choose screens and storage.
          <a
            href="#custom-builder"
            className="link-underline ml-1 font-medium text-accent-fg"
          >
            Build a Custom plan below.
          </a>
        </p>
      </div>
    </section>
  );
}

function TierCard({
  tier,
  billingCycle,
}: {
  tier: Tier;
  billingCycle: 'monthly' | 'annual';
}): JSX.Element {
  const monthly = tier.monthlyEur;
  const isFree = monthly === 0;
  // Custom is self-serve (monthlyEur === null): a build-your-own plan
  // that starts "from €5/mo", not a contact-sales card.
  const isCustom = monthly === null;
  const displayPrice =
    monthly !== null && billingCycle === 'annual'
      ? annualMonthlyEquivalent(monthly)
      : monthly;
  const ctaHref = isFree
    ? siteConfig.links.register()
    : `${siteConfig.links.register()}?plan=${tier.id}`;

  return (
    <article
      data-testid={`pricing-tier-${tier.id}`}
      className={
        'surface-card relative flex flex-col p-5 ' +
        (tier.highlight ? 'shadow-md ring-1 ring-accent-ring' : '')
      }
    >
      {tier.highlight ? (
        <span className="absolute -top-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-white shadow-sm">
          <Sparkles className="h-3 w-3" />
          Most popular
        </span>
      ) : null}
      <header>
        <h2 className="font-display text-lg font-semibold text-ink-1">
          {tier.name}
        </h2>
        <p className="mt-1 text-xs text-ink-3 sm:text-sm">{tier.tagline}</p>
      </header>
      <div className="mt-5">
        <div className="flex items-baseline gap-1">
          {isCustom ? (
            <span className="text-sm font-medium text-ink-3">from</span>
          ) : null}
          <span className="font-display text-4xl font-semibold tracking-tight text-ink-1">
            {isCustom
              ? formatEur(BUILDER_SCREEN_FEE)
              : isFree
                ? '€0'
                : formatEur(displayPrice ?? 0, {
                    fractional: billingCycle === 'annual',
                  })}
          </span>
          {!isFree ? <span className="text-sm text-ink-3">/mo</span> : null}
        </div>
        {isCustom ? (
          <p className="mt-1 text-xs text-ink-3">
            €{BUILDER_SCREEN_FEE} per screen (incl. 5 GB) · unlimited team members
          </p>
        ) : !isFree && monthly !== null ? (
          <p className="mt-1 text-xs text-ink-3">
            {billingCycle === 'annual'
              ? `Billed ${formatEur(monthly * 10)}/yr — 2 months free`
              : `Or ${formatEur(annualMonthlyEquivalent(monthly), { fractional: true })}/mo billed annually`}
          </p>
        ) : (
          <p className="mt-1 text-xs text-ink-3">
            1 month free — no credit card
          </p>
        )}
      </div>

      <ul className="mt-5 space-y-2 text-xs text-ink-2 sm:text-sm">
        {tier.bullets.map((bullet) => {
          // "Everything in <Tier>, plus:" lines mark the start of the
          // diff-from-lower-tier section. Render as a small dividing
          // sub-header rather than a checked bullet — the check would
          // imply it's a feature, not a structural marker.
          const isInheritanceHeader = /^Everything in .+, plus:$/.test(bullet);
          if (isInheritanceHeader) {
            return (
              <li
                key={bullet}
                className="pt-2 text-2xs font-semibold uppercase tracking-wider text-ink-3"
              >
                {bullet}
              </li>
            );
          }
          return (
            <li key={bullet} className="flex items-start gap-2">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent-fg" />
              <span>{bullet}</span>
            </li>
          );
        })}
      </ul>

      <div className="mt-auto pt-6">
        <Link
          href={ctaHref}
          className={
            'inline-flex w-full items-center justify-center rounded-md px-4 py-2.5 text-sm font-semibold transition-colors ' +
            (tier.highlight
              ? 'bg-accent text-white shadow-sm hover:bg-accent-hover'
              : 'border border-line-strong text-ink-1 hover:border-line-glow hover:text-accent-fg')
          }
          data-testid={`pricing-cta-${tier.id}`}
        >
          {tier.ctaLabel}
        </Link>
      </div>
    </article>
  );
}
