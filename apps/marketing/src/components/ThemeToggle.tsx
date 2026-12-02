'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Moon, Sun } from 'lucide-react';
import { THEME_COOKIE_NAME } from '@/lib/theme';

type Theme = 'light' | 'dark';

/** localStorage key — kept distinct from the dashboard's so the two
 *  apps don't fight over one origin's storage if ever co-hosted. */
const STORAGE_KEY = 'vewport.marketing.theme';

/** ~1 year, matching the localStorage persistence in spirit. */
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/**
 * Header icon-button chrome. 44px square below `lg` — the same touch floor
 * `components/v3/button-variants.ts` bakes into every sized button — dropping
 * back to the compact 36px square from `lg` up, so pointer density is unchanged.
 * `shrink-0` keeps the header's flex row from squeezing it back under 44px.
 */
const ICON_BUTTON =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line bg-bg-elevated text-ink-2 transition-colors hover:border-line-strong hover:text-ink-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring max-lg:h-11 max-lg:w-11';

function applyTheme(theme: Theme): void {
  const el = document.documentElement;
  if (theme === 'light') {
    el.setAttribute('data-theme', 'light');
    el.style.colorScheme = 'light';
  } else {
    el.removeAttribute('data-theme');
    el.style.colorScheme = 'dark';
  }
}

/**
 * Light/dark theme switch for the marketing header.
 *
 * The pre-paint inline script in the root layout has already applied
 * the stored (or system-preferred) theme before this component
 * mounts — so there is no flash. This button only reads that initial
 * state, then flips + persists it on click.
 */
export function ThemeToggle({ label }: { label: string }): JSX.Element {
  const [theme, setTheme] = useState<Theme>('dark');
  const router = useRouter();

  // Sync initial state from the attribute the inline script set.
  useEffect(() => {
    setTheme(
      document.documentElement.getAttribute('data-theme') === 'light'
        ? 'light'
        : 'dark',
    );
  }, []);

  const toggle = (): void => {
    const next: Theme = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    applyTheme(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
      // Mirrors the choice into a cookie so Server Components (the hero
      // product art) can resolve the same theme during SSR on the next
      // render — see lib/theme.ts. Best-effort: a private-browsing session
      // that rejects the cookie still applies the theme for this tab via
      // the CSS class toggle above.
      document.cookie = `${THEME_COOKIE_NAME}=${next}; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
    } catch {
      /* private mode / storage disabled — theme still applies for the session */
    }
    // Re-runs Server Components for the current route so anything resolved
    // from THEME_COOKIE_NAME server-side (ProductFrame) picks up the new
    // theme without a full page reload.
    router.refresh();
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className={ICON_BUTTON}
    >
      {/* Both icons render; CSS shows the one for the *opposite* theme
          (the action the click performs). Avoids an SSR/CSR mismatch
          since the icon shown is driven by `theme` state post-mount. */}
      {theme === 'light' ? (
        <Moon className="h-4 w-4" />
      ) : (
        <Sun className="h-4 w-4" />
      )}
    </button>
  );
}
