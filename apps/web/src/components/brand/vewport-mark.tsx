import type { SVGProps } from 'react';

interface VewportMarkProps extends Omit<SVGProps<SVGSVGElement>, 'viewBox'> {
  /**
   * When provided, the mark is exposed to assistive tech with this label.
   * Omit for decorative use beside a visible "Vewport" wordmark — it then
   * renders `aria-hidden`.
   */
  title?: string;
}

/**
 * Vewport brand mark — "Aperture": a rounded brand-blue tile (the screen)
 * with a white V knockout (the viewport). Self-contained — it carries its
 * own fill, so callers only need to set a size via `className`
 * (e.g. `h-8 w-8`). Canonical source: design/brand/vewport-mark.svg.
 *
 * The gradient id is static; only one mark is rendered per page, so there
 * is no duplicate-id collision in practice (and identical gradients resolve
 * the same either way). This keeps the component usable from both server
 * and client components without a `useId` hook.
 */
export function VewportMark({ title, ...props }: VewportMarkProps): JSX.Element {
  return (
    <svg
      viewBox="0 0 48 48"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      {...props}
    >
      {title ? <title>{title}</title> : null}
      <defs>
        <linearGradient id="vw-mark-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3b74f5" />
          <stop offset="1" stopColor="#1c4bb4" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="12" fill="url(#vw-mark-grad)" />
      <path
        d="M14 17 24 33 34 17"
        fill="none"
        stroke="#ffffff"
        strokeWidth="6.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
