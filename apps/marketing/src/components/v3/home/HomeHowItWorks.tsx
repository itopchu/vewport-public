import { getMessages } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';

/**
 * "How it works" (v3 home) — the operator's three-beat loop: pair the screen,
 * build what it shows, set when it shows. It sits between the hero and the
 * content-model chapter because those answer different questions: this one is
 * what a person DOES, `PipelineDiagram` is how the content is STRUCTURED.
 *
 * PARITY REQUIREMENT: `home.howItWorks` is also the source for the HowTo
 * JSON-LD emitted by `src/routes/home.tsx`. Google only accepts HowTo markup
 * whose steps are visible on the page, so this section must stay rendered and
 * must keep using the same localized `steps` array — never a paraphrase.
 *
 * v3 house style: no decorative icons and no printed step numbers — the order
 * is carried by the semantic `<ol>` and by the heading, and the hierarchy by
 * type and spacing alone. Static; hover lift only, no entrance motion.
 */
export function HomeHowItWorks({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.howItWorks;

  return (
    <section id="how-it-works" className="scroll-mt-20 section-seam bg-bg-inset">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead eyebrow={t.eyebrow} title={t.heading} lead={t.subheading} />

        <ol className="mt-8 grid grid-cols-1 gap-3 sm:gap-4 md:mt-16 md:grid-cols-3">
          {t.steps.map((step) => (
            <li key={step.title} className="min-w-0">
              <Panel as="article" interactive className="flex h-full flex-col">
                <h3 className="t-card-title text-ink-1">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-2">{step.copy}</p>
              </Panel>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
