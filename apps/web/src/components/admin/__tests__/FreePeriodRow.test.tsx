import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { FreePeriodRow, type FreePeriodRowProps } from '../FreePeriodRow';
import { notify } from '@/lib/notify';

const NOW = new Date('2026-07-04T12:00:00.000Z');

function makeOrg(
  partial: Partial<FreePeriodRowProps['org']> = {},
): FreePeriodRowProps['org'] {
  return {
    id: 'org-1',
    name: 'Acme Signage',
    plan: 'free',
    freeExpiresAt: '2026-08-01T00:00:00.000Z',
    freeExpiresAtSource: 'derived',
    ...partial,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('FreePeriodRow', () => {
  it('shows the resolved expiry with the derived-default hint', () => {
    const { getByTestId } = render(
      <FreePeriodRow org={makeOrg()} onSetFreePeriod={async () => undefined} />,
    );
    expect(getByTestId('admin-free-period-value').textContent).toContain('2026');
    expect(getByTestId('admin-free-period-derived')).toBeTruthy();
    // Future expiry — no expired badge, no clear button (nothing stored).
    expect(() => getByTestId('admin-free-period-expired')).toThrow();
    expect(() => getByTestId('admin-free-period-clear')).toThrow();
  });

  it('renders nothing for a paid plan (free period has no effect there)', () => {
    const { queryByTestId } = render(
      <FreePeriodRow
        org={makeOrg({ plan: 'professional', freeExpiresAt: null, freeExpiresAtSource: null })}
        onSetFreePeriod={async () => undefined}
      />,
    );
    expect(queryByTestId('admin-free-period-row')).toBeNull();
  });

  it('flags an expired free period and anchors "+1 month" on NOW', async () => {
    const onSet = vi.fn(async () => undefined);
    const { getByTestId } = render(
      <FreePeriodRow
        org={makeOrg({
          // Expired a month ago (stored support value).
          freeExpiresAt: '2026-06-04T00:00:00.000Z',
          freeExpiresAtSource: 'stored',
        })}
        onSetFreePeriod={onSet}
      />,
    );

    expect(getByTestId('admin-free-period-expired')).toBeTruthy();

    await act(async () => {
      fireEvent.click(getByTestId('admin-free-period-plus1'));
    });

    // Expired → base is NOW, not the stale expiry: 2026-07-04 + 1 month.
    expect(onSet).toHaveBeenCalledTimes(1);
    expect(onSet).toHaveBeenCalledWith('2026-08-04T12:00:00.000Z');
    expect(notify.success).toHaveBeenCalled();
  });

  it('anchors "+3 months" on the CURRENT expiry while still active', async () => {
    const onSet = vi.fn(async () => undefined);
    const { getByTestId } = render(
      <FreePeriodRow
        org={makeOrg({ freeExpiresAt: '2026-08-01T00:00:00.000Z' })}
        onSetFreePeriod={onSet}
      />,
    );

    await act(async () => {
      fireEvent.click(getByTestId('admin-free-period-plus3'));
    });

    // Active → base is the current expiry: 2026-08-01 + 3 months.
    expect(onSet).toHaveBeenCalledWith('2026-11-01T00:00:00.000Z');
  });

  it('applies an explicit date as midnight UTC and disables Set until picked', async () => {
    const onSet = vi.fn(async () => undefined);
    const { getByTestId } = render(
      <FreePeriodRow org={makeOrg()} onSetFreePeriod={onSet} />,
    );

    const setButton = getByTestId('admin-free-period-set') as HTMLButtonElement;
    expect(setButton.disabled).toBe(true);

    await act(async () => {
      fireEvent.change(getByTestId('admin-free-period-date'), {
        target: { value: '2026-12-24' },
      });
    });
    expect(setButton.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(setButton);
    });
    expect(onSet).toHaveBeenCalledWith('2026-12-24T00:00:00.000Z');
  });

  it('offers "Reset to default" only for a stored value and submits null', async () => {
    const onSet = vi.fn(async () => undefined);
    const { getByTestId } = render(
      <FreePeriodRow
        org={makeOrg({
          freeExpiresAt: '2026-09-01T00:00:00.000Z',
          freeExpiresAtSource: 'stored',
        })}
        onSetFreePeriod={onSet}
      />,
    );

    await act(async () => {
      fireEvent.click(getByTestId('admin-free-period-clear'));
    });
    expect(onSet).toHaveBeenCalledWith(null);
    expect(notify.success).toHaveBeenCalled();
  });

  it('toasts the error and keeps the row usable when the call fails', async () => {
    const onSet = vi.fn(async () => {
      throw new Error('boom');
    });
    const { getByTestId } = render(
      <FreePeriodRow org={makeOrg()} onSetFreePeriod={onSet} />,
    );

    await act(async () => {
      fireEvent.click(getByTestId('admin-free-period-plus1'));
    });

    expect(notify.error).toHaveBeenCalled();
    expect(notify.success).not.toHaveBeenCalled();
    expect(
      (getByTestId('admin-free-period-plus1') as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});
