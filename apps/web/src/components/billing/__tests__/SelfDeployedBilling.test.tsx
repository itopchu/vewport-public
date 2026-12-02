import * as React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import type { SoftwareRightsSnapshot } from '@vewport/shared-types';
import messages from '../../../../messages/en.json';

vi.mock('@/hooks/useBilling', () => ({
  useSoftwareHostingStatus: () => ({ data: undefined, isPending: false, isError: false, refetch: vi.fn() }),
}));

import { SelfDeployedBilling } from '../SelfDeployedBilling';

const active: SoftwareRightsSnapshot = { profile: 'self-deployed', status: 'active', coreVersion: '0.0.1', purchasedVersion: '0.0.1', commercialScreens: 'unlimited', operationalStorageMb: 100 };
function show(rights: SoftwareRightsSnapshot, refresh = vi.fn()) {
  return { refresh, ...render(<NextIntlClientProvider locale="en" messages={messages}><SelfDeployedBilling rights={rights} onRefresh={refresh} /></NextIntlClientProvider>) };
}
afterEach(cleanup);

describe('self-deployed billing presentation', () => {
  it('shows exact purchased version, unlimited screens and a finite operator budget without selling a monthly plan', () => {
    const view = show(active);
    expect(view.getByTestId('software-core-version').textContent).toBe('0.0.1');
    expect(view.getByTestId('software-purchased-version').textContent).toBe('0.0.1');
    expect(view.getByTestId('software-screen-entitlement').textContent).toBe('Unlimited screens');
    expect(view.getByTestId('software-storage-budget').textContent).toBe('100 MB');
    expect(view.queryByTestId('plan-cards')).toBeNull();
    expect(view.queryByTestId('current-plan')).toBeNull();
    expect(view.queryByTestId('manage-stripe-button')).toBeNull();
    expect(view.getByText('Manage stored files').getAttribute('href')).toBe('/media');
    expect(view.queryByTestId('software-hosting-metadata')).toBeNull();
  });

  it.each(['missing-proof', 'unverifiable-proof', 'version-mismatch', 'invalid-configuration'] as const)(
    'explains %s without claiming active screen or storage rights', status => {
      const view = show({ ...active, status, purchasedVersion: status === 'version-mismatch' ? '0.0.2' : null, commercialScreens: 'legacy', operationalStorageMb: null });
      expect(view.getByTestId('software-rights-guidance').textContent?.length).toBeGreaterThan(20);
      expect(view.getByTestId('software-screen-entitlement').textContent).toBe('Purchased rights are not active');
      expect(view.getByTestId('software-storage-budget').textContent).toBe('Purchased rights are not active');
      expect(view.queryByText('Unlimited screens')).toBeNull();
      expect(view.queryByTestId('plan-cards')).toBeNull();
      expect(view.container.textContent).not.toContain('INVALID_SIGNATURE');
    },
  );

  it('offers an explicit refresh without importing proof or starting checkout', () => {
    const view = show(active); fireEvent.click(view.getByTestId('software-rights-refresh'));
    expect(view.refresh).toHaveBeenCalledOnce();
    expect(view.container.querySelector('input')).toBeNull();
    expect(view.container.querySelector('a[href*="checkout"]')).toBeNull();
  });
});
