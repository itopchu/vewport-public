import { getMessages } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';

/**
 * "The status quo" (v3 home) — the pain-framing section the funnel audit
 * flagged as missing (Phase 7, ADR 194): the homepage went straight from the
 * hero to the solution with no problem beat in between. Sits right after the
 * hero and before `HomeHowItWorks`, so a visitor who scrolls past the fold
 * sees what is broken today before seeing how Vewport fixes it.
 *
 * Same house style as every other v3 section: no decorative icons, no
 * numbered list — three plain `Panel`s carried by type and spacing alone.
 * `bg-bg-base` keeps the transition out of the hero's `bg-aurora` gentle;
 * the next section (`HomeHowItWorks`) switches to `bg-bg-inset` so the two
 * beats read as visually distinct, not another interchangeable card grid.
 */
export function HomeProblem({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.problem;
  return (
    <section aria-label={t.eyebrow} className="section-seam bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead eyebrow={t.eyebrow} title={t.heading} lead={t.subheading} />

        <ul className="mt-8 grid grid-cols-1 gap-3 sm:gap-4 md:mt-16 md:grid-cols-3">
          {t.points.map((point) => (
            <li key={point.title} className="min-w-0">
              <Panel as="article" className="flex h-full flex-col">
                <h3 className="t-card-title text-ink-1">{point.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-2">{point.copy}</p>
              </Panel>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
