'use client';

import { useEffect } from 'react';
import { useUIStore } from '@/stores/uiStore';

/**
 * Applies the persisted color theme to <html>. Dark is the default
 * (matches SSR markup + the :root tokens); light flips the
 * `data-theme="light"` attribute the token system overrides on, drops
 * the Tailwind `dark` class, and updates color-scheme. The pre-paint
 * inline script in the root layout handles the first frame so there is
 * no flash; this keeps it in sync on subsequent store changes.
 */
export function ThemeSync(): null {
  const theme = useUIStore((s) => s.theme);

  useEffect(() => {
    const el = document.documentElement;
    if (theme === 'light') {
      el.setAttribute('data-theme', 'light');
      el.classList.remove('dark');
      el.style.colorScheme = 'light';
    } else {
      el.removeAttribute('data-theme');
      el.classList.add('dark');
      el.style.colorScheme = 'dark';
    }
  }, [theme]);

  return null;
}
