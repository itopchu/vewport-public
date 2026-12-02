import { getMessages, localizedHref } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';
import { SectionHead } from '@/components/v3/SectionHead';
import { FaqGrid } from '@/components/v3/FaqGrid';

/**
 * Home FAQ (v3) — the top questions, reused verbatim from `home.faq.items`.
 * That SAME array feeds `faqPageJsonLd` in the home route, so the rendered
 * question/answer text must stay byte-identical to keep structured-data parity.
 *
 * A clean two-column list of hairline Panels: the question as a `.t-card-title`,
 * the answer in `text-ink-2`. The cross-link to the pricing FAQ is preserved.
 * Static below the fold — hover lift only, no entrance, no scroll motion.
 */
export function HomeFaq({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.faq;
  return (
    <section id="faq" className="section-seam bg-bg-inset">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          title={t.heading}
          lead={
            <>
              {t.seeMorePrefix}{' '}
              <a
                href={`${localizedHref(locale, '/pricing')}#faq`}
                className="link-underline font-medium text-accent-fg"
              >
                {t.seeMoreLink}
              </a>
              {t.seeMoreSuffix}
            </>
          }
        />

        <FaqGrid items={t.items} interactive className="mt-8 md:mt-16" />
      </div>
    </section>
  );
}
