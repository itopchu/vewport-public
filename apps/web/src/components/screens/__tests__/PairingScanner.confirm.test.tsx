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
import type {
  ConfirmBindingResponse,
  PairDeviceResponse,
} from '@vewport/shared-types';

/**
 * RTL coverage for the P2.1 DASHBOARD mutual-confirmation pairing path inside
 * the shared {@link PairingScanner} (no fork — Rule 14).
 *
 * Mirrors the harness in `PairingAccessCard.test.tsx`: every external dep the
 * component touches is replaced with a `vi.mock` factory BEFORE the component
 * import, then the component is rendered against the inline EN catalog so the
 * assertions read the exact shipped English strings.
 *
 * Covered behaviours:
 *   1. Flag OFF — `bindDevice` resolves `{ bound: true }`: the scanner toasts
 *      success and fires `onBound` immediately, with NO confirm panel (current
 *      byte-for-byte behaviour preserved).
 *   2. Flag ON — `bindDevice` resolves `{ bound:false, verification }`: the
 *      scanner swaps to the confirm panel showing the phrase; the "Confirm &
 *      finish" button is gated until the checkbox is ticked; ticking + clicking
 *      calls `confirmPairing(screenId, deviceId)`, toasts success, and fires
 *      `onBound`. No token is implied before confirm — `confirmPairing` is the
 *      only call that finalizes.
 */

// `@zxing/browser` touches the camera; the manual-entry path never needs a real
// decoder, so stub it. The constructor + decodeFromVideoElement are referenced
// when the Scan tab mounts, but jsdom has no `navigator.mediaDevices` so the
// component falls back to the Enter tab regardless.
vi.mock('@zxing/browser', () => ({
  BrowserQRCodeReader: class {
    decodeFromVideoElement(): Promise<{ stop: () => void }> {
      return Promise.resolve({ stop: vi.fn() });
    }
  },
}));

vi.mock('@/lib/notify', () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('@/lib/screens-api', () => ({
  bindDevice: vi.fn(),
  confirmPairing: vi.fn(),
}));

const SCAN_CATALOG: Record<string, string> = {
  'screens.pairing.scan.title': 'Add this screen',
  'screens.pairing.scan.description': 'Scan the code shown on your screen (or enter it).',
  'screens.pairing.scan.tabScan': 'Scan',
  'screens.pairing.scan.tabEnter': 'Enter code',
  'screens.pairing.scan.permission.requesting': 'Allow camera access to scan…',
  'screens.pairing.scan.permission.denied':
    'Camera access was blocked. Enter the code instead.',
  'screens.pairing.scan.permission.noCamera':
    'No camera found. Enter the code instead.',
  'screens.pairing.scan.permission.insecureContext':
    'The camera needs HTTPS. Enter the code instead.',
  'screens.pairing.scan.enterLabel': 'Pairing code',
  'screens.pairing.scan.enterPlaceholder': 'XXX-XXX',
  'screens.pairing.scan.submit': 'Pair screen',
  'screens.pairing.scan.verification.title': 'Confirm the screen',
  'screens.pairing.scan.verification.instruction':
    'On the screen you should see the phrase below. Confirm it matches before you finish.',
  'screens.pairing.scan.verification.checkbox': 'I can see this phrase on the screen',
  'screens.pairing.scan.verification.confirm': 'Confirm & finish',
  'screens.pairing.scan.verification.expired':
    'The confirmation timed out. Start the pairing again.',
  'screens.pairing.scan.toast.bound': 'Screen paired.',
  'screens.pairing.scan.toast.invalidCode':
    'That code is invalid or expired. Check the screen and try again.',
  'screens.pairing.scan.toast.failed': 'Pairing failed: {message}',
};

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string>): string => {
      const raw = SCAN_CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
      if (!vars) return raw;
      return raw.replace(/\{(\w+)\}/g, (_m, name: string) => vars[name] ?? '');
    },
  useLocale: (): string => 'en',
}));

import { PairingScanner } from '../PairingScanner';
import { bindDevice, confirmPairing } from '@/lib/screens-api';
import { notify } from '@/lib/notify';

const bindDeviceMock = bindDevice as unknown as Mock;
const confirmPairingMock = confirmPairing as unknown as Mock;
const toastSuccessMock = notify.success as unknown as Mock;

const SCREEN_ID = 'screen-uuid-1';
const DEVICE_ID = 'device-uuid-abcd1234';

/** Type the manual code into the Enter-code input and submit. */
function submitManualCode(
  container: HTMLElement,
  getByLabelText: (text: string) => HTMLElement,
  getByText: (text: string) => HTMLElement,
): void {
  const input = getByLabelText('Pairing code') as HTMLInputElement;
  // 6 valid alphabet chars (2-9, A-H, J, K, M, N, P-Z).
  fireEvent.change(input, { target: { value: 'A2B3C4' } });
  fireEvent.click(getByText('Pair screen'));
}

describe('PairingScanner — mutual confirmation (P2.1 dashboard)', () => {
  beforeEach(() => {
    bindDeviceMock.mockReset();
    confirmPairingMock.mockReset();
    toastSuccessMock.mockReset();
    (notify.error as unknown as Mock).mockReset();
    // jsdom: no real camera → the scanner stays on / falls back to manual entry.
  });

  afterEach(() => {
    cleanup();
  });

  it('flag OFF: bound:true binds immediately with no confirm panel', async () => {
    const response: PairDeviceResponse = { screenId: SCREEN_ID, bound: true };
    bindDeviceMock.mockResolvedValue(response);
    const onBound = vi.fn();

    const { container, getByLabelText, getByText, queryByTestId } = render(
      <PairingScanner screenId={SCREEN_ID} onBound={onBound} />,
    );

    submitManualCode(container, getByLabelText, getByText);

    await waitFor(() => {
      expect(bindDeviceMock).toHaveBeenCalledWith(SCREEN_ID, 'A2B3C4');
      expect(onBound).toHaveBeenCalledTimes(1);
    });

    expect(queryByTestId('pairing-verify-panel')).toBeNull();
    expect(confirmPairingMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).toHaveBeenCalledWith('Screen paired.');
  });

  it('flag ON: bound:false shows the confirm panel and gates Confirm on the checkbox', async () => {
    const response: PairDeviceResponse = {
      screenId: SCREEN_ID,
      bound: false,
      verification: { deviceId: DEVICE_ID, phrase: 'PURPLE-TIGER-42' },
    };
    bindDeviceMock.mockResolvedValue(response);
    const onBound = vi.fn();

    const { container, getByLabelText, getByText, getByTestId, findByTestId } =
      render(<PairingScanner screenId={SCREEN_ID} onBound={onBound} />);

    submitManualCode(container, getByLabelText, getByText);

    // Confirm panel appears with the phrase; nothing finalized yet.
    const panel = await findByTestId('pairing-verify-panel');
    expect(panel).toBeTruthy();
    expect(getByTestId('pairing-verify-phrase').textContent).toContain(
      'PURPLE-TIGER-42',
    );
    expect(onBound).not.toHaveBeenCalled();
    expect(confirmPairingMock).not.toHaveBeenCalled();

    // Confirm button is disabled until the operator ticks the checkbox.
    const confirmBtn = getByTestId('pairing-verify-confirm') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    fireEvent.click(getByTestId('pairing-verify-checkbox'));
    expect(confirmBtn.disabled).toBe(false);
  });

  it('flag ON: confirming calls confirmPairing(screenId, deviceId) then onBound', async () => {
    const response: PairDeviceResponse = {
      screenId: SCREEN_ID,
      bound: false,
      verification: { deviceId: DEVICE_ID, phrase: 'PURPLE-TIGER-42' },
    };
    bindDeviceMock.mockResolvedValue(response);
    const confirmResponse: ConfirmBindingResponse = {
      screenId: SCREEN_ID,
      bound: true,
    };
    confirmPairingMock.mockResolvedValue(confirmResponse);
    const onBound = vi.fn();

    const { container, getByLabelText, getByText, getByTestId, findByTestId } =
      render(<PairingScanner screenId={SCREEN_ID} onBound={onBound} />);

    submitManualCode(container, getByLabelText, getByText);
    await findByTestId('pairing-verify-panel');

    fireEvent.click(getByTestId('pairing-verify-checkbox'));
    fireEvent.click(getByTestId('pairing-verify-confirm'));

    await waitFor(() => {
      expect(confirmPairingMock).toHaveBeenCalledWith(SCREEN_ID, DEVICE_ID);
      expect(onBound).toHaveBeenCalledTimes(1);
    });
    expect(toastSuccessMock).toHaveBeenLastCalledWith('Screen paired.');
  });
});
