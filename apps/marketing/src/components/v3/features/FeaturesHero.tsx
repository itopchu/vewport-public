import { SectionHead } from '@/components/v3/SectionHead';
import { StatBar } from '@/components/v3/StatBar';

/**
 * Features page hero — a split, type-led header. Left: the headline block
 * (`SectionHead`, eyebrow "Features"). Right: a `StatBar` of three real,
 * verifiable figures. No decorative chrome, no section number, no icon — the
 * hierarchy is carried by type, spacing, and the single hairline-divided stat
 * row. Copy is reused verbatim from the original v1 `FeaturesHero`.
 */
export function FeaturesHero(): JSX.Element {
  return (
    <section className="bg-aurora">
      <div className="mx-auto max-w-screen px-4 pb-12 pt-14 sm:px-6 sm:pt-24 lg:px-8 lg:pb-20">
        <div className="grid grid-cols-1 items-end gap-8 lg:grid-cols-[1.4fr_1fr] lg:gap-16">
          <SectionHead
            eyebrow="Features"
            title="Everything you need to run a screen network."
            lead="Designer, scheduler, media library, analytics, and integrations in one tool. Each section below is a real shipped feature, not a roadmap promise."
          />
          <StatBar
            stats={[
              { value: '10', label: 'Locales' },
              { value: '5', label: 'Display platforms' },
              { value: '6', label: 'Character pairing code' },
            ]}
          />
        </div>
      </div>
    </section>
  );
}
