import { SpotlightCard } from '@/components/v3/SpotlightCard';
import { DotItem } from '@/components/v3/DotItem';

export interface Vertical {
  title: string;
  pitch: string;
  highlights: string[];
}

/**
 * The verticals grid — one interactive hairline `SpotlightCard` per category.
 * Type-led: the vertical name (`t-card-title`) and its short pitch carry each
 * card; the per-category highlights drop into shared `DotItem` rows. NO icons —
 * the original lucide vertical glyphs are intentionally dropped, the hierarchy
 * is the heading + spacing alone. Copy is passed through verbatim from the route
 * data, so i18n/SEO parity is untouched.
 */
export function VerticalGrid({ verticals }: { verticals: readonly Vertical[] }): JSX.Element {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
      {verticals.map((vertical) => (
        <SpotlightCard key={vertical.title} as="article" className="flex min-w-0 flex-col">
          <h3 className="t-card-title text-ink-1">{vertical.title}</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-2">{vertical.pitch}</p>
          <ul className="mt-5 flex flex-col gap-2 border-t border-line pt-5 text-sm text-ink-3">
            {vertical.highlights.map((highlight) => (
              <DotItem key={highlight}>{highlight}</DotItem>
            ))}
          </ul>
        </SpotlightCard>
      ))}
    </div>
  );
}
