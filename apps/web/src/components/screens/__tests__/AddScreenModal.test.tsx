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
import {
  ScreenOrientation,
  ScreenStatus,
  type Screen,
  type PairingChallenge,
} from '@vewport/shared-types';
import type { CreateScreenResult } from '@/lib/screens-api';

/**
 * RTL coverage for the AddScreenModal pairing-step branch that the
 * org self-service-pairing kill-switch drives (review-flagged gap).
 *
 * Mirrors the harness in `PairingAccessCard.test.tsx` /
 * `ScreenClaimDevicePrompt.test.tsx`: every external dep the modal touches
 * is replaced with a `vi.mock` factory BEFORE the component import, plus an
 * inline next-intl catalog + interpolator so the modal renders deterministic
 * strings without booting the provider stack.
 *
 * The heavy children — the camera-driven `PairingScanner` and the
 * `PairingCodeView` — are stubbed with id-tagged placeholders so the test
 * exercises the modal's own branch logic (which sub-tree it picks once the
 * screen is created), not their internals.
 *
 * Covered behaviours:
 *   1. restricted: true  → after a screen is created, the pairing step shows
 *      the pairing-locked `add-screen-pairing-restricted` notice (ADR 175:
 *      this now includes the OWNER — no owner exemption); the scanner and
 *      the legacy-code entry are NOT rendered.
 *   2. restricted: false → the pairing step shows the `PairingScanner`
 *      (and the "no camera?" legacy fallback link), not the locked notice.
 *   3. pairing: null (server suppressed the mint under the workspace lock,
 *      ADR 175) → the locked notice shows even when the client-side policy
 *      says unrestricted — server truth wins.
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

// `createScreen` is the only screens-api call the create flow makes. Mocked so
// the test never touches fetch and we control the returned pairing challenge.
vi.mock('@/lib/screens-api', () => ({
  createScreen: vi.fn(),
}));

// Stores the modal subscribes to. Groups list stays empty (no group <select>);
// upsertScreen + active-org slug are no-op/stub — none affect the branch.
vi.mock('@/stores/screensStore', () => ({
  useGroupsList: () => [],
  useScreensStore: (selector: (state: { upsertScreen: () => void }) => unknown) =>
    selector({ upsertScreen: vi.fn() }),
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (
    selector: (state: {
      organizations: { id: string; slug: string }[];
      activeOrgId: string;
    }) => unknown,
  ) =>
    selector({
      organizations: [{ id: 'org-uuid-1', slug: 'acme-labs' }],
      activeOrgId: 'org-uuid-1',
    }),
}));

// usePairingPolicy is the org kill-switch the restricted branch keys off.
// Mocked so we can flip `restricted` per test.
const pairingPolicyMock = vi.fn(() => ({
  restricted: false,
  isOwner: true,
  isSuperAdmin: false,
  disableSelfServicePairing: false as boolean | undefined,
  loading: false,
}));
vi.mock('@/hooks/usePairingPolicy', () => ({
  usePairingPolicy: () => pairingPolicyMock(),
}));

// The modal reads the active site for its optional "Site" picker (shown only
// when the org has 2+ sites). A single-site stub hides the picker and keeps
// useSitesQuery (a TanStack query) from running without a QueryClient.
vi.mock('@/hooks/useSites', () => ({
  useActiveSite: () => ({
    sites: [],
    activeSite: null,
    activeSiteId: null,
    setActiveSite: vi.fn(),
  }),
}));

// Stub the heavy pairing children — the test only cares which sub-tree the
// modal picks, not what these render. id-tagged so we can assert presence.
vi.mock('../PairingScanner', () => ({
  PairingScanner: ({ screenId }: { screenId: string }) => (
    <div data-testid="stub-pairing-scanner">{screenId}</div>
  ),
}));
vi.mock('../PairingCodeView', () => ({
  PairingCodeView: ({ code }: { code: string }) => (
    <div data-testid="stub-pairing-code-view">{code}</div>
  ),
}));

const ADD_CATALOG: Record<string, string> = {
  'screens.add.title': 'Add a screen',
  'screens.add.description': 'Create a screen, then pair a display to it.',
  'screens.add.fields.name': 'Name',
  'screens.add.fields.ratio': 'Aspect ratio',
  'screens.add.fields.orientation': 'Orientation',
  'screens.add.fields.width': 'Width',
  'screens.add.fields.widthHint': 'Reference width.',
  'screens.add.fields.height': 'Height',
  'screens.add.fields.heightAutoHint': 'Derived from the ratio.',
  'screens.add.fields.group': 'Group',
  'screens.add.placeholders.name': 'e.g. Lobby screen',
  'screens.add.placeholders.width': '1920',
  'screens.add.placeholders.height': '1080',
  'screens.add.orientation.landscape': 'Landscape',
  'screens.add.orientation.portrait': 'Portrait',
  'screens.add.ratioPreset.custom': 'Custom',
  'screens.add.aspectHint': 'Aspect ratio: {ratio}',
  'screens.add.submit': 'Add screen',
  'screens.add.submitting': 'Creating…',
  'screens.add.preparing': 'Preparing pairing…',
  'screens.add.paired.title': 'Screen created',
  'screens.add.paired.description': 'Now pair a display to it.',
  'screens.add.paired.openUrlStep': 'Open this URL on the display:',
  'screens.add.paired.copyUrl': 'Copy URL',
  'screens.add.paired.urlCopied': 'Player URL copied.',
  'screens.add.paired.urlCopyFailed': 'Copy failed: {message}',
  'screens.add.paired.warning': 'This code expires soon.',
  'screens.add.paired.scanInstead': 'Scan a code instead',
  'screens.add.paired.noCamera': 'No camera? Enter a code instead',
  'screens.add.toast.success': 'Screen "{name}" created.',
  'screens.add.toast.failure': 'Failed: {message}',
  'screens.add.validation.nameRequired': 'Name is required',
  'screens.add.validation.nameMax': 'Name is too long',
  'screens.pairing.orgSettings.restrictedHint':
    'Pairing is locked for this workspace. A workspace owner can unlock it in the pairing security settings.',
  'help.hints.supportedDisplays.label': 'Supported displays',
  'help.hints.supportedDisplays.title': 'Supported displays',
  'help.hints.supportedDisplays.body': 'Any modern browser works.',
  'help.learnMore': 'Learn more',
  'common.cancel': 'Cancel',
  'common.done': 'Done',
};

function interpolate(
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
      const template = ADD_CATALOG[fullKey] ?? fullKey;
      return interpolate(template, vars);
    },
  useLocale: (): string => 'en',
}));

import { AddScreenModal } from '../AddScreenModal';
import { createScreen } from '@/lib/screens-api';

const createScreenMock = createScreen as unknown as Mock;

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
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:58:00.000Z',
    ...overrides,
  };
}

function createResultFixture(): CreateScreenResult {
  const pairing: PairingChallenge = {
    code: 'ABC123',
    expiresAt: '2026-04-20T12:05:00.000Z',
  };
  return { screen: screenFixture(), pairing };
}

/**
 * Drives the modal from the create form to the pairing step: types a name,
 * submits, and waits for the async create + step transition to settle.
 *
 * The Dialog renders into a Radix portal on `document.body`, so the form
 * lives outside the render container — query the whole document.
 */
async function reachPairingStep(): Promise<void> {
  const nameInput = document.body.querySelector<HTMLInputElement>(
    'input[placeholder="e.g. Lobby screen"]',
  );
  if (!nameInput) throw new Error('name input not found');
  fireEvent.change(nameInput, { target: { value: 'Lobby screen' } });

  const submit = document.body.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  );
  if (!submit) throw new Error('submit button not found');
  fireEvent.click(submit);

  await waitFor(() => {
    expect(createScreenMock).toHaveBeenCalledTimes(1);
  });
}

describe('AddScreenModal — pairing step', () => {
  beforeEach(() => {
    createScreenMock.mockReset();
    createScreenMock.mockResolvedValue(createResultFixture());
    pairingPolicyMock.mockReturnValue({
      restricted: false,
      isOwner: true,
      isSuperAdmin: false,
      disableSelfServicePairing: false,
      loading: false,
    });
    // Clipboard is touched only by the copy button; stub it defensively.
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('shows the pairing-locked notice (and hides the scanner) when pairing is restricted', async () => {
    // ADR 175: restricted applies to EVERY role including the OWNER while
    // the workspace lock is on — only SUPER_ADMIN bypasses.
    pairingPolicyMock.mockReturnValue({
      restricted: true,
      isOwner: true,
      isSuperAdmin: false,
      disableSelfServicePairing: true,
      loading: false,
    });

    const { getByTestId, queryByTestId } = render(
      <AddScreenModal open onOpenChange={vi.fn()} />,
    );

    await reachPairingStep();

    await waitFor(() => {
      expect(getByTestId('add-screen-pairing-restricted')).toBeTruthy();
    });
    const restricted = getByTestId('add-screen-pairing-restricted');
    expect(restricted.textContent ?? '').toContain(
      'Pairing is locked for this workspace',
    );

    // The scanner and the legacy-code entry must both be gone.
    expect(queryByTestId('stub-pairing-scanner')).toBeNull();
    expect(queryByTestId('stub-pairing-code-view')).toBeNull();
  });

  it('shows the pairing-locked notice when the server suppressed the mint (pairing: null), even if the policy says unrestricted', async () => {
    // Server truth wins (ADR 175): the create response carries pairing: null
    // when the workspace lock suppressed the code mint — the modal must show
    // the locked state even if the client-side policy fetch lagged or failed
    // open (restricted: false).
    pairingPolicyMock.mockReturnValue({
      restricted: false,
      isOwner: false,
      isSuperAdmin: false,
      disableSelfServicePairing: undefined,
      loading: false,
    });
    createScreenMock.mockResolvedValue({ screen: screenFixture(), pairing: null });

    const { getByTestId, queryByTestId } = render(
      <AddScreenModal open onOpenChange={vi.fn()} />,
    );

    await reachPairingStep();

    await waitFor(() => {
      expect(getByTestId('add-screen-pairing-restricted')).toBeTruthy();
    });
    // No code to scan or show — both pairing sub-trees must be gone.
    expect(queryByTestId('stub-pairing-scanner')).toBeNull();
    expect(queryByTestId('stub-pairing-code-view')).toBeNull();
  });

  it('shows the pairing scanner (and not the restricted notice) when pairing is unrestricted', async () => {
    pairingPolicyMock.mockReturnValue({
      restricted: false,
      isOwner: true,
      isSuperAdmin: false,
      disableSelfServicePairing: false,
      loading: false,
    });

    const { getByTestId, queryByTestId } = render(
      <AddScreenModal open onOpenChange={vi.fn()} />,
    );

    await reachPairingStep();

    await waitFor(() => {
      expect(getByTestId('stub-pairing-scanner')).toBeTruthy();
    });
    // Default flow is the scanner, not the legacy code view…
    expect(queryByTestId('stub-pairing-code-view')).toBeNull();
    // …and the restricted notice must NOT appear for an owner.
    expect(queryByTestId('add-screen-pairing-restricted')).toBeNull();
  });
});
