import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ScreenOrientation, ScreenStatus, type Screen } from '@vewport/shared-types';

/**
 * RTL coverage for the URL-slug card — `/screens/<slug>/settings/advanced`.
 *
 * The centrepiece is the address-bar rewrite. Before the settings split the
 * rename handler hardcoded `replaceState(null, '', '/screens/' + slug)`, which
 * was correct only because there was exactly one screen-detail URL. Now the
 * operator renames while standing on `/settings/advanced`, and that literal
 * would silently teleport the address bar to Overview while the UI stayed on
 * Advanced — a reload would then land them on the wrong page, with the other
 * sub-pages' unsaved state gone. `rewriteScreenSlugInUrl` is NOT mocked here:
 * the real implementation runs so the assertion guards real behaviour.
 */

const CATALOG: Record<string, string> = {
  'screens.detail.settings.sections.url': 'URL slug',
  'screens.detail.settings.field.slug.label': 'URL slug',
  'screens.detail.settings.field.slug.hint': 'Used in the player URL for this screen.',
  'screens.detail.settings.field.slug.changeWarning':
    'Changing the slug breaks any player URL that was already shared.',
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

import { ScreenSlugSettingsCard } from '../ScreenSlugSettingsCard';

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'screen-uuid-1',
    organizationId: 'org-uuid-1',
    name: 'Lobby Screen',
    slug: 'lobby-old',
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

function slugInput(view: ReturnType<typeof render>): HTMLInputElement {
  return view.getByLabelText(/^URL slug/) as HTMLInputElement;
}

function submit(view: ReturnType<typeof render>): void {
  fireEvent.submit(
    (view.getByRole('button', { name: 'Save changes' }).closest('form')) as HTMLFormElement,
  );
}

describe('ScreenSlugSettingsCard', () => {
  beforeEach(() => {
    h.screen = screenFixture();
    h.upsertScreen.mockClear();
    h.updateScreen.mockReset().mockImplementation(async () => screenFixture({ slug: 'lobby-new' }));
    // Put jsdom on the real Advanced sub-route. Driving the URL through the
    // History API (rather than stubbing `location`) means the helper under test
    // reads a genuine `window.location.pathname`.
    window.history.replaceState(null, '', '/screens/lobby-old/settings/advanced');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('strips illegal characters from the slug input as the operator types', () => {
    const view = render(<ScreenSlugSettingsCard />);
    const input = slugInput(view);

    fireEvent.change(input, { target: { value: 'Lobby A@1' } });

    // Capitals lowercased, space and "@" dropped. The structural rules (no
    // leading/trailing dash, no "--") stay with the zod resolver on submit.
    expect(input.value).toBe('lobbya1');
  });

  it('reveals the change warning only once the slug is dirty', () => {
    const view = render(<ScreenSlugSettingsCard />);
    expect(view.queryByTestId('slug-change-warning')).toBeNull();

    fireEvent.change(slugInput(view), { target: { value: 'lobby-new' } });

    expect(view.getByTestId('slug-change-warning')).toBeTruthy();
  });

  it('saves the slug and nothing else', async () => {
    const view = render(<ScreenSlugSettingsCard />);
    fireEvent.change(slugInput(view), { target: { value: 'lobby-new' } });
    submit(view);

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', { slug: 'lobby-new' });
    });
    expect(h.updateScreen).toHaveBeenCalledTimes(1);
  });

  it('REGRESSION: the rename rewrite PRESERVES the /settings/advanced sub-route', async () => {
    const replaceState = vi.spyOn(window.history, 'replaceState');
    const view = render(<ScreenSlugSettingsCard />);

    fireEvent.change(slugInput(view), { target: { value: 'lobby-new' } });
    submit(view);

    await waitFor(() => {
      expect(replaceState).toHaveBeenCalled();
    });
    // The whole point: only the identifier segment moves. A bare
    // '/screens/lobby-new' here is the bug this test exists to catch.
    expect(replaceState).toHaveBeenCalledWith(
      null,
      '',
      '/screens/lobby-new/settings/advanced',
    );
  });

  it('does not touch the address bar when the returned slug is unchanged', async () => {
    // Server normalised the value back to what it already was — rewriting
    // would push an identical URL for no reason.
    h.updateScreen.mockReset().mockImplementation(async () => screenFixture({ slug: 'lobby-old' }));
    const view = render(<ScreenSlugSettingsCard />);

    fireEvent.change(slugInput(view), { target: { value: 'lobby-newer' } });
    const replaceState = vi.spyOn(window.history, 'replaceState');
    submit(view);

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalled();
    });
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('skips the request entirely when nothing was touched', async () => {
    const view = render(<ScreenSlugSettingsCard />);
    // Force a submit without dirtying the field — the guard must short-circuit
    // rather than PATCH the slug back to its own value.
    submit(view);

    await waitFor(() => {
      expect(h.updateScreen).not.toHaveBeenCalled();
    });
  });

  it('REGRESSION: a heartbeat patch mid-edit does not discard the typed slug', () => {
    const view = render(<ScreenSlugSettingsCard />);
    fireEvent.change(slugInput(view), { target: { value: 'lobby-renamed' } });

    // What `patchStatus` does on every `screen:status` socket event: a brand new
    // screen object whose owned fields are untouched. This card re-seeded on
    // object identity, so a paired player's heartbeat reverted the half-typed
    // slug AND drove `isDirty` false — which also disarmed the shell's
    // unsaved-changes guard, so the next click left with no prompt at all.
    h.screen = screenFixture({
      status: ScreenStatus.OFFLINE,
      lastSeenAt: '2026-07-05T12:00:30.000Z',
    });
    view.rerender(<ScreenSlugSettingsCard />);

    expect(slugInput(view).value).toBe('lobby-renamed');
    const save = view.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
  });

  it('takes a REMOTE slug change while the field is untouched', () => {
    const view = render(<ScreenSlugSettingsCard />);

    // Narrow deps must not go so narrow that a genuine server-side re-slug
    // (another admin, or our own rename via General) never reaches the field.
    h.screen = screenFixture({ slug: 'lobby-remote' });
    view.rerender(<ScreenSlugSettingsCard />);

    expect(slugInput(view).value).toBe('lobby-remote');
  });
});
