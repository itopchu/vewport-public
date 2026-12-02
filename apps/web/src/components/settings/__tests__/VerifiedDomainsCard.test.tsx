import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { OrgRole } from '@vewport/shared-types';
import enMessages from '../../../../messages/en.json';

/**
 * RTL coverage for the domain ACCESS POLICY section of VerifiedDomainsCard
 * (ADR 176):
 *
 *   1. The mode selector renders all three modes (off / allowlist /
 *      blocklist) with the persisted mode checked.
 *   2. When the mode is set (!= off) but the policy is NOT ARMED (the org
 *      has zero verified domains — `armed:false` from the API), the loud
 *      "verify a domain first" inert hint renders — the owner must never
 *      believe an unarmed policy is protecting the org.
 *   3. Armed policy → no inert hint, rules editor present.
 *   4. Off mode → no inert hint and no rules editor.
 *
 * Pins the real EN catalog via NextIntlClientProvider so the assertions
 * cover actual copy, not key echoes.
 */

// --- auth store: selector-based mock (OWNER of org-1) ---------------------
interface MockAuthOrg {
  id: string;
  role: OrgRole;
}
interface MockAuthState {
  activeOrgId: string | null;
  organizations: MockAuthOrg[];
}
const mockAuthState: MockAuthState = {
  activeOrgId: 'org-1',
  organizations: [{ id: 'org-1', role: OrgRole.OWNER }],
};
vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: MockAuthState) => T): T => selector(mockAuthState),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

// --- data fetchers: stubbed; fixtures mutable per test --------------------
const listDomainsMock = vi.fn();
vi.mock('@/lib/organization-domains-api', () => ({
  listOrganizationDomains: (): unknown => listDomainsMock(),
  addOrganizationDomain: vi.fn(),
  verifyOrganizationDomain: vi.fn(),
  deleteOrganizationDomain: vi.fn(),
}));

const getPolicyMock = vi.fn();
vi.mock('@/lib/organization-access-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/organization-access-api')>();
  return {
    ...actual,
    getOrganizationAccessPolicy: (): unknown => getPolicyMock(),
    updateDomainAccessMode: vi.fn(),
    addOrganizationAccessRule: vi.fn(),
    deleteOrganizationAccessRule: vi.fn(),
  };
});

// eslint-disable-next-line import/first
import { VerifiedDomainsCard } from '../VerifiedDomainsCard';

interface DomainFixture {
  id: string;
  domain: string;
  verified: boolean;
  verifiedAt: string | null;
  verificationHost: string;
  verificationToken: string;
  createdAt: string;
}

function domainFixture(overrides: Partial<DomainFixture> = {}): DomainFixture {
  return {
    id: 'dom-1',
    domain: 'acme.com',
    verified: false,
    verifiedAt: null,
    verificationHost: '_vewport-verification.acme.com',
    verificationToken: 'vewport-verification=tok',
    createdAt: '2026-07-20T00:00:00.000Z',
    ...overrides,
  };
}

function policyFixture(
  mode: 'off' | 'allowlist' | 'blocklist',
  armed: boolean,
): Record<string, unknown> {
  return { mode, armed, rules: [] };
}

function renderCard(): ReturnType<typeof render> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <VerifiedDomainsCard />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  listDomainsMock.mockReset();
  getPolicyMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('VerifiedDomainsCard — access policy (ADR 176)', () => {
  it('renders the three-mode selector with the persisted mode checked', async () => {
    listDomainsMock.mockResolvedValue([
      domainFixture({ verified: true, verifiedAt: '2026-07-21T00:00:00.000Z' }),
    ]);
    getPolicyMock.mockResolvedValue(policyFixture('allowlist', true));

    const { getByTestId } = renderCard();

    // The section testid mounts in its loading state first — wait for the
    // radios themselves (they render only once the policy query resolves).
    await waitFor(() => {
      expect(getByTestId('domain-access-mode-off')).toBeTruthy();
    });
    const off = getByTestId('domain-access-mode-off') as HTMLInputElement;
    const allow = getByTestId('domain-access-mode-allowlist') as HTMLInputElement;
    const block = getByTestId('domain-access-mode-blocklist') as HTMLInputElement;
    expect(off.checked).toBe(false);
    expect(allow.checked).toBe(true);
    expect(block.checked).toBe(false);
  });

  it('shows the inert "verify a domain first" hint when armed=false with a mode set', async () => {
    // One claimed-but-UNVERIFIED domain: the server reports armed:false.
    listDomainsMock.mockResolvedValue([domainFixture({ verified: false })]);
    getPolicyMock.mockResolvedValue(policyFixture('allowlist', false));

    const { getByTestId } = renderCard();

    await waitFor(() => {
      expect(getByTestId('domain-policy-inert-hint')).toBeTruthy();
    });
    // Real EN copy, not a key echo.
    expect(getByTestId('domain-policy-inert-hint').textContent).toContain(
      'this workspace has no verified domain',
    );
  });

  it('hides the inert hint once the policy is armed (a domain is verified)', async () => {
    listDomainsMock.mockResolvedValue([
      domainFixture({ verified: true, verifiedAt: '2026-07-21T00:00:00.000Z' }),
    ]);
    getPolicyMock.mockResolvedValue(policyFixture('allowlist', true));

    const { getByTestId, queryByTestId } = renderCard();

    await waitFor(() => {
      expect(getByTestId('domain-policy-rule-input')).toBeTruthy();
    });
    expect(queryByTestId('domain-policy-inert-hint')).toBeNull();
  });

  it('renders no inert hint and no rules editor while the mode is off', async () => {
    listDomainsMock.mockResolvedValue([domainFixture({ verified: false })]);
    getPolicyMock.mockResolvedValue(policyFixture('off', false));

    const { getByTestId, queryByTestId } = renderCard();

    await waitFor(() => {
      expect((getByTestId('domain-access-mode-off') as HTMLInputElement).checked).toBe(true);
    });
    expect(queryByTestId('domain-policy-inert-hint')).toBeNull();
    expect(queryByTestId('domain-policy-rule-input')).toBeNull();
  });
});
