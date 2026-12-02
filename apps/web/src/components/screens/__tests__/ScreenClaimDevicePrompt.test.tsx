import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import {
  ScreenOrientation,
  ScreenStatus,
  type Screen,
} from '@vewport/shared-types';

/**
 * RTL coverage for the content-first "Claim device" affordance (P1.1).
 *
 * Mirrors the harness in `PairingAccessCard.test.tsx`: an inline EN catalog +
 * a `next-intl` mock so the component renders the exact English strings the
 * assertions depend on, without booting the provider stack.
 *
 * Covered behaviours:
 *   1. Hidden (renders null) when the screen is paired (`locked: true`).
 *   2. Hidden when unpaired but no playlist is assigned.
 *   3. Shown when unpaired (`status: pairing`, unlocked) AND a playlist is
 *      assigned; clicking the button fires `onClaimDevice` (which the page
 *      wires to the shared pairing scanner modal).
 *   4. Legacy back-compat: with `locked` undefined, status drives the gate.
 */

const CLAIM_CATALOG: Record<string, string> = {
  'screens.detail.settings.content.claimTitle': 'Ready to go live',
  'screens.detail.settings.content.claimHint':
    'Content is assigned. Point a display at this screen to pair it.',
  'screens.detail.settings.content.claimButton': 'Claim device',
  'screens.pairing.orgSettings.restrictedHint':
    'Pairing is locked for this workspace. A workspace owner can unlock it in the pairing security settings.',
};

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string): string => {
      const fullKey = `${ns}.${key}`;
      return CLAIM_CATALOG[fullKey] ?? fullKey;
    },
  useLocale: (): string => 'en',
}));

// usePairingPolicy gates the claim affordance (effective lock =
// screen.pairingLocked ?? org default, ADR 175 — no OWNER exemption; only
// SUPER_ADMIN bypasses). Mock it so we can toggle `restricted` per test; the
// mock forwards the screen arg so the tests can assert the component passes
// its row into the hook (the per-screen override lives on it).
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

import { ScreenClaimDevicePrompt } from '../ScreenClaimDevicePrompt';

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'screen-uuid-1',
    organizationId: 'org-uuid-1',
    name: 'Lobby Screen',
    slug: 'lobby-screen-a7k3',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.PAIRING,
    enabled: true,
    isSample: false,
    locked: false,
    lastSeenAt: null,
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: 'playlist-uuid-1',
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:58:00.000Z',
    ...overrides,
  };
}

describe('ScreenClaimDevicePrompt', () => {
  beforeEach(() => {
    pairingPolicyMock.mockReturnValue({
      restricted: false,
      isOwner: true,
      isSuperAdmin: false,
      disableSelfServicePairing: false,
      loading: false,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('is hidden when the screen is already paired (locked)', () => {
    const screen = screenFixture({
      locked: true,
      status: ScreenStatus.ONLINE,
    });
    const { queryByTestId } = render(
      <ScreenClaimDevicePrompt screen={screen} onClaimDevice={vi.fn()} />,
    );
    expect(queryByTestId('screen-claim-device-prompt')).toBeNull();
  });

  it('is hidden when unpaired but no playlist is assigned', () => {
    const screen = screenFixture({
      locked: false,
      status: ScreenStatus.PAIRING,
      currentPlaylistId: null,
    });
    const { queryByTestId } = render(
      <ScreenClaimDevicePrompt screen={screen} onClaimDevice={vi.fn()} />,
    );
    expect(queryByTestId('screen-claim-device-prompt')).toBeNull();
  });

  it('is shown when unpaired + playlist assigned, and the button fires onClaimDevice', () => {
    const onClaimDevice = vi.fn();
    const screen = screenFixture({
      locked: false,
      status: ScreenStatus.PAIRING,
      currentPlaylistId: 'playlist-uuid-1',
    });
    const { getByTestId } = render(
      <ScreenClaimDevicePrompt screen={screen} onClaimDevice={onClaimDevice} />,
    );

    expect(getByTestId('screen-claim-device-prompt')).toBeTruthy();
    const button = getByTestId('screen-claim-device-button') as HTMLButtonElement;
    expect(button.textContent ?? '').toContain('Claim device');

    fireEvent.click(button);
    expect(onClaimDevice).toHaveBeenCalledTimes(1);
  });

  it('hides the claim button and shows the locked notice when the effective lock restricts pairing (OWNER included — ADR 175)', () => {
    // ADR 175: the hook reports restricted even for the OWNER when the
    // effective lock (screen override ?? org default) is ON.
    pairingPolicyMock.mockReturnValue({
      restricted: true,
      isOwner: true,
      isSuperAdmin: false,
      disableSelfServicePairing: true,
      loading: false,
    });
    const onClaimDevice = vi.fn();
    const screen = screenFixture({
      locked: false,
      status: ScreenStatus.PAIRING,
      currentPlaylistId: 'playlist-uuid-1',
    });
    const { getByTestId, queryByTestId } = render(
      <ScreenClaimDevicePrompt screen={screen} onClaimDevice={onClaimDevice} />,
    );

    // The component must hand its row to the hook so the per-screen
    // `pairingLocked` override participates in the effective lock.
    expect(pairingPolicyMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'screen-uuid-1' }),
    );
    // The actionable claim affordance is gone…
    expect(queryByTestId('screen-claim-device-prompt')).toBeNull();
    expect(queryByTestId('screen-claim-device-button')).toBeNull();
    // …replaced by the pairing-locked explanation.
    const restricted = getByTestId('screen-claim-device-restricted');
    expect(restricted.textContent ?? '').toContain('Pairing is locked for this workspace');
  });

  it('screen-level Open (pairingLocked=false) keeps the claim button despite the org lock', () => {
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
      currentPlaylistId: 'playlist-uuid-1',
      pairingLocked: false,
    });
    const { getByTestId, queryByTestId } = render(
      <ScreenClaimDevicePrompt screen={screen} onClaimDevice={vi.fn()} />,
    );

    expect(pairingPolicyMock).toHaveBeenCalledWith(
      expect.objectContaining({ pairingLocked: false }),
    );
    expect(queryByTestId('screen-claim-device-restricted')).toBeNull();
    expect(getByTestId('screen-claim-device-button')).toBeTruthy();
  });

  it('falls back to status when `locked` is undefined (legacy payload)', () => {
    // status=ONLINE → treated as paired → hidden even with a playlist.
    const paired = screenFixture({
      locked: undefined,
      status: ScreenStatus.ONLINE,
      currentPlaylistId: 'playlist-uuid-1',
    });
    const { queryByTestId, rerender } = render(
      <ScreenClaimDevicePrompt screen={paired} onClaimDevice={vi.fn()} />,
    );
    expect(queryByTestId('screen-claim-device-prompt')).toBeNull();

    // status=PAIRING with `locked` undefined → unpaired → shown.
    const pairing = screenFixture({
      locked: undefined,
      status: ScreenStatus.PAIRING,
      currentPlaylistId: 'playlist-uuid-1',
    });
    rerender(
      <ScreenClaimDevicePrompt screen={pairing} onClaimDevice={vi.fn()} />,
    );
    expect(queryByTestId('screen-claim-device-prompt')).toBeTruthy();
  });
});
