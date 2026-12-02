import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { OrgRole } from '@vewport/shared-types';

/**
 * RTL coverage for the SAML dark-gate: the card is fully implemented but the
 * feature is not offered yet, so `SamlSettingsCard` must render NOTHING
 * unless `NEXT_PUBLIC_SAML_ENABLED=true` (`env.samlEnabled`).
 *
 * Covered behaviours:
 *   1. Flag absent/false (the default) → the card renders null: no
 *      `saml-settings-card` testid, no DOM at all.
 *   2. Flag true → the card mounts (the inner editor renders, starting in
 *      its loading state).
 */

// --- env: MUTABLE fixture so each test can flip the flag ------------------
// vi.hoisted: the vi.mock factory is hoisted above every import/const, so the
// fixture it closes over must be hoisted with it.
const mockEnv = vi.hoisted(() => ({
  samlEnabled: false,
  apiBaseUrl: 'http://localhost:4400/v1',
}));
vi.mock('@/lib/env', () => ({ env: mockEnv }));

// --- auth store: selector-based mock -------------------------------------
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

// --- saml-api: keep the fetch pending so the inner card stays in its
// loading state — visibility is what this suite asserts, not the editor.
const getSamlConnectionMock = vi.fn();
vi.mock('@/lib/saml-api', () => ({
  getSamlConnection: () => getSamlConnectionMock(),
  updateSamlConnection: vi.fn(),
  deleteSamlConnection: vi.fn(),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

// --- next-intl: identity catalog (visibility assertions only) -------------
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string): string =>
      `${ns}.${key}`,
  useLocale: (): string => 'en',
}));

// eslint-disable-next-line import/first
import { SamlSettingsCard } from '../SamlSettingsCard';

describe('SamlSettingsCard — NEXT_PUBLIC_SAML_ENABLED dark-gate', () => {
  beforeEach(() => {
    mockEnv.samlEnabled = false;
    getSamlConnectionMock.mockReset();
    // Never resolves: the enabled test only asserts the card MOUNTED.
    getSamlConnectionMock.mockReturnValue(new Promise(() => undefined));
  });

  afterEach(() => {
    cleanup();
  });

  it('renders NOTHING while the flag is off (the default)', () => {
    const { container, queryByTestId } = render(<SamlSettingsCard />);

    expect(queryByTestId('saml-settings-card')).toBeNull();
    expect(container.firstChild).toBeNull();
    // The dark card must not even fetch the connection.
    expect(getSamlConnectionMock).not.toHaveBeenCalled();
  });

  it('renders the card when the flag is on', async () => {
    mockEnv.samlEnabled = true;
    const { getByTestId } = render(<SamlSettingsCard />);

    await waitFor(() => {
      expect(getByTestId('saml-settings-card')).toBeTruthy();
    });
    expect(getSamlConnectionMock).toHaveBeenCalled();
  });
});
