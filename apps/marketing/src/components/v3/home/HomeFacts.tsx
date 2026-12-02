import type { Locale } from '@/lib/i18n/config';
import { SectionHead } from '@/components/v3/SectionHead';
import { FactsTable } from '@/components/v3/FactsTable';
import { EmbedBlock } from '@/components/v3/EmbedBlock';

/**
 * "Verifiable proof" (v3) — the honest answer to the fabricated logo wall a
 * beta product cannot earn. A split: the canonical `QUICK_FACTS` spec table on
 * one side, and a minimal mono snippet of the real pairing beat on the other.
 *
 * The snippet is the one place a mono code block is justified — it shows the
 * literal player URL, the highlighted 6-character pairing code, and the "online"
 * confirmation, which is exactly the syntax a first-time operator types. No
 * other section uses mono codes.
 *
 * English-only chrome: the facts are sourced from `lib/seo/facts` (machine-
 * readable parity with `/llms.txt`); the snippet shows literal product syntax.
 */
export function HomeFacts({ locale }: { locale: Locale }): JSX.Element {
  void locale;
  return (
    <section id="facts" className="section-seam bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          title="The facts, not a logo wall."
          lead="Vewport is in public beta, so we will not borrow a stranger's customer count. Here is what the product verifiably does — and the literal three lines it takes to put a screen online."
        />

        <div className="mt-8 grid grid-cols-1 gap-5 md:mt-16 lg:grid-cols-12 lg:gap-8">
          <div className="lg:col-span-7">
            <FactsTable />
          </div>

          <div className="lg:col-span-5">
            <EmbedBlock title="pair a screen">
              <p className="text-ink-3">› open the player URL on the screen</p>
              <p className="text-ink-2">play.vewport.com</p>
              <p className="mt-3 text-ink-3">› enter the code from your dashboard</p>
              <p className="text-ink-2">
                code <span className="text-accent-fg">7K2-PQ9</span>
              </p>
              <p className="mt-3 text-accent-bright">✓ screen online — playing your playlist</p>
            </EmbedBlock>
          </div>
        </div>
      </div>
    </section>
  );
}
