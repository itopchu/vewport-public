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
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { OrgRole } from '@vewport/shared-types';

/**
 * RTL coverage for the workspace-default "Pairing security" settings card
 * (web half).
 *
 * Mirrors the harness in `TourSettingsCard.test.tsx` / `PairingAccessCard`:
 * every dep the card touches is `vi.mock`ed before the component import, then
 * the card is rendered against a mutable auth-store fixture.
 *
 * Covered behaviours:
 *   1. The former "restrict pairing to owners" toggle (P2.3) is GONE. In its
 *      place sits the ADR 175 workspace-default PAIRING LOCK (locks pairing
 *      for everyone by default; screens override via their own tri-state
 *      lock, see `ScreenPairingSecurityCard`).
 *   2. OWNER flipping the lock PATCHes `{ disableSelfServicePairing }` and
 *      primes the shared policy cache.
 *   3. Non-owner sees the "owner only" badge AND every control disabled.
 *   4. The disconnect-PIN status badge reflects `disconnectPinRequired`.
 *   5. OWNER can SET a disconnect PIN (PATCH `{ disconnectPin: "1234" }`).
 *   6. OWNER can CLEAR a disconnect PIN (PATCH `{ disconnectPin: null }`).
 */

// --- auth store: selector-based mock with a mutable fixture --------------
interface MockAuthOrg {
  id: string;
  role: OrgRole;
}
interface MockAuthState {
  activeOrgId: string | null;
  organizations: MockAuthOrg[];
  user: { systemRole: string } | null;
}
const mockAuthState: MockAuthState = {
  activeOrgId: 'org-1',
  organizations: [{ id: 'org-1', role: OrgRole.OWNER }],
  user: { systemRole: 'user' },
};
vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: MockAuthState) => T): T => selector(mockAuthState),
}));

// --- organizations-api: get + update spies ------------------------------
const getCurrentOrganizationMock = vi.fn();
const updateOrganizationMock = vi.fn();
vi.mock('@/lib/organizations-api', () => ({
  getCurrentOrganization: () => getCurrentOrganizationMock(),
  updateOrganization: (payload: unknown) => updateOrganizationMock(payload),
}));

// --- shared pairing-policy cache primer ---------------------------------
const primePairingFlagMock = vi.fn();
vi.mock('@/hooks/usePairingPolicy', () => ({
  primePairingFlag: (orgId: string, value: boolean) =>
    primePairingFlagMock(orgId, value),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

// --- next-intl: tiny catalog --------------------------------------------
const CATALOG: Record<string, string> = {
  'screens.pairing.orgSettings.title': 'Pairing security',
  'screens.pairing.orgSettings.description':
    'Workspace-wide defaults for device pairing.',
  'screens.pairing.orgSettings.ownerOnlyBadge': 'Owner only',
  'screens.pairing.orgSettings.loading': 'Loading pairing settings…',
  'screens.pairing.orgSettings.loadError': 'Could not load: {message}',
  // workspace-default pairing lock (ADR 175)
  'screens.pairing.orgSettings.lock.label': 'Lock pairing (workspace default)',
  'screens.pairing.orgSettings.lock.hint':
    'When on, nobody — owners included — can pair in this workspace.',
  'screens.pairing.orgSettings.lock.toast.on':
    'Pairing is now locked workspace-wide by default.',
  'screens.pairing.orgSettings.lock.toast.off':
    'Pairing is allowed again across the workspace.',
  'screens.pairing.orgSettings.lock.toast.updateFailed':
    'Could not update the pairing lock: {message}',
  // disconnect-PIN (P2.4)
  'screens.pairing.orgSettings.pin.label': 'Disconnect PIN',
  'screens.pairing.orgSettings.pin.hint': 'Require a PIN before disconnecting.',
  'screens.pairing.orgSettings.pin.statusSet': 'PIN set',
  'screens.pairing.orgSettings.pin.storedNote':
    "The PIN is stored hashed — we can't show it again.",
  'screens.pairing.orgSettings.pin.actions.set': 'Set PIN',
  'screens.pairing.orgSettings.pin.actions.change': 'Change PIN',
  'screens.pairing.orgSettings.pin.actions.clear': 'Remove PIN',
  'screens.pairing.orgSettings.pin.actions.clearing': 'Removing…',
  'screens.pairing.orgSettings.pin.actions.save': 'Save PIN',
  'screens.pairing.orgSettings.pin.actions.saving': 'Saving…',
  'screens.pairing.orgSettings.pin.actions.cancel': 'Cancel',
  'screens.pairing.orgSettings.pin.field.newLabel': 'New PIN',
  'screens.pairing.orgSettings.pin.field.confirmLabel': 'Confirm PIN',
  'screens.pairing.orgSettings.pin.field.placeholder': '4–8 digits',
  'screens.pairing.orgSettings.pin.errors.invalid': 'Enter 4 to 8 digits.',
  'screens.pairing.orgSettings.pin.errors.mismatch': "PINs don't match.",
  'screens.pairing.orgSettings.pin.clearConfirm.title': 'Remove the disconnect PIN?',
  'screens.pairing.orgSettings.pin.clearConfirm.body': 'Anyone can disconnect.',
  'screens.pairing.orgSettings.pin.clearConfirm.confirm': 'Remove PIN',
  'screens.pairing.orgSettings.pin.toast.set': 'Disconnect PIN saved.',
  'screens.pairing.orgSettings.pin.toast.cleared': 'Disconnect PIN removed.',
  'screens.pairing.orgSettings.pin.toast.updateFailed': 'Could not update PIN: {message}',
  // common (used by the shared confirm dialog)
  'common.confirm': 'Confirm',
  'common.cancel': 'Cancel',
};
vi.mock('next-intl', () => {
  // Memoized PER NAMESPACE, because that is what the real `useTranslations`
  // does. Returning a fresh arrow on every call made `t` a new identity each
  // render, so any correctly-memoized consumer keyed on `t` (e.g.
  // `useErrorMessage`) churned forever and an effect listing it as a
  // dependency re-ran without end — the card never left its loading state.
  const perNamespace = new Map<
    string,
    (key: string, vars?: Record<string, string | number>) => string
  >();
  return {
    useTranslations: (ns: string) => {
      const cached = perNamespace.get(ns);
      if (cached) return cached;
      const t = (
        key: string,
        vars?: Record<string, string | number>,
      ): string => {
        const template = CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
        if (!vars) return template;
        return template.replace(/\{(\w+)\}/g, (_, k: string) =>
          vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
        );
      };
      perNamespace.set(ns, t);
      return t;
    },
    useLocale: (): string => 'en',
  };
});

// eslint-disable-next-line import/first
import { PairingSettingsCard } from '../PairingSettingsCard';
// eslint-disable-next-line import/first
import { notify } from '@/lib/notify';

const toastSuccessMock = notify.success as unknown as Mock;
const toastErrorMock = notify.error as unknown as Mock;

function setOwner(): void {
  mockAuthState.organizations = [{ id: 'org-1', role: OrgRole.OWNER }];
  mockAuthState.user = { systemRole: 'user' };
}
function setNonOwner(): void {
  mockAuthState.organizations = [{ id: 'org-1', role: OrgRole.ADMIN }];
  mockAuthState.user = { systemRole: 'user' };
}

describe('PairingSettingsCard', () => {
  beforeEach(() => {
    mockAuthState.activeOrgId = 'org-1';
    setOwner();
    getCurrentOrganizationMock.mockReset();
    updateOrganizationMock.mockReset();
    primePairingFlagMock.mockReset();
    toastSuccessMock.mockClear();
    toastErrorMock.mockClear();
    getCurrentOrganizationMock.mockResolvedValue({
      disableSelfServicePairing: false,
      disconnectPinRequired: false,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('replaced the "restrict pairing to owners" toggle with the workspace-default lock', async () => {
    const { getByTestId, queryByTestId, queryByText } = render(<PairingSettingsCard />);

    await waitFor(() => {
      expect(getByTestId('pairing-lock-default-switch')).toBeTruthy();
    });
    // The old P2.3 restrict toggle is gone for good — ADR 175 removed the
    // owner carve-out; restriction is now the lock default + per-screen
    // override (ScreenPairingSecurityCard).
    expect(queryByTestId('pairing-restrict-switch')).toBeNull();
    expect(queryByText('Restrict pairing to owners')).toBeNull();
    // OWNER: lock enabled + OFF, PIN controls enabled, no owner-only badge.
    const sw = getByTestId('pairing-lock-default-switch') as HTMLButtonElement;
    expect(sw.disabled).toBe(false);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect((getByTestId('disconnect-pin-edit') as HTMLButtonElement).disabled).toBe(false);
    expect(queryByText('Owner only')).toBeNull();
  });

  it('OWNER flipping the lock PATCHes the org and primes the policy cache', async () => {
    updateOrganizationMock.mockResolvedValue({
      disableSelfServicePairing: true,
      disconnectPinRequired: false,
    });
    const { getByTestId } = render(<PairingSettingsCard />);

    await waitFor(() => {
      expect(getByTestId('pairing-lock-default-switch')).toBeTruthy();
    });

    fireEvent.click(getByTestId('pairing-lock-default-switch'));

    await waitFor(() => {
      expect(updateOrganizationMock).toHaveBeenCalledWith({
        disableSelfServicePairing: true,
      });
    });
    expect(primePairingFlagMock).toHaveBeenCalledWith('org-1', true);
    expect(toastSuccessMock).toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('renders the owner-only badge + disabled lock and PIN controls for a non-owner', async () => {
    setNonOwner();
    const { getByTestId, getByText } = render(<PairingSettingsCard />);

    await waitFor(() => {
      expect(getByTestId('disconnect-pin-edit')).toBeTruthy();
    });
    expect(getByText('Owner only')).toBeTruthy();
    expect(
      (getByTestId('pairing-lock-default-switch') as HTMLButtonElement).disabled,
    ).toBe(true);
    // The disconnect-PIN "Set PIN" button is present but disabled for non-owners.
    const pinEdit = getByTestId('disconnect-pin-edit') as HTMLButtonElement;
    expect(pinEdit.disabled).toBe(true);
  });

  it('shows the "PIN set" status + a Change PIN action when a PIN is configured', async () => {
    getCurrentOrganizationMock.mockResolvedValue({
      disableSelfServicePairing: false,
      disconnectPinRequired: true,
    });
    const { getByTestId, getByText } = render(<PairingSettingsCard />);

    await waitFor(() => {
      expect(getByTestId('disconnect-pin-status')).toBeTruthy();
    });
    expect(getByText('PIN set')).toBeTruthy();
    // With a PIN set, the edit button reads "Change PIN" and a Remove action shows.
    expect((getByTestId('disconnect-pin-edit') as HTMLButtonElement).textContent).toBe(
      'Change PIN',
    );
    expect(getByTestId('disconnect-pin-clear')).toBeTruthy();
  });

  it('OWNER can SET a 4-8 digit disconnect PIN (PATCH { disconnectPin })', async () => {
    updateOrganizationMock.mockResolvedValue({
      disableSelfServicePairing: false,
      disconnectPinRequired: true,
    });
    const { getByTestId } = render(<PairingSettingsCard />);

    await waitFor(() => {
      expect(getByTestId('disconnect-pin-edit')).toBeTruthy();
    });

    // Open the editor, fill both fields, save.
    fireEvent.click(getByTestId('disconnect-pin-edit'));
    fireEvent.change(getByTestId('disconnect-pin-input'), {
      target: { value: '1234' },
    });
    fireEvent.change(getByTestId('disconnect-pin-confirm'), {
      target: { value: '1234' },
    });
    fireEvent.click(getByTestId('disconnect-pin-save'));

    await waitFor(() => {
      expect(updateOrganizationMock).toHaveBeenCalledWith({ disconnectPin: '1234' });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith('Disconnect PIN saved.');
  });

  it('blocks saving when the two PIN fields differ (no PATCH)', async () => {
    const { getByTestId, getByText } = render(<PairingSettingsCard />);

    await waitFor(() => {
      expect(getByTestId('disconnect-pin-edit')).toBeTruthy();
    });

    fireEvent.click(getByTestId('disconnect-pin-edit'));
    fireEvent.change(getByTestId('disconnect-pin-input'), {
      target: { value: '1234' },
    });
    fireEvent.change(getByTestId('disconnect-pin-confirm'), {
      target: { value: '5678' },
    });
    fireEvent.click(getByTestId('disconnect-pin-save'));

    await waitFor(() => {
      expect(getByText("PINs don't match.")).toBeTruthy();
    });
    expect(updateOrganizationMock).not.toHaveBeenCalled();
  });

  it('OWNER can CLEAR the disconnect PIN via the confirm dialog (PATCH { disconnectPin: null })', async () => {
    getCurrentOrganizationMock.mockResolvedValue({
      disableSelfServicePairing: false,
      disconnectPinRequired: true,
    });
    updateOrganizationMock.mockResolvedValue({
      disableSelfServicePairing: false,
      disconnectPinRequired: false,
    });
    const { getByTestId } = render(<PairingSettingsCard />);

    await waitFor(() => {
      expect(getByTestId('disconnect-pin-clear')).toBeTruthy();
    });

    fireEvent.click(getByTestId('disconnect-pin-clear'));

    // The shared confirm dialog appears — accept it.
    await waitFor(() => {
      expect(getByTestId('confirm-accept')).toBeTruthy();
    });
    fireEvent.click(getByTestId('confirm-accept'));

    await waitFor(() => {
      expect(updateOrganizationMock).toHaveBeenCalledWith({ disconnectPin: null });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith('Disconnect PIN removed.');
  });
});
