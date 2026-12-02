import type { LucideIcon } from 'lucide-react';
import { Check } from 'lucide-react';

export interface FeatureBullet {
  title: string;
  detail: string;
}

interface FeatureSectionProps {
  eyebrow: string;
  icon: LucideIcon;
  heading: string;
  intro: string;
  bullets: FeatureBullet[];
  /** Reverse the visual on alternating sections so the page doesn't look monotonous. */
  reverse?: boolean;
  /** Optional preview block — a self-contained mock of the surface being described. */
  preview?: React.ReactNode;
}

export function FeatureSection({
  eyebrow,
  icon: Icon,
  heading,
  intro,
  bullets,
  reverse,
  preview,
}: FeatureSectionProps): JSX.Element {
  return (
    <section className="section-seam bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <div
          className={
            'grid grid-cols-1 gap-8 lg:gap-12 [&>*]:min-w-0 ' +
            (preview ? 'lg:grid-cols-2 lg:items-center' : 'mx-auto max-w-2xl')
          }
        >
          <div className={reverse ? 'lg:order-2' : undefined}>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-bg-raised px-3 py-1 font-mono text-xs uppercase tracking-wider text-accent-fg">
              <Icon className="h-3 w-3" />
              {eyebrow}
            </span>
            <h2 className="mt-4 font-display text-3xl font-semibold tracking-tight text-ink-1 sm:text-4xl">
              {heading}
            </h2>
            <p className="mt-3 text-base text-ink-2">{intro}</p>
            <ul className="mt-6 grid gap-3 sm:grid-cols-2">
              {bullets.map((b) => (
                <li key={b.title} className="surface-card p-4">
                  <div className="flex items-start gap-2.5">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent-fg" />
                    <div className="min-w-0">
                      <div className="font-medium text-ink-1">{b.title}</div>
                      <p className="mt-1 text-sm leading-snug text-ink-3">
                        {b.detail}
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          {preview ? (
            <div className={reverse ? 'lg:order-1' : undefined}>{preview}</div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
