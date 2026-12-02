import Image, { type StaticImageData } from 'next/image';
import { cn } from '@/lib/utils';

// Generated vertical scenes (16:10, ~1280×800 webp), produced on-brand via the
// local SDXL pass described in IMAGE-PLAN.md. One neutral dark-cinematic image
// per vertical that reads on BOTH themes, so a single asset covers dark + light
// (the card frame + tokens adapt around it). To add a final later: drop the
// webp in `public/verticals/<slug>.webp` and add ONE line to FINALS below —
// mirroring the static-import convention already used by Screenshot/ProductFrame
// (intrinsic dimensions ⇒ zero layout shift). A slug with NO entry falls back
// to the CSS gradient placeholder, so the component is always safe to ship.
import restaurants from '../../../public/verticals/restaurants.webp';
import retail from '../../../public/verticals/retail.webp';
import offices from '../../../public/verticals/offices.webp';
import schools from '../../../public/verticals/schools.webp';
import healthcare from '../../../public/verticals/healthcare.webp';
import hospitality from '../../../public/verticals/hospitality.webp';

/**
 * VerticalImage — the per-vertical scene shown in the home "Made for…" grid (and
 * reusable anywhere a 16:10 vertical thumbnail is wanted). It looks the slug up
 * in {@link FINALS}; a hit renders a lazy `next/image` (below the fold, so NOT
 * `priority`), a miss renders the original dashed CSS gradient placeholder so the
 * grid never breaks before finals exist.
 *
 * Honesty rule (IMAGE-PLAN §2): these are generic on-brand environment renders —
 * no fabricated customer logos or named brands — because Vewport is in beta.
 */
export type VerticalSlug =
  | 'restaurants'
  | 'retail'
  | 'offices'
  | 'schools'
  | 'healthcare'
  | 'hospitality';

/** Slugs index-aligned to the canonical `home.trust.categories` source order. */
export const VERTICAL_SLUGS: readonly VerticalSlug[] = [
  'restaurants',
  'retail',
  'offices',
  'schools',
  'healthcare',
  'hospitality',
];

const FINALS: Partial<Record<VerticalSlug, StaticImageData>> = {
  restaurants,
  retail,
  offices,
  schools,
  healthcare,
  hospitality,
};

interface VerticalImageProps {
  slug: VerticalSlug;
  /** Decorative alt text describing the scene (localizable from the caller). */
  alt: string;
  className?: string;
}

export function VerticalImage({ slug, alt, className }: VerticalImageProps): JSX.Element {
  const src = FINALS[slug];

  if (!src) {
    // Fallback — identical to the pre-imagery placeholder so layout is stable.
    return (
      <div
        className={cn(
          'flex aspect-[16/10] items-center justify-center overflow-hidden rounded-md border border-dashed border-line bg-gradient-to-br from-bg-subtle to-bg-inset',
          className,
        )}
      >
        <span className="text-xs font-medium uppercase tracking-wider text-ink-3">
          Image placeholder
        </span>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'relative aspect-[16/10] overflow-hidden rounded-md border border-line bg-bg-inset',
        className,
      )}
    >
      <Image
        src={src}
        alt={alt}
        loading="lazy"
        unoptimized
        sizes="(min-width: 1024px) 22rem, (min-width: 640px) 45vw, 90vw"
        className="h-full w-full object-cover"
      />
    </div>
  );
}
