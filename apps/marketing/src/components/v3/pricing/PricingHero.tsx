import { SectionHead } from '@/components/v3/SectionHead';

/**
 * Pricing page hero — a calm, centered headline block. No aurora, no product
 * frame, no numbering. The whole pitch is the type: every plan has every
 * feature, and the only choice is how much you use. The sub-line reuses the
 * verbatim production pricing lead.
 */
export function PricingHero(): JSX.Element {
  return (
    <section className="border-b border-line/60 bg-bg-base">
      <div className="mx-auto max-w-6xl px-4 pb-10 pt-14 sm:px-6 sm:pt-20 lg:px-8 lg:pb-16 lg:pt-28">
        <SectionHead
          align="center"
          eyebrow="Pricing"
          title={
            <>
              Every plan, every feature.
              <br className="hidden sm:block" />{' '}
              <span className="text-ink-2">
                You only choose screens and storage.
              </span>
            </>
          }
          lead="Four plans that differ only by screens and storage — every feature is on every plan, and team members are unlimited. Annual billing is 2 months free, and Custom lets you dial in exactly what you need."
        />
      </div>
    </section>
  );
}
