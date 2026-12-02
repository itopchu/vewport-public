import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { Trash2, Upload } from 'lucide-react';

/**
 * RTL coverage for the shared `BulkActionBar`, focused on the D1 fix:
 * the destructive branch used dead `status-danger` classes (never defined
 * in tailwind.config.ts, so they compiled to NOTHING and the delete
 * button rendered as plain text). It must now carry the semantic
 * `--tone-error-*` token pair — asserted here so the bug can't silently
 * regress if someone "cleans up" the arbitrary-value classes.
 */

const CATALOG: Record<string, string> = {
  'bulk.clearSelection': 'Clear selection',
  'bulk.coverageExact': '{selected} of {total} matching selected',
  'bulk.coverageApproximate': '{selected} selected, more match',
  'common.selectedCount': '{count} selected',
};

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const raw = CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
      if (!vars) return raw;
      return raw.replace(/\{(\w+)\}/g, (_m, name: string) =>
        vars[name] !== undefined ? String(vars[name]) : '',
      );
    },
}));

import { BulkActionBar, type BulkBarAction } from '../BulkActionBar';

function actions(overrides?: {
  onDelete?: () => void;
  onPublish?: () => void;
}): BulkBarAction[] {
  return [
    {
      id: 'publish',
      label: 'Publish',
      icon: Upload,
      onSelect: overrides?.onPublish ?? vi.fn(),
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: Trash2,
      destructive: true,
      onSelect: overrides?.onDelete ?? vi.fn(),
    },
  ];
}

describe('BulkActionBar', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders nothing when the selection count is zero', () => {
    const { queryByTestId } = render(
      <BulkActionBar count={0} actions={actions()} onClear={vi.fn()} />,
    );
    expect(queryByTestId('bulk-action-bar')).toBeNull();
  });

  it('styles the destructive action with the tone-error token pair (not dead status-danger classes)', () => {
    const { getByTestId } = render(
      <BulkActionBar count={2} actions={actions()} onClear={vi.fn()} />,
    );

    const del = getByTestId('bulk-action-bar-action-delete');
    // The semantic pair — bg + fg — must both be present so the button
    // reads as red in BOTH themes.
    expect(del.className).toContain('var(--tone-error-bg)');
    expect(del.className).toContain('var(--tone-error-fg)');
    // The old classes compiled to zero CSS (tailwind defines
    // status.{success,warning,error,info}, never `danger`).
    expect(del.className).not.toContain('status-danger');

    // Non-destructive actions keep the neutral surface pair.
    const publish = getByTestId('bulk-action-bar-action-publish');
    expect(publish.className).toContain('bg-bg-tertiary');
    expect(publish.className).not.toContain('tone-error');
  });

  it('invokes the action and the clear control', () => {
    const onDelete = vi.fn();
    const onClear = vi.fn();
    const { getByTestId } = render(
      <BulkActionBar
        count={3}
        actions={actions({ onDelete })}
        onClear={onClear}
      />,
    );

    expect(getByTestId('bulk-action-bar-count').textContent).toBe(
      '3 selected',
    );
    fireEvent.click(getByTestId('bulk-action-bar-action-delete'));
    expect(onDelete).toHaveBeenCalledTimes(1);
    fireEvent.click(getByTestId('bulk-action-bar-clear'));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('omits the coverage hint when none is passed', () => {
    const { queryByTestId } = render(
      <BulkActionBar count={2} actions={actions()} onClear={vi.fn()} />,
    );
    expect(queryByTestId('bulk-action-bar-coverage-hint')).toBeNull();
  });

  it('renders an exact coverage hint (Phase 5, ADR 192 — select-all-matching honesty)', () => {
    const { getByTestId } = render(
      <BulkActionBar
        count={50}
        actions={actions()}
        onClear={vi.fn()}
        coverageHint={{ kind: 'exact', selected: 50, total: 900 }}
      />,
    );
    expect(getByTestId('bulk-action-bar-coverage-hint').textContent).toBe(
      '50 of 900 matching selected',
    );
  });

  it('renders an approximate coverage hint when no server total is known', () => {
    const { getByTestId } = render(
      <BulkActionBar
        count={24}
        actions={actions()}
        onClear={vi.fn()}
        coverageHint={{ kind: 'approximate', selected: 24 }}
      />,
    );
    expect(getByTestId('bulk-action-bar-coverage-hint').textContent).toBe(
      '24 selected, more match',
    );
  });

  it('disables every control while busy', () => {
    const { getByTestId } = render(
      <BulkActionBar count={1} actions={actions()} onClear={vi.fn()} busy />,
    );
    expect(
      (getByTestId('bulk-action-bar-action-delete') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (getByTestId('bulk-action-bar-clear') as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
