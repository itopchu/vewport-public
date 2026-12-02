import { getMessages } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { Locale } from '@/lib/i18n/config';
import { SectionHead } from '@/components/v3/SectionHead';
import { SpotlightCard } from '@/components/v3/SpotlightCard';

/**
 * "What you get" (v3) — an asymmetric mosaic. The three real `featureGrid.items`
 * (the localized core jobs: make a screen, decide when it shows, run on what you
 * have) take the larger cells; a handful of small, honest capability tiles round
 * out the wall. Every cell is just a `.t-card-title` plus copy on a SpotlightCard
 * — no icon, no code, no section number. Spans vary so it never reads as a
 * uniform 3-up grid.
 *
 * The capability tiles below the localized items are inline English and only
 * state things the product verifiably does (video walls, offline playback,
 * account security on every tier, ten locales — all from `lib/seo/facts`).
 */

interface CapabilityTile {
  title: string;
  copy: string;
}

/**
 * Local dedupe for the bento cells — a SpotlightCard with the `.t-card-title`
 * and copy. The asymmetric column spans stay caller-controlled via `className`.
 */
function BentoTile({
  item,
  className,
}: {
  item: { title: string; copy: string };
  className?: string;
}): JSX.Element {
  return (
    <SpotlightCard as="article" className={cn('min-w-0', className)}>
      <h3 className="t-card-title text-ink-1">{item.title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-ink-2">{item.copy}</p>
    </SpotlightCard>
  );
}

const CAPABILITIES: readonly CapabilityTile[] = [
  {
    title: 'Video walls',
    copy: 'Stitch several screens into one canvas — grid layouts with bezel accounting, driven from the same content.',
  },
  {
    title: 'Offline playback',
    copy: 'A screen keeps running its cached schedule when the internet drops, and resyncs on its own when it returns.',
  },
  {
    title: 'Security on every tier',
    copy: 'Two-factor authentication and verified domains are not gated behind an enterprise upsell — they are available on every plan, including Free.',
  },
  {
    title: 'Ten languages',
    copy: 'Fully localized across English, Dutch, German, French, Spanish, Italian, Portuguese, Polish, Russian, and Turkish.',
  },
];

export function HomeBento({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.featureGrid;
  const [first, second, third] = t.items;
  const [primaryCapability, ...restCapabilities] = CAPABILITIES;
  return (
    <section id="features" className="section-seam bg-bg-inset">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead title={t.heading} lead={t.subheading} />

        <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-2 sm:gap-4 md:mt-16 lg:grid-cols-6">
          {/* Row 1 — two of the three core jobs, the wider focal cells. */}
          {first !== undefined && (
            <BentoTile item={first} className="col-span-2 lg:col-span-4" />
          )}
          {second !== undefined && (
            <BentoTile item={second} className="lg:col-span-2" />
          )}

          {/* Row 2 — the third core job + the first capability tile. */}
          {third !== undefined && (
            <BentoTile item={third} className="lg:col-span-2" />
          )}
          {primaryCapability !== undefined && (
            <BentoTile item={primaryCapability} className="col-span-2 lg:col-span-4" />
          )}

          {/* Row 3 — three honest capability tiles, even thirds. */}
          {restCapabilities.map((tile) => (
            <BentoTile key={tile.title} item={tile} className="lg:col-span-2" />
          ))}
        </div>
      </div>
    </section>
  );
}
