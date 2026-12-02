import { getMessages } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';

/**
 * "Runs on what you already have" (v3 home) — the compact landing-page answer to
 * the top signage buyer objection ("will my screen work?"). The full docs-style
 * matrix lives on the features page (`CompatibilityMatrix`, id="supported-displays");
 * here we surface the same platforms as a dense, type-led chip band so the home
 * page acknowledges hardware support without re-printing the whole table (which
 * would add real mobile height). Copy is verbatim from `home.compatibility` — the
 * single localized source — so the two presentations never drift. No device logos
 * (we don't ship them) and no decorative icons: on-brand, the hierarchy is type
 * and spacing. Static below the fold — hover lift only, no entrance motion.
 */
export function HomeDevices({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.compatibility;

  return (
    <section id="runs-on" aria-label={t.eyebrow} className="section-seam bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead eyebrow={t.eyebrow} title={t.heading} lead={t.subheading} />

        <Panel className="mt-8 p-0 lg:mt-16">
          <div className="flex items-center gap-2 border-b border-line px-4 py-3.5 sm:px-6">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent-bright" />
            <p className="t-label text-ink-2">{t.worksLabel}</p>
          </div>

          <ul
            aria-label={t.worksLabel}
            className="flex flex-wrap gap-2 p-4 sm:gap-2.5 sm:p-6"
          >
            {t.works.map((item) => (
              <li
                key={item.title}
                className="inline-flex items-center rounded-full border border-line bg-bg-elevated px-3 py-1.5 text-sm font-medium text-ink-1 transition-colors hover:border-line-strong"
              >
                {item.title}
              </li>
            ))}
          </ul>

          <p className="border-t border-line px-4 py-3.5 text-sm text-ink-3 sm:px-6">
            <span className="font-semibold text-ink-2">{t.fallbackLabel}</span>{' '}
            {t.fallbackCopy}
          </p>
        </Panel>
      </div>
    </section>
  );
}
