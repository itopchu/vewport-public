import { getMessages } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';
import { SectionHead } from '@/components/v3/SectionHead';
import { SpotlightCard } from '@/components/v3/SpotlightCard';
import { VerticalImage, VERTICAL_SLUGS } from '@/components/v3/VerticalImage';

/**
 * "Who it's for" (v3) — the honest trust signal: the vertical categories Vewport
 * was built for (not invented customer logos), each on a hover-lit SpotlightCard
 * with a generic on-brand scene render (see VerticalImage / IMAGE-PLAN.md — no
 * fabricated customer logos, Vewport is in beta).
 *
 * ⚠ ATTENTION POINT — the per-vertical blurbs below are draft English copy; before
 * any promotion, finalize + localize them. The category NAMES come from the
 * localized `home.trust.categories`; the blurbs AND the vertical image slugs are
 * index-aligned to that array.
 */
const PLACEHOLDER_BLURBS: readonly string[] = [
  'Menus that switch from breakfast to dinner on their own.',
  'Promotions and price boards kept current across every aisle.',
  'Lobby welcomes, wayfinding, and team dashboards.',
  'Announcements and timetables on every corridor screen.',
  'Waiting-room info and queue updates, always up to date.',
  'Front-desk, events, and amenity boards in the lobby.',
];

export function HomeTrust({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.trust;
  return (
    <section id="who-its-for" aria-label={t.eyebrow} className="section-seam bg-bg-inset">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          eyebrow={t.eyebrow}
          title="Made for the places that run unattended."
          lead="No dedicated signage team required — these are the spaces a single operator keeps on the wall."
        />

        <ul className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-2 sm:gap-4 md:mt-16 lg:grid-cols-3">
          {t.categories.map((category, i) => (
            <SpotlightCard key={category} as="li" className="min-w-0 p-4 sm:p-5">
              <div className="flex flex-col gap-3 sm:gap-4">
                {/* On-brand scene render. Dropped on phones (hidden sm:block) to
                    keep the mobile grid text-dense; shown from sm up. */}
                <VerticalImage
                  slug={VERTICAL_SLUGS[i] ?? 'restaurants'}
                  alt={category}
                  className="hidden sm:block"
                />
                <div>
                  <h3 className="t-card-title text-ink-1">{category}</h3>
                  <p className="mt-1 text-sm text-ink-3">{PLACEHOLDER_BLURBS[i] ?? ''}</p>
                </div>
              </div>
            </SpotlightCard>
          ))}
        </ul>
      </div>
    </section>
  );
}
