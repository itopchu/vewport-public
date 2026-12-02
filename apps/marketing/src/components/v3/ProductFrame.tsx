import Image from 'next/image';
import { cookies } from 'next/headers';
import dashboardDark from '../../../public/screenshots/dashboard-dark.webp';
import dashboardLight from '../../../public/screenshots/dashboard-light.webp';
import { cn } from '@/lib/utils';
import { THEME_COOKIE_NAME, resolveTheme } from '@/lib/theme';
import { WindowChrome } from '@/components/v3/WindowChrome';

/**
 * The hero product object — the real dashboard webp inside a gradient-hairline
 * frame with a mono chrome caption and a pooled product glow. This is the ONE
 * focal artifact: the gradient border + glow are spent here, not on every card.
 *
 * Dual-theme used to be CSS-only (the off-theme `<Image priority>` hidden via
 * `display:none`), but Chromium still eagerly fetches a `display:none` image —
 * it can't be lazily deferred because it never gets a layout box to test for
 * viewport intersection, so the hero was downloading BOTH theme screenshots on
 * every load. Fixed by resolving the theme server-side from `THEME_COOKIE_NAME`
 * (mirrors the pre-paint bootstrap script's own default) and rendering exactly
 * one `<Image priority>` — the true LCP element, no wasted fetch. `ThemeToggle`
 * mirrors its choice into the same cookie and calls `router.refresh()` so this
 * Server Component re-resolves on demand; that's the only time the OTHER
 * theme's image is fetched, not on every page view.
 *
 * Exported as a type-asserted wrapper, not the raw async function: current
 * `@types/react` still rejects an async component used as a nested JSX tag
 * (TS2786) even though Next's RSC renderer awaits it correctly at runtime —
 * a known gap, not a real bug. Only the declared TYPE changes here; the
 * implementation below is unchanged.
 */
export interface ProductFrameProps {
  caption?: string;
  className?: string;
}

async function ProductFrameImpl({
  caption = 'app.vewport.com / dashboard',
  className,
}: ProductFrameProps): Promise<JSX.Element> {
  const cookieStore = await cookies();
  const theme = resolveTheme(cookieStore.get(THEME_COOKIE_NAME)?.value);
  const dashboard = theme === 'dark' ? dashboardDark : dashboardLight;
  const alt =
    theme === 'dark'
      ? 'The Vewport dashboard — a sample workspace'
      : 'The Vewport dashboard — a sample workspace, light theme';

  return (
    <div className={cn('relative animate-fade-in-up', className)}>
      <div
        aria-hidden
        className="product-glow absolute -inset-x-6 -bottom-8 top-8 -z-10 rounded-[2rem] opacity-70 blur-2xl"
      />
      <div className="border-grad overflow-hidden rounded-lg bg-bg-inset shadow-lg">
        <WindowChrome dots="md" className="bg-bg-inset">
          <span className="t-label mx-auto inline-flex max-w-[20rem] items-center truncate rounded-sm border border-line bg-bg-base px-3 py-1 text-ink-3">
            {caption}
          </span>
        </WindowChrome>
        <div className="relative aspect-[1600/1000] w-full bg-bg-base">
          <Image
            src={dashboard}
            alt={alt}
            priority
            sizes="(min-width: 1024px) 40rem, 100vw"
            className="h-full w-full object-cover object-top"
          />
        </div>
      </div>
    </div>
  );
}

export const ProductFrame = ProductFrameImpl as unknown as (
  props: ProductFrameProps,
) => JSX.Element;
