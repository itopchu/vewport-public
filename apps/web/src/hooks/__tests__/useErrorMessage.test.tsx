import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '../../../messages/en.json';
import { useErrorMessage } from '../useErrorMessage';

afterEach(() => {
  cleanup();
});

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {children}
    </NextIntlClientProvider>
  );
}

describe('useErrorMessage', () => {
  /**
   * The load-bearing property. ~11 useEffect/useCallback dependency arrays
   * across the dashboard list this function; if its identity changed per
   * render, including it would re-fire those effects every render, and
   * omitting it (what every call site used to do) froze the captured locale
   * at first render. Both failure modes are silent, so pin the invariant.
   */
  it('returns a referentially stable function across re-renders', () => {
    const { result, rerender } = renderHook(() => useErrorMessage(), {
      wrapper,
    });

    const first = result.current;
    rerender();
    rerender();

    expect(result.current).toBe(first);
  });

  it('translates the fallback for a non-Error, non-string value', () => {
    const { result } = renderHook(() => useErrorMessage(), { wrapper });

    expect(result.current({ nope: true })).toBe(
      enMessages.common.unexpectedError,
    );
  });

  it('passes Error and string values through untouched', () => {
    const { result } = renderHook(() => useErrorMessage(), { wrapper });

    expect(result.current(new Error('Screen is already paired'))).toBe(
      'Screen is already paired',
    );
    expect(result.current('raw string reason')).toBe('raw string reason');
  });
});
