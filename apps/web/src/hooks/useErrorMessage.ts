'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { formatErrorMessage } from '@/lib/utils';

/**
 * i18n-safe wrapper around `formatErrorMessage` (Phase 4, ADR 191).
 *
 * `formatErrorMessage` is the raw extractor (`Error.message` / string /
 * a hardcoded English fallback) and stays that way — many call sites only
 * ever see an `Error` or `ApiError` instance, so the fallback never
 * surfaces there. But at the ~100+ call sites that DO render the result
 * straight into a toast/dialog/inline alert, the hardcoded
 * `'An unexpected error occurred.'` fallback bypassed the message catalog
 * entirely. This hook swaps that fallback for the translated
 * `common.unexpectedError` key, while leaving the `Error`/string branches
 * untouched (a thrown `Error.message` or `ApiError.message` is already
 * either a specific, actionable string or something the caller has its own
 * pattern-matched friendly copy for — see `PairingScanner.submitCode` for
 * the fuller pattern-match-then-fall-back approach).
 *
 * Usage: `const errorMessage = useErrorMessage(); … catch (e) {
 * notify.error(errorMessage(e)); }` in place of `formatErrorMessage(e)`
 * at any user-facing call site.
 */
/**
 * The returned function is referentially STABLE across renders (memoized on
 * `t`, which next-intl keeps stable per namespace+locale). That matters: this
 * hook feeds ~11 `useEffect`/`useCallback` dependency arrays, and an identity
 * that changed every render would either re-fire those effects on every
 * render or — the option every call site actually took — get omitted from the
 * array, which silently froze the captured translation at whatever the locale
 * was on first render. Keep the `useCallback`.
 */
export function useErrorMessage(): (error: unknown) => string {
  const t = useTranslations('common');

  return useCallback(
    function getErrorMessage(error: unknown): string {
      return formatErrorMessage(error, t('unexpectedError'));
    },
    [t],
  );
}
