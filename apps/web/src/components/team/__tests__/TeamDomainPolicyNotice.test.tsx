import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '../../../../messages/en.json';

/**
 * RTL coverage for the /team page's domain-policy awareness strip (ADR 176):
 *
 *   1. Policy not armed (no VERIFIED domain) → the inline "verify a domain"
 *      explainer renders, with a deep-link to Settings → Security. Member
 *      management is NOT hard-disabled — the strip is purely advisory.
 *   2. Armed + a mode set → the compact active-policy status line.
 *   3. Armed + mode off → nothing (no noise when unused).
 *   4. Non-manager → nothing, and no fetch at all.
 */

// next/link → plain anchor for jsdom.
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }): JSX.Element => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: { activeOrgId: string | null }) => T): T =>
    selector({ activeOrgId: 'org-1' }),
}));

const getPolicyMock = vi.fn();
vi.mock('@/lib/organization-access-api', () => ({
  getOrganizationAccessPolicy: (): unknown => getPolicyMock(),
}));

// eslint-disable-next-line import/first
import { TeamDomainPolicyNotice } from '../TeamDomainPolicyNotice';

function policy(
  mode: 'off' | 'allowlist' | 'blocklist',
  armed: boolean,
): Record<string, unknown> {
  return { mode, armed, rules: [] };
}

function renderNotice(canManage = true): ReturnType<typeof render> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TeamDomainPolicyNotice canManage={canManage} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getPolicyMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('TeamDomainPolicyNotice (ADR 176)', () => {
  it('shows the verify-domain explainer with a Security-settings deep-link when the policy is not armed', async () => {
    getPolicyMock.mockResolvedValue(policy('off', false));

    const { getByTestId } = renderNotice();

    await waitFor(() => {
      expect(getByTestId('team-domain-policy-notice')).toBeTruthy();
    });
    const link = getByTestId('team-domain-policy-verify-link') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/settings/security');
    // Real EN copy, not a key echo.
    expect(getByTestId('team-domain-policy-notice').textContent).toContain(
      'Verify a domain in Security settings',
    );
  });

  it('surfaces the active policy state once armed with a mode set', async () => {
    getPolicyMock.mockResolvedValue(policy('allowlist', true));

    const { getByTestId, queryByTestId } = renderNotice();

    await waitFor(() => {
      expect(getByTestId('team-domain-policy-active')).toBeTruthy();
    });
    expect(getByTestId('team-domain-policy-active').textContent).toContain('allowlist');
    expect(queryByTestId('team-domain-policy-notice')).toBeNull();
  });

  it('renders nothing when armed but the mode is off', async () => {
    getPolicyMock.mockResolvedValue(policy('off', true));

    const { container, queryByTestId } = renderNotice();

    // The query resolves; the component must still render nothing.
    await waitFor(() => {
      expect(getPolicyMock).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(container.firstChild).toBeNull();
    });
    expect(queryByTestId('team-domain-policy-notice')).toBeNull();
    expect(queryByTestId('team-domain-policy-active')).toBeNull();
  });

  it('renders nothing and fetches nothing for non-managers', () => {
    const { container } = renderNotice(false);

    expect(container.firstChild).toBeNull();
    expect(getPolicyMock).not.toHaveBeenCalled();
  });
});
