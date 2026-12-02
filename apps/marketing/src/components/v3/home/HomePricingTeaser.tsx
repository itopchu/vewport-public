import Link from 'next/link';
import { getMessages, localizedHref } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';
import { cn } from '@/lib/utils';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { DotItem } from '@/components/v3/DotItem';
import { buttonVariants } from '@/components/v3/button-variants';
import { siteConfig } from '@/lib/site-config';
import { TIERS, formatEur, type Tier } from '@/lib/pricing';

/**
 * "Pricing" (v3 home) — the funnel audit's other headline gap (Phase 7, ADR
 * 194): the homepage never showed a price anywhere. A 3-tier teaser reusing
 * the SAME `TIERS` data the pricing page renders (never a paraphrase, so the
 * two can't drift): Free, Starter, and the highlighted Professional plan.
 * Custom is deliberately left off the teaser — it has no single price to
 * show — and is reachable, like the annual toggle and the full feature
 * comparison, via the "Compare all plans" link into `/pricing`.
 *
 * Monthly price only (no billing-cycle toggle here — that nuance belongs on
 * the full pricing page). Same plain hairline-Panel language as every other
 * v3 section; the highlighted tier reuses the pricing page's own
 * `emphasis` + `bg-accent-soft` treatment so the "most popular" signal reads
 * consistently in both places.
 */
export function HomePricingTeaser({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.pricingTeaser;
  const teaserTiers = TIERS.filter((tier) => tier.id !== 'custom');

  return (
    <section id="pricing" className="scroll-mt-20 section-seam bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          eyebrow={t.eyebrow}
          title={t.heading}
          lead={t.lead}
          actions={
            <Link
              href={localizedHref(locale, '/pricing')}
              className="link-underline font-medium text-accent-fg"
            >
              {t.compareLink}
            </Link>
          }
        />

        <div className="mt-8 grid grid-cols-1 gap-3 sm:gap-4 md:mt-16 md:grid-cols-3">
          {teaserTiers.map((tier) => (
            <TeaserCard key={tier.id} tier={tier} />
          ))}
        </div>
      </div>
    </section>
  );
}

function TeaserCard({ tier }: { tier: Tier }): JSX.Element {
  const registerHref = siteConfig.links.register();
  const ctaHref =
    tier.monthlyEur === 0 ? registerHref : `${registerHref}?plan=${tier.id}`;

  return (
    <Panel
      interactive
      emphasis={tier.highlight}
      className={cn('flex h-full flex-col', tier.highlight && 'bg-accent-soft')}
    >
      {tier.highlight ? (
        <span className="t-label mb-3 self-start text-accent-fg">Most popular</span>
      ) : null}

      <h3 className="t-card-title text-ink-1">{tier.name}</h3>
      <p className="mt-1 text-sm text-ink-3">{tier.tagline}</p>

      <div className="mt-5 flex items-baseline gap-1.5">
        <span className="t-stat tnum text-ink-1">{formatEur(tier.monthlyEur ?? 0)}</span>
        {tier.monthlyEur !== 0 ? <span className="text-sm text-ink-3">/mo</span> : null}
      </div>

      <ul className="mt-5 flex-1 space-y-2 text-sm text-ink-2">
        <DotItem>
          <span className="tnum">
            {tier.quotas.screens} screen{tier.quotas.screens === 1 ? '' : 's'} · {tier.quotas.storage}
          </span>
        </DotItem>
        <DotItem>Every feature unlocked — no tool limits</DotItem>
      </ul>

      <Link
        href={ctaHref}
        className={buttonVariants({
          variant: tier.highlight ? 'primary' : 'secondary',
          className: 'mt-6 w-full',
        })}
      >
        {tier.ctaLabel}
      </Link>
    </Panel>
  );
}
