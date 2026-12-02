import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

/**
 * RTL coverage for the shared `QueryError` surface (Phase 4, ADR 191).
 * Guards the two behaviors the exit criterion depends on: a friendly
 * message renders (never a raw exception string as the primary text),
 * and the retry affordance actually fires the caller's handler.
 */

const CATALOG: Record<string, string> = {
  'common.retry': 'Retry',
};

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string): string =>
      CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`,
}));

import { QueryError } from '../query-error';

afterEach(() => {
  cleanup();
});

describe('QueryError', () => {
  it('renders the friendly message and a Retry button', () => {
    render(<QueryError message="Couldn't load screens." onRetry={() => {}} />);
    expect(screen.getByText("Couldn't load screens.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('fires onRetry when the retry button is clicked', () => {
    const onRetry = vi.fn();
    render(<QueryError message="Failed." onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('never renders the raw error as the primary message', () => {
    render(
      <QueryError
        testId="qe"
        onRetry={() => {}}
        error={new Error('ECONNRESET: socket hang up')}
      />,
    );
    // The friendly default is the primary text...
    const primary = screen.getByTestId('qe-message');
    expect(primary.textContent).toBe("Couldn't load this. Please try again.");
    // ...and the raw detail, when shown, is a distinct secondary line.
    const detail = screen.getByTestId('qe-detail');
    expect(detail.textContent).toBe('ECONNRESET: socket hang up');
    expect(primary).not.toBe(detail);
  });
});
