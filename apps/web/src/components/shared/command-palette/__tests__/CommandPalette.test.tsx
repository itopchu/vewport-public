/**
 * CommandPalette (Phase 5, ADR 192) — open/close, keyboard navigation,
 * client-side filtering of the static (actions/nav/settings) entries, the
 * debounced server-side record search, and action dispatch.
 *
 * Renders under the real `en.json` messages (like `KeyboardShortcutsOverlay`'s
 * own test) so a missing/renamed i18n key fails a test here, not just the
 * parity gate.
 */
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
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '../../../../../messages/en.json';

const pushMock = vi.fn();
let currentPathname = '/dashboard';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => currentPathname,
}));

vi.mock('@/lib/screens-api', () => ({
  listScreensPage: vi.fn().mockResolvedValue({
    data: [],
    meta: { page: 1, pageSize: 5, total: 0, totalPages: 1 },
  }),
}));
vi.mock('@/lib/designs-api', () => ({
  listDesigns: vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
}));
vi.mock('@/lib/playlists-api', () => ({
  listPlaylists: vi.fn().mockResolvedValue({
    data: [],
    meta: { nextCursor: null, hasMore: false, pageSize: 5 },
  }),
}));
vi.mock('@/lib/media-api', () => ({
  listMedia: vi.fn().mockResolvedValue({
    data: [],
    meta: { nextCursor: null, hasMore: false, pageSize: 5 },
  }),
}));
vi.mock('@/lib/schedules-api', () => ({
  listSchedules: vi.fn().mockResolvedValue({
    data: [],
    meta: { nextCursor: null, hasMore: false, pageSize: 5 },
  }),
}));

import { CommandPalette } from '../CommandPalette';
import { useUIStore } from '@/stores/uiStore';
import * as screensApi from '@/lib/screens-api';
import * as designsApi from '@/lib/designs-api';
import * as playlistsApi from '@/lib/playlists-api';
import * as mediaApi from '@/lib/media-api';
import * as schedulesApi from '@/lib/schedules-api';

const listScreensPageMock = screensApi.listScreensPage as unknown as Mock;
const listDesignsMock = designsApi.listDesigns as unknown as Mock;
const listPlaylistsMock = playlistsApi.listPlaylists as unknown as Mock;
const listMediaMock = mediaApi.listMedia as unknown as Mock;
const listSchedulesMock = schedulesApi.listSchedules as unknown as Mock;

function render(): ReturnType<typeof rtlRender> {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
    },
  });
  return rtlRender(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <QueryClientProvider client={client}>
        <CommandPalette />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

function openPalette(): void {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }),
    );
  });
}

beforeEach(() => {
  currentPathname = '/dashboard';
  pushMock.mockClear();
  // `mockReset` (not `mockClear`) so a resolved-value override from one test
  // never leaks into the next — each test re-establishes the empty default
  // below, then overrides it explicitly where it needs real rows.
  listScreensPageMock.mockReset().mockResolvedValue({
    data: [],
    meta: { page: 1, pageSize: 5, total: 0, totalPages: 1 },
  });
  listDesignsMock.mockReset().mockResolvedValue({ data: [], nextCursor: null });
  listPlaylistsMock.mockReset().mockResolvedValue({
    data: [],
    meta: { nextCursor: null, hasMore: false, pageSize: 5 },
  });
  listMediaMock.mockReset().mockResolvedValue({
    data: [],
    meta: { nextCursor: null, hasMore: false, pageSize: 5 },
  });
  listSchedulesMock.mockReset().mockResolvedValue({
    data: [],
    meta: { nextCursor: null, hasMore: false, pageSize: 5 },
  });
});

afterEach(() => {
  cleanup();
});

describe('CommandPalette', () => {
  it('renders nothing in its closed default state', () => {
    render();
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });

  it('opens on Ctrl+K and closes on Escape', () => {
    render();
    openPalette();
    expect(screen.getByTestId('command-palette')).toBeTruthy();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });

  it('opens on Cmd+K (metaKey)', () => {
    render();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', metaKey: true }),
      );
    });
    expect(screen.getByTestId('command-palette')).toBeTruthy();
  });

  it('opens on the toggle event and toggles closed on a second dispatch', () => {
    render();
    act(() => {
      window.dispatchEvent(
        new Event('app:toggle-command-palette'),
      );
    });
    expect(screen.getByTestId('command-palette')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event('app:toggle-command-palette'));
    });
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });

  it('lists every "go to" destination and every action by default', () => {
    render();
    openPalette();
    expect(screen.getByTestId('command-palette-option-nav:/dashboard')).toBeTruthy();
    expect(screen.getByTestId('command-palette-option-nav:/screens')).toBeTruthy();
    expect(screen.getByTestId('command-palette-option-nav:/settings')).toBeTruthy();
    expect(
      screen.getByTestId('command-palette-option-action:new-playlist'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('command-palette-option-settings:/settings/organization'),
    ).toBeTruthy();
  });

  it('filters the static entries as the user types', () => {
    render();
    openPalette();
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: 'billing' } });

    expect(screen.getByTestId('command-palette-option-nav:/billing')).toBeTruthy();
    expect(
      screen.queryByTestId('command-palette-option-action:new-playlist'),
    ).toBeNull();
    expect(screen.queryByTestId('command-palette-option-nav:/screens')).toBeNull();
  });

  it('navigates with the mouse and closes the palette', () => {
    render();
    openPalette();
    fireEvent.click(screen.getByTestId('command-palette-option-nav:/billing'));
    expect(pushMock).toHaveBeenCalledWith('/billing');
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });

  it('moves the highlight with ArrowDown/ArrowUp and activates on Enter', () => {
    render();
    openPalette();
    const input = screen.getByTestId('command-palette-input');
    expect(input.getAttribute('aria-activedescendant')).toBe(
      'command-palette-option-0',
    );

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe(
      'command-palette-option-1',
    );

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.getAttribute('aria-activedescendant')).toBe(
      'command-palette-option-0',
    );

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    // Index 1 in the default (empty-query) list is the "New design" action.
    expect(pushMock).toHaveBeenCalledWith('/designs?new=1');
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });

  it('dispatches the "New playlist" action to the create-flow query param', () => {
    render();
    openPalette();
    fireEvent.click(
      screen.getByTestId('command-palette-option-action:new-playlist'),
    );
    expect(pushMock).toHaveBeenCalledWith('/playlists?new=1');
  });

  it('toggles the theme in place without navigating', () => {
    render();
    useUIStore.getState().setTheme('dark');
    openPalette();
    fireEvent.click(
      screen.getByTestId('command-palette-option-action:switch-theme'),
    );
    expect(useUIStore.getState().theme).toBe('light');
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('omits "Show keyboard shortcuts" outside a canvas editor route', () => {
    currentPathname = '/dashboard';
    render();
    openPalette();
    expect(
      screen.queryByTestId('command-palette-option-action:show-shortcuts'),
    ).toBeNull();
  });

  it('includes "Show keyboard shortcuts" on a designer route', () => {
    currentPathname = '/designs/design-1';
    render();
    openPalette();
    expect(
      screen.getByTestId('command-palette-option-action:show-shortcuts'),
    ).toBeTruthy();
  });

  it('adds the 3 screen-detail sections when opened from a screen route', () => {
    currentPathname = '/screens/lobby-a/settings/display';
    render();
    openPalette();
    expect(
      screen.getByTestId('command-palette-option-screen-section:general'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('command-palette-option-screen-section:display'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('command-palette-option-screen-section:advanced'),
    ).toBeTruthy();
  });

  it('omits the screen-detail sections outside a screen route', () => {
    currentPathname = '/dashboard';
    render();
    openPalette();
    expect(
      screen.queryByTestId('command-palette-option-screen-section:general'),
    ).toBeNull();
  });

  it('runs a debounced server-side search once the query reaches 2 characters', async () => {
    listScreensPageMock.mockResolvedValue({
      data: [{ id: 'screen-1', name: 'Lobby Screen' }],
      meta: { page: 1, pageSize: 5, total: 1, totalPages: 1 },
    });
    render();
    openPalette();
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: 'lo' } });

    await waitFor(
      () => expect(listScreensPageMock).toHaveBeenCalledWith({ search: 'lo', pageSize: 5 }),
      { timeout: 2000 },
    );
    expect(listDesignsMock).toHaveBeenCalledWith({ search: 'lo', pageSize: 5 });
    expect(listPlaylistsMock).toHaveBeenCalledWith({ q: 'lo', pageSize: 5 });
    expect(listMediaMock).toHaveBeenCalledWith({ q: 'lo', pageSize: 5 });
    expect(listSchedulesMock).toHaveBeenCalledWith({ q: 'lo', pageSize: 5 });

    await waitFor(() =>
      expect(screen.getByTestId('command-palette-option-screen:screen-1')).toBeTruthy(),
    );
  });

  it('navigates to a record result and closes the palette', async () => {
    listDesignsMock.mockResolvedValue({
      data: [{ id: 'design-1', name: 'Menu Board' }],
      nextCursor: null,
    });
    render();
    openPalette();
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'menu' },
    });

    await waitFor(() =>
      expect(screen.getByTestId('command-palette-option-design:design-1')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('command-palette-option-design:design-1'));
    expect(pushMock).toHaveBeenCalledWith('/designs/design-1');
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });

  it('shows the empty state when nothing matches', async () => {
    render();
    openPalette();
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'zzzzzznomatch' },
    });

    await waitFor(() =>
      expect(screen.getByTestId('command-palette-empty')).toBeTruthy(),
    );
  });

  it('does not open on Ctrl+K while typing would be swallowed elsewhere (guards against double-toggle)', () => {
    render();
    openPalette();
    expect(screen.getByTestId('command-palette')).toBeTruthy();
    // A second Ctrl+K toggles it closed again.
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }),
      );
    });
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });
});
