/**
 * Marketing theme resolution shared between the client toggle
 * (`components/ThemeToggle.tsx`) and any Server Component that needs to
 * render theme-specific markup without shipping both variants to the
 * browser (see `components/v3/ProductFrame.tsx`).
 *
 * The pre-paint bootstrap script in `app/layout.tsx` is the source of
 * truth for what paints first — it reads `localStorage` (client-only)
 * and defaults to LIGHT unless the stored value is exactly 'dark'.
 * `THEME_COOKIE_NAME` mirrors that same decision into a cookie so a
 * Server Component can resolve the identical theme during SSR, with no
 * flash and no double image fetch. The cookie is best-effort: private
 * browsing or a disabled-cookies session simply falls back to the same
 * default the bootstrap script uses.
 */
export const THEME_COOKIE_NAME = 'vewport.marketing.theme';

export type MarketingTheme = 'light' | 'dark';

/**
 * Resolve a theme from a raw cookie value, matching the bootstrap
 * script's `if (t !== 'dark') light` rule exactly — anything other than
 * the literal string 'dark' resolves to light.
 */
export function resolveTheme(cookieValue: string | undefined): MarketingTheme {
  return cookieValue === 'dark' ? 'dark' : 'light';
}
