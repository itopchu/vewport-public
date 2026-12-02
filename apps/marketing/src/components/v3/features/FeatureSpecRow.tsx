import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { DotItem } from '@/components/v3/DotItem';

export interface FeatureBullet {
  title: string;
  detail: string;
}

export interface SpecItem {
  label: string;
  value: string;
}

interface FeatureSpecRowProps {
  /** Optional small text kicker above the heading. No number, no icon. */
  eyebrow?: string;
  heading: string;
  intro: string;
  bullets: FeatureBullet[];
  /** Optional plain mono spec strip (label — value pairs, tabular numerals). */
  specStrip?: SpecItem[];
  /** Flip the columns so alternating rows don't read monotonously. */
  reverse?: boolean;
  /** The product preview that anchors the row (rendered in a bordered frame). */
  preview?: ReactNode;
}

/**
 * A single alternating feature row — left column tells the story (eyebrow,
 * heading, lead, a clean dotted bullet list, an optional mono spec strip),
 * right column shows the product preview inside a hairline frame. Data-driven
 * and reused five times across the page. No per-section icon, no number: the
 * bullet markers are subtle accent dots, NOT check icons. Static, hover-only.
 */
export function FeatureSpecRow({
  eyebrow,
  heading,
  intro,
  bullets,
  specStrip,
  reverse,
  preview,
}: FeatureSpecRowProps): JSX.Element {
  return (
    <section className="section-seam bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2 lg:items-center lg:gap-16 [&>*]:min-w-0">
          <div className={cn(reverse && 'lg:order-2')}>
            {eyebrow !== undefined && <Eyebrow label={eyebrow} className="mb-4" />}
            <h2 className="t-h2 text-ink-1">{heading}</h2>
            <p className="t-lead mt-3 max-w-[38rem] text-ink-2 sm:mt-4">{intro}</p>

            <ul className="mt-6 flex flex-col gap-3.5 sm:mt-8 sm:gap-5">
              {bullets.map((b) => (
                <DotItem key={b.title}>
                  <span className="font-medium text-ink-1">{b.title}</span>{' '}
                  <span className="text-ink-3">{b.detail}</span>
                </DotItem>
              ))}
            </ul>

            {specStrip !== undefined && specStrip.length > 0 && (
              <dl className="mt-8 flex flex-wrap gap-x-8 gap-y-3 border-t border-line pt-6 font-mono text-xs">
                {specStrip.map((spec) => (
                  <div key={spec.label} className="flex items-baseline gap-2">
                    <dt className="uppercase tracking-wider text-ink-3">{spec.label}</dt>
                    <dd className="tnum text-ink-1">{spec.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>

          {preview !== undefined && (
            <div
              className={cn(
                '[&>*]:transition-colors [&>*]:hover:border-line-strong',
                reverse && 'lg:order-1',
              )}
            >
              {preview}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
