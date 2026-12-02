import * as React from 'react';
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  ScreenOrientation,
  ScreenStatus,
  type Screen,
} from '@vewport/shared-types';

/**
 * Session 6.2 — ad-hoc test consolidation.
 *
 * Mirrors the RTL harness pattern in
 * `apps/web/src/components/designer/__tests__/TimelinePanel.test.tsx`:
 * every external dep the component touches is replaced with a `vi.mock`
 * factory BEFORE the component import, then the component is rendered
 * against a minimal `Screen` fixture.
 *
 * Covered behaviours (current — post screen-lock split):
 *   1. Locked-URL row masks the player URL by default; reveal toggles work.
 *   2. The Eye button inside the URL row also reveals.
 *   3. The Copy button writes the slug URL to the clipboard.
 *   4. `locked: true` shows the Unlock button; clicking it calls the
 *      `unlockScreen` API, fires `onUnlocked`, and toasts success.
 *   5. `locked: false` shows the Generate button which fires
 *      `onRegenerate`.
 */

vi.mock('@/lib/env', () => ({
  env: {
    playerUrl: 'http://localhost:3001',
    apiBaseUrl: 'http://localhost:4000/v1',
    appUrl: 'http://localhost:3000',
  },
}));

vi.mock('@/lib/notify', () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

// `unlockScreen` is the only screens-api call PairingAccessCard makes.
// Mocked here so the test never touches fetch and we can assert call
// shape directly.
vi.mock('@/lib/screens-api', () => ({
  unlockScreen: vi.fn(),
}));

// usePairingPolicy decides whether the "Pair a device" affordance is hidden
// (effective lock = screen.pairingLocked ?? org default, ADR 175 — no OWNER
// exemption; only SUPER_ADMIN bypasses). Mock it directly so we can drive
// the `restricted` flag without booting the auth store + org fetch; the mock
// forwards the screen arg so the tests can assert the card passes its row in
// (the per-screen override lives on it).
const pairingPolicyMock = vi.fn((_screen?: { pairingLocked?: boolean | null }) => ({
  restricted: false,
  isOwner: true,
  isSuperAdmin: false,
  disableSelfServicePairing: false as boolean | undefined,
  loading: false,
}));
vi.mock('@/hooks/usePairingPolicy', () => ({
  usePairingPolicy: (screen?: { pairingLocked?: boolean | null }) =>
    pairingPolicyMock(screen),
}));

// Inline EN catalog so the component renders the exact English strings the
// behavioural assertions below depend on, without booting next-intl's
// provider stack. Mirrors the TourSettingsCard test pattern.
const PAIRING_ACCESS_CATALOG: Record<string, string> = {
  'screens.pairing.access.title': 'Pairing & access',
  'screens.pairing.access.descriptionUnlocked':
    'Share the player URL with your display device, or unpair the current player.',
  'screens.pairing.access.descriptionLocked':
    'Pairing credentials are hidden. Unlock to reveal the player URL and pairing actions.',
  'screens.pairing.access.lock.ariaLock': 'Lock pairing section',
  'screens.pairing.access.lock.ariaUnlock': 'Unlock pairing section',
  'screens.pairing.access.lock.buttonLock': 'Lock',
  'screens.pairing.access.lock.buttonUnlock': 'Unlock',
  'screens.pairing.access.playerUrl.label': 'Player URL',
  'screens.pairing.access.playerUrl.ariaOpen': 'Open the Vewport player at {url}',
  'screens.pairing.access.playerUrl.ariaNewTab': 'Open the player in a new tab',
  'screens.pairing.access.playerUrl.ariaCopy': 'Copy player URL',
  'screens.pairing.access.playerUrl.ariaReveal': 'Reveal player URL',
  'screens.pairing.access.status.locked':
    'This screen is locked to a device. Unlock it first to revoke the device and allow generating a new pairing code.',
  'screens.pairing.access.status.pairing':
    'This screen is waiting to pair. Generate a new code to replace the current one.',
  'screens.pairing.access.status.unpaired':
    'Generate a pairing code to pair this screen with a player device.',
  'screens.pairing.access.action.unlock': 'Unlock screen',
  'screens.pairing.access.action.unlocking': 'Unlocking…',
  'screens.pairing.access.action.generate': 'Generate pairing code',
  'screens.pairing.access.action.pairDevice': 'Pair a device',
  'screens.pairing.access.confirm.unlock':
    'Unlock "{name}"? The currently paired device will be disconnected immediately and the screen will go back to waiting for a new pairing code.',
  'screens.pairing.access.toast.copied': 'Player URL copied.',
  'screens.pairing.access.toast.copyFailed': 'Copy failed: {message}',
  'screens.pairing.access.toast.unlocked':
    'Unlocked "{name}" — the paired device has been disconnected.',
  'screens.pairing.access.toast.unlockFailed': 'Failed to unlock screen: {reason}',
  'screens.pairing.orgSettings.restrictedHint':
    'Pairing is locked for this workspace. A workspace owner can unlock it in the pairing security settings.',
};

function interpolatePairingAccess(
  template: string,
  vars?: Record<string, string | number>,
): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
  );
}
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const fullKey = `${ns}.${key}`;
      const template = PAIRING_ACCESS_CATALOG[fullKey] ?? fullKey;
      return interpolatePairingAccess(template, vars);
    },
  useLocale: (): string => 'en',
}));

import { PairingAccessCard } from '../PairingAccessCard';
import { notify } from '@/lib/notify';
import { unlockScreen } from '@/lib/screens-api';

const toastSuccessMock = notify.success as unknown as Mock;
const toastErrorMock = notify.error as unknown as Mock;
const unlockScreenMock = unlockScreen as unknown as Mock;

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
    lastSeenAt: '2026-04-24T09:58:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:58:00.000Z',
    ...overrides,
  };
}

describe('PairingAccessCard', () => {
  let writeTextMock: Mock;
  let confirmMock: Mock;

  beforeEach(() => {
    toastSuccessMock.mockClear();
    toastErrorMock.mockClear();
    unlockScreenMock.mockReset();
    // Default policy: not restricted (owner). Individual tests override.
    pairingPolicyMock.mockReturnValue({
      restricted: false,
      isOwner: true,
      isSuperAdmin: false,
      disableSelfServicePairing: false,
      loading: false,
    });
    writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    // Default: every test that triggers a confirm gets a "yes" answer.
    // Individual tests override this when they want to assert the
    // cancellation path.
    confirmMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(window, 'confirm', {
      configurable: true,
      value: confirmMock,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the URL row masked by default', () => {
    const onRegenerate = vi.fn();
    const screen = screenFixture();
    const { getByTestId, getByLabelText } = render(
      <PairingAccessCard screen={screen} onRegenerate={onRegenerate} />,
    );

    const row = getByTestId('pairing-player-url-row');
    expect(row.textContent ?? '').toContain('•');
    expect(row.textContent ?? '').not.toContain(screen.slug);
    expect(getByLabelText('Unlock pairing section')).toBeTruthy();
  });

  it('clicking the section Unlock reveals the full player URL', () => {
    const onRegenerate = vi.fn();
    const screen = screenFixture();
    const { getByTestId, getByLabelText, queryByLabelText } = render(
      <PairingAccessCard screen={screen} onRegenerate={onRegenerate} />,
    );

    fireEvent.click(getByLabelText('Unlock pairing section'));

    const row = getByTestId('pairing-player-url-row');
    expect(row.textContent ?? '').toContain('localhost:3001/' + screen.slug);
    expect(getByLabelText('Copy player URL')).toBeTruthy();
    expect(getByLabelText('Open the player in a new tab')).toBeTruthy();
    expect(getByLabelText('Lock pairing section')).toBeTruthy();
    expect(queryByLabelText('Unlock pairing section')).toBeNull();
  });

  it('clicking the Eye button inside the URL row also reveals', () => {
    const onRegenerate = vi.fn();
    const screen = screenFixture();
    const { getByTestId, getByLabelText } = render(
      <PairingAccessCard screen={screen} onRegenerate={onRegenerate} />,
    );

    fireEvent.click(getByTestId('pairing-reveal-url'));

    const row = getByTestId('pairing-player-url-row');
    expect(row.textContent ?? '').toContain('localhost:3001/' + screen.slug);
    expect(getByLabelText('Copy player URL')).toBeTruthy();
  });

  it('Copy button writes the full slug URL and toasts success', async () => {
    const onRegenerate = vi.fn();
    const screen = screenFixture();
    const { getByLabelText } = render(
      <PairingAccessCard screen={screen} onRegenerate={onRegenerate} />,
    );

    fireEvent.click(getByLabelText('Unlock pairing section'));
    fireEvent.click(getByLabelText('Copy player URL'));

    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledTimes(1);
    });
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    expect(writeTextMock).toHaveBeenCalledWith(
      'http://localhost:3001/' + screen.slug,
    );
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('renders org-slug-prefixed URL when orgSlug prop is passed', async () => {
    const onRegenerate = vi.fn();
    const screen = screenFixture();
    const { getByTestId, getByLabelText } = render(
      <PairingAccessCard screen={screen} orgSlug="acme-labs" onRegenerate={onRegenerate} />,
    );

    fireEvent.click(getByLabelText('Unlock pairing section'));
    const row = getByTestId('pairing-player-url-row');
    expect(row.textContent ?? '').toContain('localhost:3001/acme-labs/' + screen.slug);

    fireEvent.click(getByLabelText('Copy player URL'));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        'http://localhost:3001/acme-labs/' + screen.slug,
      );
    });
  });

  it('locked screen shows the Unlock button; clicking it calls unlockScreen and fires onUnlocked', async () => {
    const onRegenerate = vi.fn();
    const onUnlocked = vi.fn();
    unlockScreenMock.mockResolvedValue({ id: 'screen-uuid-1', locked: false });

    const screen = screenFixture({ locked: true });
    const { getByTestId, queryByTestId } = render(
      <PairingAccessCard
        screen={screen}
        onRegenerate={onRegenerate}
        onUnlocked={onUnlocked}
      />,
    );

    // Generate button should NOT be on screen while locked.
    expect(queryByTestId('pairing-generate-button')).toBeNull();

    const unlockBtn = getByTestId('pairing-unlock-button') as HTMLButtonElement;
    expect(unlockBtn.textContent ?? '').toContain('Unlock screen');

    fireEvent.click(unlockBtn);

    // Confirm dialog was prompted with the screen name interpolated.
    expect(confirmMock).toHaveBeenCalledTimes(1);
    const confirmCall = confirmMock.mock.calls[0];
    assert.isDefined(confirmCall);
    const confirmArg = confirmCall[0] as string;
    expect(confirmArg).toContain(screen.name);

    await waitFor(() => {
      expect(unlockScreenMock).toHaveBeenCalledWith(screen.id);
    });
    await waitFor(() => {
      expect(onUnlocked).toHaveBeenCalledTimes(1);
    });
    expect(toastSuccessMock).toHaveBeenCalled();
    // The regenerate path must NOT have fired — that's the next step.
    expect(onRegenerate).not.toHaveBeenCalled();
  });

  it('locked screen Unlock is cancelled when window.confirm returns false', async () => {
    const onRegenerate = vi.fn();
    const onUnlocked = vi.fn();
    confirmMock.mockReturnValueOnce(false);

    const screen = screenFixture({ locked: true });
    const { getByTestId } = render(
      <PairingAccessCard
        screen={screen}
        onRegenerate={onRegenerate}
        onUnlocked={onUnlocked}
      />,
    );

    fireEvent.click(getByTestId('pairing-unlock-button'));

    // No API call, no callback, no toast — the click was a no-op.
    await Promise.resolve();
    expect(unlockScreenMock).not.toHaveBeenCalled();
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it('unlocked screen shows the Generate button which fires onRegenerate', () => {
    const onRegenerate = vi.fn();
    const screen = screenFixture({
      locked: false,
      status: ScreenStatus.PAIRING,
    });
    const { getByTestId, queryByTestId } = render(
      <PairingAccessCard screen={screen} onRegenerate={onRegenerate} />,
    );

    expect(queryByTestId('pairing-unlock-button')).toBeNull();
    const generateBtn = getByTestId('pairing-generate-button') as HTMLButtonElement;
    expect(generateBtn.textContent ?? '').toContain('Pair a device');

    fireEvent.click(generateBtn);
    expect(onRegenerate).toHaveBeenCalledTimes(1);
  });

  it('hides the Pair-a-device button and shows the locked hint when the effective lock restricts pairing (OWNER included — ADR 175)', () => {
    // ADR 175: the hook reports restricted even for the OWNER when the
    // effective lock (screen override ?? org default) is ON.
    pairingPolicyMock.mockReturnValue({
      restricted: true,
      isOwner: true,
      isSuperAdmin: false,
      disableSelfServicePairing: true,
      loading: false,
    });
    const screen = screenFixture({
      locked: false,
      status: ScreenStatus.PAIRING,
    });
    const { getByTestId, queryByTestId } = render(
      <PairingAccessCard screen={screen} onRegenerate={vi.fn()} />,
    );

    // The card must hand its row to the hook so the per-screen
    // `pairingLocked` override participates in the effective lock.
    expect(pairingPolicyMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'screen-uuid-1' }),
    );
    // The generate / pair-device CTA must be gone…
    expect(queryByTestId('pairing-generate-button')).toBeNull();
    // …and replaced with the pairing-locked hint.
    const hint = getByTestId('pairing-restricted-hint');
    expect(hint.textContent ?? '').toContain('Pairing is locked for this workspace');
  });

  it('screen-level Open (pairingLocked=false) keeps the Pair-a-device button despite the org lock', () => {
    // The real hook resolves `screen.pairingLocked=false ?? orgFlag=true` to
    // unrestricted; the mock mirrors that resolution for this screen.
    pairingPolicyMock.mockReturnValue({
      restricted: false,
      isOwner: false,
      isSuperAdmin: false,
      disableSelfServicePairing: true,
      loading: false,
    });
    const screen = screenFixture({
      locked: false,
      status: ScreenStatus.PAIRING,
      pairingLocked: false,
    });
    const { getByTestId, queryByTestId } = render(
      <PairingAccessCard screen={screen} onRegenerate={vi.fn()} />,
    );

    expect(pairingPolicyMock).toHaveBeenCalledWith(
      expect.objectContaining({ pairingLocked: false }),
    );
    expect(queryByTestId('pairing-restricted-hint')).toBeNull();
    expect(getByTestId('pairing-generate-button')).toBeTruthy();
  });

  it('falls back to status-derived lock when `locked` is undefined (legacy API)', () => {
    const onRegenerate = vi.fn();
    // Omit locked entirely — old API response shape.
    const screen = screenFixture({
      locked: undefined,
      status: ScreenStatus.ONLINE,
    });
    const { getByTestId, queryByTestId } = render(
      <PairingAccessCard screen={screen} onRegenerate={onRegenerate} />,
    );

    // status=ONLINE → treated as locked → Unlock button shows.
    expect(getByTestId('pairing-unlock-button')).toBeTruthy();
    expect(queryByTestId('pairing-generate-button')).toBeNull();
  });

  it('unlockScreen failure shows error toast and does not fire onUnlocked', async () => {
    const onUnlocked = vi.fn();
    unlockScreenMock.mockRejectedValue(new Error('boom'));

    const screen = screenFixture({ locked: true });
    const { getByTestId } = render(
      <PairingAccessCard
        screen={screen}
        onRegenerate={vi.fn()}
        onUnlocked={onUnlocked}
      />,
    );

    fireEvent.click(getByTestId('pairing-unlock-button'));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledTimes(1);
    });
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });
});
