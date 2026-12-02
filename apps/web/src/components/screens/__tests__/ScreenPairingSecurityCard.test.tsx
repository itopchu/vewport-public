import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  OrgRole,
  ScreenOrientation,
  ScreenStatus,
  type Screen,
} from '@vewport/shared-types';

/**
 * RTL coverage for the per-screen "Pairing security" card —
 * `/screens/<slug>/settings/advanced`.
 *
 * Covered behaviours:
 *   1. The tri-state pairing lock renders all three positions and derives its
 *      value from `screen.pairingLocked` (true → locked, false → open,
 *      null/undefined → inherit).
 *   2. Changing the select PATCHes the exact wire tri-state:
 *      locked → `{ pairingLocked: true }`, open → `{ pairingLocked: false }`,
 *      inherit → `{ pairingLocked: null }` — and nothing else rides along.
 *   3. The disconnect-PIN editor SETs (`{ disconnectPin: "1234" }`) and
 *      CLEARs (`{ disconnectPin: null }`) the per-screen PIN, shows only the
 *      has-PIN badge (never a stored PIN), and blocks a mismatched confirm.
 *   4. OWNER-only defence-in-depth: a non-owner sees the "Owner only" badge
 *      and every control disabled (the API's field-level OWNER gate, ADR 175,
 *      is the real enforcement).
 */

const CATALOG: Record<string, string> = {
  'screens.detail.settings.sections.pairingSecurity': 'Pairing security',
  'screens.detail.settings.pairingSecurity.description':
    'Overrides the workspace default.',
  'screens.detail.settings.pairingSecurity.lock.label': 'Pairing lock',
  'screens.detail.settings.pairingSecurity.lock.hint':
    'Inherit follows the workspace default.',
  'screens.detail.settings.pairingSecurity.lock.options.inherit':
    'Inherit workspace default',
  'screens.detail.settings.pairingSecurity.lock.options.locked':
    'Locked — pairing blocked',
  'screens.detail.settings.pairingSecurity.lock.options.open':
    'Open — pairing allowed',
  'screens.detail.settings.pairingSecurity.lock.toast.saved': 'Pairing lock updated.',
  'screens.detail.settings.pairingSecurity.lock.toast.updateFailed':
    'Could not update the pairing lock: {message}',
  'screens.detail.settings.pairingSecurity.pin.label': 'Disconnect PIN (this screen)',
  'screens.detail.settings.pairingSecurity.pin.hint': 'Overrides the workspace PIN.',
  'screens.detail.settings.pairingSecurity.pin.statusSet': 'PIN set',
  'screens.detail.settings.pairingSecurity.pin.storedNote':
    "The PIN is stored hashed — we can't show it again.",
  'screens.detail.settings.pairingSecurity.pin.actions.set': 'Set PIN',
  'screens.detail.settings.pairingSecurity.pin.actions.change': 'Change PIN',
  'screens.detail.settings.pairingSecurity.pin.actions.clear': 'Remove PIN',
  'screens.detail.settings.pairingSecurity.pin.actions.clearing': 'Removing…',
  'screens.detail.settings.pairingSecurity.pin.actions.save': 'Save PIN',
  'screens.detail.settings.pairingSecurity.pin.actions.saving': 'Saving…',
  'screens.detail.settings.pairingSecurity.pin.actions.cancel': 'Cancel',
  'screens.detail.settings.pairingSecurity.pin.field.newLabel': 'New PIN',
  'screens.detail.settings.pairingSecurity.pin.field.confirmLabel': 'Confirm PIN',
  'screens.detail.settings.pairingSecurity.pin.field.placeholder': '4–8 digits',
  'screens.detail.settings.pairingSecurity.pin.errors.invalid': 'Enter 4 to 8 digits.',
  'screens.detail.settings.pairingSecurity.pin.errors.mismatch': "PINs don't match.",
  'screens.detail.settings.pairingSecurity.pin.clearConfirm.title':
    "Remove this screen's disconnect PIN?",
  'screens.detail.settings.pairingSecurity.pin.clearConfirm.body':
    'Falls back to the workspace default.',
  'screens.detail.settings.pairingSecurity.pin.clearConfirm.confirm': 'Remove PIN',
  'screens.detail.settings.pairingSecurity.pin.toast.set': 'Disconnect PIN saved.',
  'screens.detail.settings.pairingSecurity.pin.toast.cleared': 'Disconnect PIN removed.',
  'screens.detail.settings.pairingSecurity.pin.toast.updateFailed':
    'Could not update the PIN: {message}',
  // shared confirm dialog
  'common.confirm': 'Confirm',
  'common.cancel': 'Cancel',
};

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => {
    const t = (key: string, vars?: Record<string, string | number>): string => {
      const raw = CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
      if (!vars) return raw;
      return raw.replace(/\{(\w+)\}/g, (_m, name: string) =>
        vars[name] !== undefined ? String(vars[name]) : '',
      );
    };
    t.rich = (key: string): string => t(key);
    return t;
  },
  useLocale: (): string => 'en',
}));

const h = vi.hoisted(() => ({
  screen: null as unknown,
  upsertScreen: vi.fn(),
  updateScreen: vi.fn(),
}));

// --- auth store: mutable role fixture (owner-only defence-in-depth) -------
// Plain const (not vi.hoisted): the mock factory only closes over it — the
// fixture is dereferenced lazily at render time, after module init.
interface MockAuthState {
  activeOrgId: string | null;
  organizations: Array<{ id: string; role: OrgRole }>;
}
const mockAuthState: MockAuthState = {
  activeOrgId: 'org-uuid-1',
  organizations: [{ id: 'org-uuid-1', role: OrgRole.OWNER }],
};
vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: MockAuthState) => T): T =>
    selector(mockAuthState),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@/stores/screensStore', () => ({
  useScreensStore: { getState: () => ({ upsertScreen: h.upsertScreen }) },
}));

vi.mock('@/lib/screens-api', () => ({
  updateScreen: (...args: unknown[]) => h.updateScreen(...args),
}));

vi.mock('@/components/screens/ScreenDetailProvider', () => ({
  useScreenDetail: () => ({
    screen: h.screen,
    orgSlug: 'acme',
    refreshScreen: vi.fn(),
    openRegenerate: vi.fn(),
    onDelete: vi.fn(),
    deleteArmed: false,
    deleting: false,
  }),
}));

import { ScreenPairingSecurityCard } from '../ScreenPairingSecurityCard';

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'screen-uuid-1',
    organizationId: 'org-uuid-1',
    name: 'Lobby Screen',
    slug: 'lobby-screen-a7k3',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    enabled: true,
    isSample: false,
    locked: true,
    lastSeenAt: '2026-07-05T12:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: 'pl-1',
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:58:00.000Z',
    ...overrides,
  };
}

describe('ScreenPairingSecurityCard — tri-state pairing lock', () => {
  beforeEach(() => {
    mockAuthState.organizations = [{ id: 'org-uuid-1', role: OrgRole.OWNER }];
    h.screen = screenFixture();
    h.updateScreen.mockReset().mockImplementation(async () => h.screen);
    h.upsertScreen.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the three lock positions with Inherit selected by default', () => {
    const view = render(<ScreenPairingSecurityCard />);

    const section = view.getByTestId('settings-section-pairing-security');
    const select = view.getByTestId('screen-pairing-lock-select') as HTMLSelectElement;
    expect(section.contains(select)).toBe(true);
    expect(select.value).toBe('inherit');
    const options = Array.from(select.options).map((o) => o.value);
    expect(options).toEqual(['inherit', 'locked', 'open']);
    expect(view.getByText('Inherit workspace default')).toBeTruthy();
    expect(view.getByText('Locked — pairing blocked')).toBeTruthy();
    expect(view.getByText('Open — pairing allowed')).toBeTruthy();
  });

  it('derives the selected position from screen.pairingLocked', () => {
    h.screen = screenFixture({ pairingLocked: true });
    let view = render(<ScreenPairingSecurityCard />);
    expect(
      (view.getByTestId('screen-pairing-lock-select') as HTMLSelectElement).value,
    ).toBe('locked');
    cleanup();

    h.screen = screenFixture({ pairingLocked: false });
    view = render(<ScreenPairingSecurityCard />);
    expect(
      (view.getByTestId('screen-pairing-lock-select') as HTMLSelectElement).value,
    ).toBe('open');
  });

  it('picking Locked PATCHes { pairingLocked: true } and nothing else', async () => {
    const view = render(<ScreenPairingSecurityCard />);

    fireEvent.change(view.getByTestId('screen-pairing-lock-select'), {
      target: { value: 'locked' },
    });

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', {
        pairingLocked: true,
      });
    });
    const [, payload] = h.updateScreen.mock.calls[0] as [string, Record<string, unknown>];
    expect(Object.keys(payload)).toEqual(['pairingLocked']);
    await waitFor(() => {
      expect(h.upsertScreen).toHaveBeenCalled();
    });
  });

  it('picking Open PATCHes { pairingLocked: false }; back to Inherit PATCHes null', async () => {
    h.screen = screenFixture({ pairingLocked: true });
    const view = render(<ScreenPairingSecurityCard />);

    fireEvent.change(view.getByTestId('screen-pairing-lock-select'), {
      target: { value: 'open' },
    });
    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', {
        pairingLocked: false,
      });
    });

    fireEvent.change(view.getByTestId('screen-pairing-lock-select'), {
      target: { value: 'inherit' },
    });
    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', {
        pairingLocked: null,
      });
    });
  });
});

describe('ScreenPairingSecurityCard — per-screen disconnect PIN', () => {
  beforeEach(() => {
    mockAuthState.organizations = [{ id: 'org-uuid-1', role: OrgRole.OWNER }];
    h.screen = screenFixture();
    h.updateScreen.mockReset().mockImplementation(async () => h.screen);
    h.upsertScreen.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows Set PIN (no badge) without a PIN, and the badge + Change/Remove with one', () => {
    let view = render(<ScreenPairingSecurityCard />);
    expect(view.queryByTestId('screen-disconnect-pin-status')).toBeNull();
    expect(
      (view.getByTestId('screen-disconnect-pin-edit') as HTMLButtonElement).textContent,
    ).toBe('Set PIN');
    expect(view.queryByTestId('screen-disconnect-pin-clear')).toBeNull();
    cleanup();

    h.screen = screenFixture({ disconnectPinSet: true });
    view = render(<ScreenPairingSecurityCard />);
    // Only the boolean badge — a stored PIN is NEVER displayed.
    expect(view.getByTestId('screen-disconnect-pin-status').textContent).toContain(
      'PIN set',
    );
    expect(
      (view.getByTestId('screen-disconnect-pin-edit') as HTMLButtonElement).textContent,
    ).toBe('Change PIN');
    expect(view.getByTestId('screen-disconnect-pin-clear')).toBeTruthy();
  });

  it('SETs a PIN (PATCH { disconnectPin: "1234" })', async () => {
    h.updateScreen.mockImplementation(async () =>
      screenFixture({ disconnectPinSet: true }),
    );
    const view = render(<ScreenPairingSecurityCard />);

    fireEvent.click(view.getByTestId('screen-disconnect-pin-edit'));
    fireEvent.change(view.getByTestId('screen-disconnect-pin-input'), {
      target: { value: '1234' },
    });
    fireEvent.change(view.getByTestId('screen-disconnect-pin-confirm'), {
      target: { value: '1234' },
    });
    fireEvent.click(view.getByTestId('screen-disconnect-pin-save'));

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', {
        disconnectPin: '1234',
      });
    });
    // The editor closes and the badge appears from the response's has-PIN flag.
    await waitFor(() => {
      expect(view.queryByTestId('screen-disconnect-pin-editor')).toBeNull();
    });
    expect(view.getByTestId('screen-disconnect-pin-status')).toBeTruthy();
  });

  it('blocks saving when the two PIN fields differ (no PATCH)', async () => {
    const view = render(<ScreenPairingSecurityCard />);

    fireEvent.click(view.getByTestId('screen-disconnect-pin-edit'));
    fireEvent.change(view.getByTestId('screen-disconnect-pin-input'), {
      target: { value: '1234' },
    });
    fireEvent.change(view.getByTestId('screen-disconnect-pin-confirm'), {
      target: { value: '5678' },
    });
    fireEvent.click(view.getByTestId('screen-disconnect-pin-save'));

    await waitFor(() => {
      expect(view.getByText("PINs don't match.")).toBeTruthy();
    });
    expect(h.updateScreen).not.toHaveBeenCalled();
  });

  it('CLEARs the PIN via the confirm dialog (PATCH { disconnectPin: null })', async () => {
    h.screen = screenFixture({ disconnectPinSet: true });
    h.updateScreen.mockImplementation(async () =>
      screenFixture({ disconnectPinSet: false }),
    );
    const view = render(<ScreenPairingSecurityCard />);

    fireEvent.click(view.getByTestId('screen-disconnect-pin-clear'));

    await waitFor(() => {
      expect(view.getByTestId('confirm-accept')).toBeTruthy();
    });
    fireEvent.click(view.getByTestId('confirm-accept'));

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', {
        disconnectPin: null,
      });
    });
    await waitFor(() => {
      expect(view.queryByTestId('screen-disconnect-pin-status')).toBeNull();
    });
  });
});

describe('ScreenPairingSecurityCard — owner-only defence-in-depth', () => {
  beforeEach(() => {
    mockAuthState.organizations = [{ id: 'org-uuid-1', role: OrgRole.ADMIN }];
    h.screen = screenFixture({ disconnectPinSet: true });
    h.updateScreen.mockReset().mockImplementation(async () => h.screen);
    h.upsertScreen.mockClear();
  });

  afterEach(() => {
    mockAuthState.organizations = [{ id: 'org-uuid-1', role: OrgRole.OWNER }];
    cleanup();
  });

  it('a non-owner sees the badge and every control disabled — a change never PATCHes', async () => {
    const view = render(<ScreenPairingSecurityCard />);

    expect(view.getByTestId('screen-pairing-owner-only')).toBeTruthy();
    const select = view.getByTestId('screen-pairing-lock-select') as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(
      (view.getByTestId('screen-disconnect-pin-edit') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (view.getByTestId('screen-disconnect-pin-clear') as HTMLButtonElement).disabled,
    ).toBe(true);

    // Even a programmatic change event must not reach the API (the handler
    // also gates on isOwner, not just the disabled attribute).
    fireEvent.change(select, { target: { value: 'locked' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.updateScreen).not.toHaveBeenCalled();
  });
});
