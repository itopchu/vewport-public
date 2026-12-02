import * as React from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '../../../../messages/en.json';

vi.mock('@/lib/billing-api', () => ({
  startCustomCheckout: vi.fn(async () => ({
    id: 'cs_test_1',
    url: 'https://stripe.test/session/cs_test_1',
    priceId: 'price_custom',
  })),
}));

import { CustomBuilder } from '../custom-builder';
import * as billingApi from '@/lib/billing-api';

const checkoutMock = billingApi.startCustomCheckout as unknown as Mock;

function renderWithIntl(ui: React.ReactElement): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  checkoutMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('CustomBuilder (seats removed)', () => {
  it('renders ONLY the screens stepper — no seat stepper, no seat copy', () => {
    const { container, getByTestId, queryByTestId } = renderWithIntl(
      <CustomBuilder isCurrent={false} />,
    );

    // The one purchasable quantity.
    expect(getByTestId('custom-builder-screens')).toBeTruthy();

    // Seats are GONE from the product: no stepper, no summary cell.
    expect(queryByTestId('custom-builder-extra-seats')).toBeNull();
    expect(queryByTestId('custom-builder-seats')).toBeNull();

    // Pin the real EN catalog: nothing rendered mentions seats.
    expect(container.textContent ?? '').not.toMatch(/\bseats?\b/i);
  });

  it('prices screens only: 3 screens → €15 / mo and 15 GB storage', async () => {
    const { getByTestId } = renderWithIntl(<CustomBuilder isCurrent={false} />);

    const inc = getByTestId('custom-builder-screens-inc');
    // Two separate acts: the stepper reads its `value` prop, so each click
    // needs the re-render from the previous one to land first.
    await act(async () => {
      fireEvent.click(inc);
    });
    await act(async () => {
      fireEvent.click(inc);
    });

    expect(getByTestId('custom-builder-screens-display').textContent).toBe('3');
    expect(getByTestId('custom-builder-total').textContent).toContain('15');
    expect(getByTestId('custom-builder-storage').textContent).toContain('15 GB');
  });

  it('starts checkout with screens only — no extra-seats argument', async () => {
    const { getByTestId } = renderWithIntl(<CustomBuilder isCurrent={false} />);

    await act(async () => {
      fireEvent.click(getByTestId('custom-builder-screens-inc'));
    });
    await act(async () => {
      fireEvent.click(getByTestId('custom-builder-checkout'));
    });

    expect(checkoutMock).toHaveBeenCalledTimes(1);
    const args = checkoutMock.mock.calls[0] as unknown[];
    // (screens, successUrl, cancelUrl) — a 4-arg call would mean a seat
    // quantity crept back in.
    expect(args).toHaveLength(3);
    expect(args[0]).toBe(2);
    expect(String(args[1])).toContain('/billing?status=success');
    expect(String(args[2])).toContain('/billing?status=cancel');
  });
});
