'use client';

import { useMemo } from 'react';
import { useLocale } from 'next-intl';

export interface DateFormatters {
  /** Locale-aware medium date, e.g. "2 jun 2026" (nl) / "Jun 2, 2026" (en). */
  formatDate: (value: Date | string | number) => string;
  /** Locale-aware medium date + short time. */
  formatDateTime: (value: Date | string | number) => string;
}

/**
 * Locale-aware date/time formatting bound to the active next-intl locale.
 *
 * Use this instead of bare `Date#toLocaleDateString()` / `toLocaleString()`,
 * which ignore the app locale and fall back to the JS runtime default —
 * often US `M/D/Y`. Routing every display date through the active locale
 * means a Dutch operator sees `2 jun 2026`, a German one `02.06.2026`, etc.
 * Formatters are memoized per locale.
 */
export function useDateFormatter(): DateFormatters {
  const locale = useLocale();
  return useMemo<DateFormatters>(() => {
    const dateFmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
    const dateTimeFmt = new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    const toDate = (value: Date | string | number): Date =>
      value instanceof Date ? value : new Date(value);
    return {
      formatDate: (value) => dateFmt.format(toDate(value)),
      formatDateTime: (value) => dateTimeFmt.format(toDate(value)),
    };
  }, [locale]);
}
