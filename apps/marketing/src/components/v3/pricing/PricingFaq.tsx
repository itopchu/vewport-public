import { SectionHead } from '@/components/v3/SectionHead';
import { FaqGrid } from '@/components/v3/FaqGrid';
import { PRICING_FAQS } from '@/lib/pricing-faqs';

/**
 * Pricing FAQ. Copy comes verbatim from the shared `PRICING_FAQS` source (the
 * same data that feeds the FAQPage JSON-LD), so the rendered Q/A can never drift
 * from the structured data — including the "6-character code" wording. Left-
 * aligned head, a two-column grid of plain hairline Panels. No icons.
 */
export function PricingFaq(): JSX.Element {
  return (
    <section id="faq" className="scroll-mt-20 border-t border-line/60 bg-bg-base">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead title="Common questions." />

        <FaqGrid items={PRICING_FAQS} interactive className="mt-8" />
      </div>
    </section>
  );
}
