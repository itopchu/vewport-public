import Image from 'next/image';
import dashboardDark from '../../public/screenshots/dashboard-dark.webp';
import dashboardLight from '../../public/screenshots/dashboard-light.webp';

/**
 * Hero product shot — a browser-chrome frame around a REAL screenshot of
 * the Vewport dashboard (not a hand-faked mock). Two pre-optimized webp
 * captures ship in `public/screenshots/`; the matching one shows per theme.
 *
 * Theme swap is CSS-only and runs before paint: the root layout writes
 * `data-theme="light"` on <html> ahead of first paint, so the correct image
 * is visible immediately with no flash and no client JS. Both images are in
 * the DOM (the off-theme one is `display:none`), so a theme toggle is instant.
 *
 * This is the LCP element: `priority` on the dark image (the default theme),
 * explicit intrinsic dimensions from the static import (no layout shift).
 */
export function Screenshot({ url }: { url: string }): JSX.Element {
  return (
    <div className="relative mx-auto mt-12 max-w-5xl animate-fade-in-up sm:mt-16">
      {/* Glow pooled under the window — theme-aware via .product-glow. */}
      <div
        aria-hidden
        className="product-glow absolute -inset-x-8 -bottom-8 top-12 -z-10 rounded-[2rem] opacity-70 blur-2xl"
      />
      <div className="overflow-hidden rounded-xl border border-line-strong bg-bg-raised shadow-lg">
        {/* Browser chrome — the one part of the old mock worth keeping. */}
        <div className="flex items-center gap-2 border-b border-line bg-bg-inset px-4 py-2.5">
          <span className="flex gap-1.5" aria-hidden>
            <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
            <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
            <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
          </span>
          <span className="mx-auto inline-flex max-w-[18rem] items-center gap-1.5 truncate rounded-md border border-line bg-bg-base px-3 py-1 font-mono text-[0.6875rem] text-ink-3">
            {url}
          </span>
        </div>

        {/* The real product. Dark by default; light when the theme flips.
            The wrapper holds aspect ratio so there is zero layout shift
            before the webp decodes. */}
        <div className="relative aspect-[1600/1000] w-full bg-bg-base">
          <Image
            src={dashboardDark}
            alt="The Vewport dashboard — a sample workspace"
            priority
            unoptimized
            sizes="(min-width: 1024px) 64rem, 100vw"
            className="theme-dark-only h-full w-full object-cover object-top"
          />
          <Image
            src={dashboardLight}
            alt=""
            aria-hidden
            unoptimized
            sizes="(min-width: 1024px) 64rem, 100vw"
            className="theme-light-only absolute inset-0 h-full w-full object-cover object-top"
          />
        </div>
      </div>

      <p className="mt-4 text-center font-mono text-[0.6875rem] uppercase tracking-[0.14em] text-ink-3">
        The actual editor · paired in under a minute
      </p>
    </div>
  );
}
