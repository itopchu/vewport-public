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
 * RTL coverage for the org-level schedule-gap "Default content" settings card
 * (ADR 184, web half). Mirrors the harness in `PairingSettingsCard.test.tsx`:
 * every dep is `vi.mock`ed before the component import, then the card renders
 * against a mutable auth-store fixture.
 *
 * Covered:
 *   1. OWNER sees the picker with a "None" option + each playlist, current
 *      default preselected.
 *   2. Selecting a playlist PATCHes `{ defaultContentPlaylistId: <id> }`.
 *   3. Selecting "None" PATCHes `{ defaultContentPlaylistId: null }`.
 *   4. Non-owner sees the "owner only" badge AND a disabled select.
 *   5. No playlists → the select is disabled and the empty hint shows.
 */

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

const getCurrentOrganizationMock = vi.fn();
const updateOrganizationMock = vi.fn();
vi.mock('@/lib/organizations-api', () => ({
  getCurrentOrganization: () => getCurrentOrganizationMock(),
  updateOrganization: (payload: unknown) => updateOrganizationMock(payload),
}));

interface MockPlaylist {
  id: string;
  name: string;
}
const playlistsFixture: { data: MockPlaylist[]; isLoading: boolean } = {
  data: [
    { id: 'pl-2', name: 'Beta loop' },
    { id: 'pl-1', name: 'Alpha loop' },
  ],
  isLoading: false,
};
vi.mock('@/hooks/usePlaylists', () => ({
  usePlaylistsList: () => playlistsFixture,
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

const CATALOG: Record<string, string> = {
  'settings.defaultContent.title': 'Default content',
  'settings.defaultContent.description': 'What a screen shows in a gap.',
  'settings.defaultContent.ownerOnlyBadge': 'Owner only',
  'settings.defaultContent.loading': 'Loading…',
  'settings.defaultContent.loadError': "Couldn't load: {message}",
  'settings.defaultContent.label': 'Fallback playlist',
  'settings.defaultContent.hint': 'Played on a screen in a true gap.',
  'settings.defaultContent.none': 'None — leave blank',
  'settings.defaultContent.empty': 'Create a playlist first.',
  'settings.defaultContent.saving': 'Saving…',
  'settings.defaultContent.toastSet': 'Default set to “{name}”.',
  'settings.defaultContent.toastCleared': 'Default cleared.',
  'settings.defaultContent.toastFailed': "Couldn't update: {message}",
};
vi.mock('next-intl', () => {
  // Memoized PER NAMESPACE, matching the real `useTranslations`. A fresh arrow
  // per call makes `t` a new identity each render, which makes any
  // correctly-memoized consumer keyed on `t` (e.g. `useErrorMessage`) churn
  // and any effect depending on it re-run without end.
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
import { DefaultContentCard } from '../DefaultContentCard';
// eslint-disable-next-line import/first
import { notify } from '@/lib/notify';

const toastSuccessMock = notify.success as unknown as Mock;

beforeEach(() => {
  mockAuthState.organizations = [{ id: 'org-1', role: OrgRole.OWNER }];
  playlistsFixture.data = [
    { id: 'pl-2', name: 'Beta loop' },
    { id: 'pl-1', name: 'Alpha loop' },
  ];
  playlistsFixture.isLoading = false;
  getCurrentOrganizationMock.mockReset();
  updateOrganizationMock.mockReset();
  toastSuccessMock.mockReset();
  getCurrentOrganizationMock.mockResolvedValue({ defaultContentPlaylistId: null });
  updateOrganizationMock.mockImplementation((p: { defaultContentPlaylistId?: string | null }) =>
    Promise.resolve({ defaultContentPlaylistId: p.defaultContentPlaylistId ?? null }),
  );
});

afterEach(() => cleanup());

function getSelect(container: HTMLElement): HTMLSelectElement {
  return container.querySelector(
    '[data-testid="default-content-select"]',
  ) as HTMLSelectElement;
}

describe('DefaultContentCard', () => {
  it('renders the picker with None + each playlist and preselects the current default', async () => {
    getCurrentOrganizationMock.mockResolvedValue({ defaultContentPlaylistId: 'pl-1' });
    const { container } = render(<DefaultContentCard />);

    await waitFor(() => expect(getSelect(container)).toBeTruthy());
    const select = getSelect(container);
    const values = Array.from(select.options).map((o) => o.value);
    // Empty (None) + both playlists.
    expect(values).toEqual(['', 'pl-1', 'pl-2']); // sorted by name: Alpha, Beta
    expect(select.value).toBe('pl-1');
    expect(select.disabled).toBe(false);
  });

  it('PATCHes the chosen playlist id when the owner selects one', async () => {
    const { container } = render(<DefaultContentCard />);
    await waitFor(() => expect(getSelect(container)).toBeTruthy());

    fireEvent.change(getSelect(container), { target: { value: 'pl-2' } });

    await waitFor(() =>
      expect(updateOrganizationMock).toHaveBeenCalledWith({
        defaultContentPlaylistId: 'pl-2',
      }),
    );
    expect(toastSuccessMock).toHaveBeenCalled();
  });

  it('PATCHes null when the owner selects None (clear)', async () => {
    getCurrentOrganizationMock.mockResolvedValue({ defaultContentPlaylistId: 'pl-1' });
    const { container } = render(<DefaultContentCard />);
    await waitFor(() => expect(getSelect(container).value).toBe('pl-1'));

    fireEvent.change(getSelect(container), { target: { value: '' } });

    await waitFor(() =>
      expect(updateOrganizationMock).toHaveBeenCalledWith({
        defaultContentPlaylistId: null,
      }),
    );
  });

  it('disables the control and shows the owner-only badge for a non-owner', async () => {
    mockAuthState.organizations = [{ id: 'org-1', role: OrgRole.EDITOR }];
    const { container, getByText } = render(<DefaultContentCard />);

    await waitFor(() => expect(getSelect(container)).toBeTruthy());
    expect(getSelect(container).disabled).toBe(true);
    expect(getByText('Owner only')).toBeTruthy();
    expect(updateOrganizationMock).not.toHaveBeenCalled();
  });

  it('disables the picker and shows the empty hint when the org has no playlists', async () => {
    playlistsFixture.data = [];
    const { container, getByText } = render(<DefaultContentCard />);

    await waitFor(() => expect(getSelect(container)).toBeTruthy());
    expect(getSelect(container).disabled).toBe(true);
    expect(getByText('Create a playlist first.')).toBeTruthy();
  });
});
