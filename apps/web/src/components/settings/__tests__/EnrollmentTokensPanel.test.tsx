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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { OrgRole } from '@vewport/shared-types';
import type {
  EnrollmentTokenResult,
  EnrollmentTokenSummary,
} from '@vewport/shared-types';

/**
 * RTL coverage for the P3.4 "Enrollment tokens" provisioning panel (web half).
 *
 * Mirrors the harness in `PairingSettingsCard.test.tsx`: every dep the panel
 * touches is `vi.mock`ed before the component import, then the panel is
 * rendered against a mutable auth-store fixture.
 *
 * Covered behaviours:
 *   1. OWNER generating a token shows the PLAINTEXT deep link
 *      `<playerUrl>?enroll=<token>` exactly once and calls the create API.
 *   2. The form + list are hidden for a non-owner/admin (read-only note shown);
 *      the create API is never reachable.
 *   3. Revoke calls the revoke API and drops the row.
 */

// --- auth store: selector-based mock with a mutable fixture --------------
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
  useAuthStore: <T,>(selector: (s: MockAuthState) => T): T =>
    selector(mockAuthState),
}));

// --- env: stable player URL so the deep link is deterministic -----------
vi.mock('@/lib/env', () => ({
  env: {
    playerUrl: 'http://localhost:3001',
    apiBaseUrl: 'http://localhost:4000/v1',
    appUrl: 'http://localhost:3000',
  },
}));

// --- organizations-api: create / list / revoke spies --------------------
// ENROLLMENT_TOKEN_LIMITS must be re-exported — the panel reads it for the
// form defaults/bounds; if the mock omits it the component throws at import.
const createEnrollmentTokenMock = vi.fn();
const listEnrollmentTokensMock = vi.fn();
const revokeEnrollmentTokenMock = vi.fn();
vi.mock('@/lib/organizations-api', () => ({
  ENROLLMENT_TOKEN_LIMITS: {
    minExpiresInSeconds: 300,
    maxExpiresInSeconds: 2_592_000,
    defaultExpiresInSeconds: 86_400,
    minMaxUses: 1,
    maxMaxUses: 500,
    defaultMaxUses: 1,
    maxLabelLength: 120,
  },
  createEnrollmentToken: (payload: unknown) =>
    createEnrollmentTokenMock(payload),
  listEnrollmentTokens: () => listEnrollmentTokensMock(),
  revokeEnrollmentToken: (id: string) => revokeEnrollmentTokenMock(id),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

// --- next-intl: tiny catalog --------------------------------------------
const CATALOG: Record<string, string> = {
  'screens.pairing.enrollment.title': 'Enrollment tokens',
  'screens.pairing.enrollment.description':
    'Mint a one-time link that lets a fresh display self-enroll.',
  'screens.pairing.enrollment.ownerAdminBadge': 'Owner or admin',
  'screens.pairing.enrollment.readOnlyNote':
    'Only workspace owners and admins can create enrollment tokens.',
  'screens.pairing.enrollment.form.labelLabel': 'Label (optional)',
  'screens.pairing.enrollment.form.labelPlaceholder': 'e.g. Lobby rollout',
  'screens.pairing.enrollment.form.expiryLabel': 'Expires after',
  'screens.pairing.enrollment.form.maxUsesLabel': 'Max devices',
  'screens.pairing.enrollment.form.generate': 'Generate link',
  'screens.pairing.enrollment.form.hint':
    'The link works until it expires or hits its device limit.',
  'screens.pairing.enrollment.expiry.option': '{hours} hours',
  'screens.pairing.enrollment.reveal.shownOnce':
    'Copy this link now — it is shown only once.',
  'screens.pairing.enrollment.reveal.deepLinkLabel': 'Provisioning link',
  'screens.pairing.enrollment.reveal.copy': 'Copy',
  'screens.pairing.enrollment.reveal.copyAria': 'Copy provisioning link',
  'screens.pairing.enrollment.reveal.deepLinkHint':
    'Open this link on the display you want to enroll.',
  'screens.pairing.enrollment.vendors.title': 'How to open it on a display',
  'screens.pairing.enrollment.vendors.tizen': 'Samsung (Tizen): URL Launcher.',
  'screens.pairing.enrollment.vendors.webos': 'LG (webOS): boot URL.',
  'screens.pairing.enrollment.vendors.android': 'Android: kiosk browser.',
  'screens.pairing.enrollment.list.title': 'Active tokens',
  'screens.pairing.enrollment.list.loading': 'Loading enrollment tokens…',
  'screens.pairing.enrollment.list.loadErrorTitle':
    'Could not load enrollment tokens',
  'screens.pairing.enrollment.list.empty': 'No enrollment tokens yet.',
  'screens.pairing.enrollment.list.untitled': 'Untitled token',
  'screens.pairing.enrollment.list.usesValue': '{used} / {max} used',
  'screens.pairing.enrollment.list.expired': 'Expired',
  'screens.pairing.enrollment.list.revoke': 'Revoke',
  'screens.pairing.enrollment.list.revokeAria':
    'Revoke enrollment token {label}',
  'screens.pairing.enrollment.list.col.label': 'Label',
  'screens.pairing.enrollment.list.col.uses': 'Uses',
  'screens.pairing.enrollment.list.col.expires': 'Expires',
  'screens.pairing.enrollment.list.col.created': 'Created',
  'screens.pairing.enrollment.list.col.actions': 'Actions',
  'screens.pairing.enrollment.toast.generated': 'Enrollment link generated.',
  'screens.pairing.enrollment.toast.generateFailed':
    'Could not generate the link: {message}',
  'screens.pairing.enrollment.toast.copied': 'Link copied to clipboard.',
  'screens.pairing.enrollment.toast.copyFailed':
    'Could not copy the link: {message}',
  'screens.pairing.enrollment.toast.revoked': 'Enrollment token revoked.',
  'screens.pairing.enrollment.toast.revokeFailed':
    'Could not revoke the token: {message}',
  'common.done': 'Done',
  'common.loading': 'Loading…',
};
vi.mock('next-intl', () => {
  // Memoized PER NAMESPACE, matching the real `useTranslations`. Returning a
  // fresh arrow on every call makes `t` a new identity each render, so any
  // correctly-memoized consumer keyed on `t` (e.g. `useErrorMessage`) churns
  // and an effect listing it as a dependency re-runs without end.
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
import { EnrollmentTokensPanel } from '../EnrollmentTokensPanel';
// eslint-disable-next-line import/first
import { notify } from '@/lib/notify';

const toastSuccessMock = notify.success as unknown as Mock;
const toastErrorMock = notify.error as unknown as Mock;

function setOwner(): void {
  mockAuthState.organizations = [{ id: 'org-1', role: OrgRole.OWNER }];
}
function setNonManager(): void {
  mockAuthState.organizations = [{ id: 'org-1', role: OrgRole.EDITOR }];
}

const FUTURE_ISO = '2099-01-01T00:00:00.000Z';

function summary(
  overrides: Partial<EnrollmentTokenSummary> = {},
): EnrollmentTokenSummary {
  return {
    id: 'tok-existing',
    label: 'Lobby rollout',
    expiresAt: FUTURE_ISO,
    usedAt: null,
    useCount: 0,
    maxUses: 1,
    createdAt: '2026-06-14T10:00:00.000Z',
    ...overrides,
  };
}

describe('EnrollmentTokensPanel', () => {
  beforeEach(() => {
    mockAuthState.activeOrgId = 'org-1';
    setOwner();
    createEnrollmentTokenMock.mockReset();
    listEnrollmentTokensMock.mockReset();
    revokeEnrollmentTokenMock.mockReset();
    toastSuccessMock.mockClear();
    toastErrorMock.mockClear();
    listEnrollmentTokensMock.mockResolvedValue([]);
    // Clipboard is touched only by the copy button; stub it defensively.
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('OWNER generating a token reveals the plaintext deep link exactly once and calls create', async () => {
    const result: EnrollmentTokenResult = {
      token: 'PLAINSECRET123',
      id: 'tok-new',
      expiresAt: FUTURE_ISO,
      label: null,
      maxUses: 1,
    };
    createEnrollmentTokenMock.mockResolvedValue(result);

    const { getByTestId, queryByTestId } = render(<EnrollmentTokensPanel />);

    // List loads (empty); the generate form is present for an OWNER.
    await waitFor(() => {
      expect(getByTestId('enroll-generate-button')).toBeTruthy();
    });
    // No reveal before generating.
    expect(queryByTestId('enroll-minted-reveal')).toBeNull();

    fireEvent.click(getByTestId('enroll-generate-button'));

    await waitFor(() => {
      expect(createEnrollmentTokenMock).toHaveBeenCalledTimes(1);
    });

    // The reveal block surfaces the FULL plaintext deep link.
    const reveal = getByTestId('enroll-minted-reveal');
    const deepLinkInput = within(reveal).getByTestId(
      'enroll-deeplink-input',
    ) as HTMLInputElement;
    const expectedDeepLink =
      'http://localhost:3001?enroll=' + encodeURIComponent('PLAINSECRET123');
    expect(deepLinkInput.value).toBe(expectedDeepLink);

    // The plaintext token appears exactly once across the whole rendered DOM.
    const occurrences = (document.body.innerHTML.match(/PLAINSECRET123/g) ?? [])
      .length;
    expect(occurrences).toBe(1);

    expect(toastSuccessMock).toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('hides the form + list for a non-owner/admin and never reaches the create API', async () => {
    setNonManager();
    const { getByTestId, queryByTestId, getByText } = render(
      <EnrollmentTokensPanel />,
    );

    // The owner-only badge + read-only note are shown.
    expect(getByText('Owner or admin')).toBeTruthy();
    expect(getByTestId('enrollment-readonly-note')).toBeTruthy();

    // The generate form/button is NOT rendered, so create is unreachable.
    expect(queryByTestId('enroll-generate-button')).toBeNull();
    expect(queryByTestId('enroll-label-input')).toBeNull();

    // A non-manager doesn't even fetch the list.
    expect(listEnrollmentTokensMock).not.toHaveBeenCalled();
    expect(createEnrollmentTokenMock).not.toHaveBeenCalled();
  });

  it('revoke calls the revoke API and removes the row', async () => {
    listEnrollmentTokensMock.mockResolvedValue([summary()]);
    revokeEnrollmentTokenMock.mockResolvedValue(undefined);

    const { getByTestId, queryByTestId } = render(<EnrollmentTokensPanel />);

    await waitFor(() => {
      expect(getByTestId('enroll-revoke-button')).toBeTruthy();
    });

    fireEvent.click(getByTestId('enroll-revoke-button'));

    await waitFor(() => {
      expect(revokeEnrollmentTokenMock).toHaveBeenCalledWith('tok-existing');
    });

    // The row is dropped from the list after a successful revoke.
    await waitFor(() => {
      expect(queryByTestId('enroll-row')).toBeNull();
    });
    expect(toastSuccessMock).toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });
});
