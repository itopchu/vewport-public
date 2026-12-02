import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ScreenOrientation, ScreenStatus, type Screen } from '@vewport/shared-types';

/**
 * RTL coverage for the General settings card — `/screens/<slug>/settings`.
 *
 * This card is backed by TWO endpoints (`updateScreen` for the screen row,
 * `assignGroup` for group membership), so the dirty-fields gate has to hold in
 * both directions: renaming must not re-assign a group, and re-grouping must
 * not re-PATCH a name. The pre-split form carried all eight settings fields at
 * once, which is exactly the class of accidental write these tests pin down.
 */

const CATALOG: Record<string, string> = {
  'screens.detail.settings.sections.identity': 'Identity',
  'screens.detail.settings.sections.group': 'Group',
  'screens.detail.settings.field.name.label': 'Name',
  'screens.detail.settings.field.site.label': 'Site',
  'screens.detail.settings.field.site.hint': 'Which location this screen belongs to.',
  'screens.detail.settings.field.group.label': 'Group',
  'screens.detail.settings.field.group.hint': 'Groups let you target many screens at once.',
  'screens.detail.settings.field.group.optionNone': 'No group',
  'screens.detail.action.saveChanges': 'Save changes',
  'screens.detail.action.saving': 'Saving…',
  'screens.detail.toast.settingsSaved': 'Settings saved',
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
  assignGroup: vi.fn(),
  toastSuccess: vi.fn(),
  kioskEnabled: false,
  sites: [] as Array<{ id: string; name: string }>,
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: (...a: unknown[]) => h.toastSuccess(...a), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@/stores/screensStore', () => ({
  useScreensStore: { getState: () => ({ upsertScreen: h.upsertScreen }) },
  useGroupsList: () => [
    { id: 'grp-1', name: 'Lobby' },
    { id: 'grp-2', name: 'Cafeteria' },
  ],
}));

vi.mock('@/lib/screens-api', () => ({
  updateScreen: (...args: unknown[]) => h.updateScreen(...args),
  assignGroup: (...args: unknown[]) => h.assignGroup(...args),
}));

vi.mock('@/hooks/useSites', () => ({
  useSitesQuery: () => ({ data: h.sites }),
}));

// `env` reads process.env at module load, so the flag is mocked rather than
// set — the site picker is kiosk-gated surface area and the kiosk system is
// dark in production today.
vi.mock('@/lib/env', () => ({
  env: {
    get kioskEnabled(): boolean {
      return h.kioskEnabled;
    },
  },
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

import { ScreenGeneralSettingsCard } from '../ScreenGeneralSettingsCard';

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

function submit(view: ReturnType<typeof render>): void {
  fireEvent.submit(
    (view.getByRole('button', { name: 'Save changes' }).closest('form')) as HTMLFormElement,
  );
}

describe('ScreenGeneralSettingsCard', () => {
  beforeEach(() => {
    h.screen = screenFixture();
    h.kioskEnabled = false;
    h.sites = [];
    h.upsertScreen.mockClear();
    h.toastSuccess.mockClear();
    h.updateScreen.mockReset().mockImplementation(async () => screenFixture({ name: 'Lobby renamed' }));
    h.assignGroup.mockReset().mockImplementation(async () => screenFixture({ currentGroupId: 'grp-2' }));
  });

  afterEach(() => {
    cleanup();
  });

  it('Save is disabled until the form is dirty', () => {
    const view = render(<ScreenGeneralSettingsCard />);
    const save = view.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it('a name-only edit PATCHes the name and never touches the group endpoint', async () => {
    const view = render(<ScreenGeneralSettingsCard />);

    // The Name field is required, so its label renders as "Name*".
    fireEvent.change(view.getByLabelText(/^Name/), { target: { value: 'Lobby renamed' } });
    submit(view);

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', { name: 'Lobby renamed' });
    });
    expect(h.assignGroup).not.toHaveBeenCalled();
  });

  it('a group-only change calls assignGroup and never PATCHes the screen row', async () => {
    const view = render(<ScreenGeneralSettingsCard />);

    fireEvent.change(view.getByLabelText('Group'), { target: { value: 'grp-2' } });
    submit(view);

    await waitFor(() => {
      expect(h.assignGroup).toHaveBeenCalledWith('screen-uuid-1', 'grp-2');
    });
    expect(h.updateScreen).not.toHaveBeenCalled();
  });

  it('clearing the group sends null, not the empty-string select value', async () => {
    h.screen = screenFixture({ currentGroupId: 'grp-1' });
    const view = render(<ScreenGeneralSettingsCard />);

    fireEvent.change(view.getByLabelText('Group'), { target: { value: '' } });
    submit(view);

    await waitFor(() => {
      expect(h.assignGroup).toHaveBeenCalledWith('screen-uuid-1', null);
    });
  });

  it('both dirty → both endpoints fire, with ONE success toast', async () => {
    const view = render(<ScreenGeneralSettingsCard />);

    fireEvent.change(view.getByLabelText(/^Name/), { target: { value: 'Lobby renamed' } });
    fireEvent.change(view.getByLabelText('Group'), { target: { value: 'grp-2' } });
    submit(view);

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', { name: 'Lobby renamed' });
    });
    await waitFor(() => {
      expect(h.assignGroup).toHaveBeenCalledWith('screen-uuid-1', 'grp-2');
    });
    // One save, one confirmation — not one toast per endpoint.
    expect(h.toastSuccess).toHaveBeenCalledTimes(1);
    expect(h.toastSuccess).toHaveBeenCalledWith('Settings saved');
  });

  it('hides the site picker while kiosk is dark, and shows it with >1 site', () => {
    const view = render(<ScreenGeneralSettingsCard />);
    expect(view.queryByTestId('screen-site-select')).toBeNull();
    cleanup();

    // A single site is not a choice — the picker only earns its space at 2+.
    h.kioskEnabled = true;
    h.sites = [{ id: 'site-1', name: 'HQ' }];
    const single = render(<ScreenGeneralSettingsCard />);
    expect(single.queryByTestId('screen-site-select')).toBeNull();
    cleanup();

    h.sites = [
      { id: 'site-1', name: 'HQ' },
      { id: 'site-2', name: 'Warehouse' },
    ];
    const many = render(<ScreenGeneralSettingsCard />);
    expect(many.getByTestId('screen-site-select')).toBeTruthy();
  });

  it('REGRESSION: a rename follows the server-regenerated slug in the address bar', async () => {
    // The API regenerates the slug from the new name on EVERY rename that does
    // not also carry an explicit slug (screens.service `regenerateSlug`) — and
    // this card, which owns no slug field, can only ever send `{ name }`. So the
    // rewrite must key off the RESPONSE, not off a dirty slug field. Without it
    // the operator's next reload / shared link 404s on a screen that exists.
    h.updateScreen
      .mockReset()
      .mockImplementation(async () =>
        screenFixture({ name: 'Reception TV', slug: 'reception-tv-x9k2' }),
      );
    window.history.replaceState(null, '', '/screens/lobby-screen-a7k3/settings');
    const replaceState = vi.spyOn(window.history, 'replaceState');

    const view = render(<ScreenGeneralSettingsCard />);
    fireEvent.change(view.getByLabelText(/^Name/), { target: { value: 'Reception TV' } });
    submit(view);

    await waitFor(() => {
      expect(replaceState).toHaveBeenCalled();
    });
    // Identifier segment swapped, `/settings` sub-route preserved.
    expect(replaceState).toHaveBeenCalledWith(null, '', '/screens/reception-tv-x9k2/settings');
    replaceState.mockRestore();
  });

  it('publishes to the store ONCE, after both endpoints have settled', async () => {
    const view = render(<ScreenGeneralSettingsCard />);
    fireEvent.change(view.getByLabelText(/^Name/), { target: { value: 'Lobby renamed' } });
    fireEvent.change(view.getByLabelText('Group'), { target: { value: 'grp-2' } });
    submit(view);

    await waitFor(() => {
      expect(h.assignGroup).toHaveBeenCalled();
    });
    // An interim upsert between the two calls hands the card a new `screen`
    // object, which re-runs the re-seed effect while assignGroup is still in
    // flight — the mechanism behind the lost-group-selection bug below.
    expect(h.upsertScreen).toHaveBeenCalledTimes(1);
  });

  it('REGRESSION: a failed group assign keeps the selection and leaves Save retryable', async () => {
    h.assignGroup.mockReset().mockRejectedValue(new Error('group was deleted'));
    const view = render(<ScreenGeneralSettingsCard />);

    fireEvent.change(view.getByLabelText(/^Name/), { target: { value: 'Lobby renamed' } });
    fireEvent.change(view.getByLabelText('Group'), { target: { value: 'grp-2' } });
    submit(view);

    await waitFor(() => {
      expect(h.assignGroup).toHaveBeenCalled();
    });

    // Close the loop the mocked store would otherwise break: in the app the
    // publish lands in zustand and comes straight back through the provider as a
    // NEW screen object, which is what re-runs the re-seed effect. Without this
    // rerender the test cannot tell a `keepDirtyValues` re-seed from a plain one.
    h.screen = h.upsertScreen.mock.calls[0]?.[0] as Screen;
    view.rerender(<ScreenGeneralSettingsCard />);

    // The name half committed; the group half did not. The operator must be
    // able to retry the half that failed without re-picking the group.
    const group = view.getByLabelText('Group') as HTMLSelectElement;
    await waitFor(() => {
      expect(group.value).toBe('grp-2');
    });
    const save = view.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
  });

  it('REGRESSION: a heartbeat patch mid-edit does not discard typed input', async () => {
    const view = render(<ScreenGeneralSettingsCard />);
    const name = view.getByLabelText(/^Name/) as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Reception TV' } });

    // What `patchStatus` does on every `screen:status` socket event: a brand new
    // screen object whose owned fields are untouched. Re-seeding on object
    // identity would wipe the half-typed name and grey Save back out.
    h.screen = screenFixture({
      status: ScreenStatus.OFFLINE,
      lastSeenAt: '2026-07-05T12:00:30.000Z',
    });
    view.rerender(<ScreenGeneralSettingsCard />);

    expect((view.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Reception TV');
    const save = view.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
  });
});
