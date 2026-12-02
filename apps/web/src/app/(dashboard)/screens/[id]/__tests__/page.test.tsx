import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  ScreenOrientation,
  ScreenStatus,
  type Playlist,
  type Screen,
} from '@vewport/shared-types';
import { useNowPlayingLiveStore } from '@/stores/nowPlayingLiveStore';

/**
 * RTL coverage for the screen-detail OVERVIEW page.
 *
 * Scope narrowed by the settings split: Settings is no longer a tab on this
 * page but three sibling routes (`/settings{,/display,/advanced}`), each with
 * its own form. The ratio-radiogroup and force-fullscreen suites that used to
 * live here moved to `components/screens/__tests__/ScreenDisplaySettingsCard`,
 * and the dirty-fields gate to `…/ScreenGeneralSettingsCard`. Nothing was
 * dropped — the assertions moved to where the markup now renders.
 *
 * What remains is Overview's own wiring:
 *
 *   S1 — Content and Overview are ONE surface:
 *     1. The merged overview renders the immediate-save playlist select with
 *        no tab interaction at all.
 *     2. Changing the select calls `assignPlaylistToScreen` immediately.
 *     3. The express "Quick start" card shows FULL only while no playlist is
 *        assigned; once assigned it demotes to the compact button beside the
 *        select.
 *
 *   W3 — Now Playing playhead position + progress bar (incl. the FX3b
 *        clock-skew and stale-response regression guards).
 *
 * The screen now arrives from `[id]/layout.tsx` via context, so the detail
 * context is mocked rather than the query. Child components with their own
 * suites (snapshot, pairing card, claim prompt, …) are stubbed — this file
 * owns the page wiring only.
 */

/**
 * Only the keys Overview itself renders. The settings-form keys moved out with
 * their suites — leaving them here would imply this page still owns markup it
 * no longer has. The namespace stays `screens` with `detail.*` keys: the
 * lookup below falls back to the literal `ns.key` instead of throwing, so a
 * namespace drift produces plausible-looking wrong text rather than an error.
 */
const CATALOG: Record<string, string> = {
  'screens.detail.settings.content.assignPlaylistLabel': 'Playlist',
  'screens.detail.settings.content.assignPlaylistHint':
    'The paired player rotates through this playlist.',
  'screens.detail.settings.content.newPlaylistShortcut': 'New playlist',
  'screens.detail.settings.content.expressTitle': 'Quick start',
  'screens.detail.settings.content.expressButton': 'Put something on this screen',
  'screens.detail.settings.content.expressCompact':
    'Put a single design on this screen',
  'screens.detail.settings.field.playlist.optionNone': 'No playlist',
  'screens.detail.nowPlaying.pageLabel': 'Page {current} of {total}',
  'screens.detail.nowPlaying.pageCount': '{total} pages',
  'screens.detail.nowPlaying.progressLabel': 'Playback position',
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
  routerPush: vi.fn(),
  upsertScreen: vi.fn(),
  removeScreen: vi.fn(),
  assignPlaylistToScreen: vi.fn(),
  playlists: [] as Playlist[],
  setQueryData: vi.fn(),
  getNowPlaying: vi.fn(),
  openRegenerate: vi.fn(),
  refreshScreen: vi.fn(),
  onDelete: vi.fn(async () => undefined),
}));

// `usePathname` MUST be present even though this page never calls it directly:
// anything rendering a SectionNav (level-1 strip / level-2 rail) calls it, and an
// unmocked export resolves to `undefined` → `TypeError` at render, taking down
// every test in the file including the Now Playing ones that touch no nav at all.
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'screen-uuid-1' }),
  useRouter: () => ({ push: h.routerPush, replace: vi.fn() }),
  usePathname: () => '/screens/screen-uuid-1',
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.PropsWithChildren<{ href: string }>): JSX.Element => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: vi.fn(),
    // The express path seeds its new playlist into the cached list rather than
    // refetching it, so this page holds a real `setQueryData` call path.
    setQueryData: h.setQueryData,
  }),
}));

/**
 * The playlist dropdown reads the Playlists cluster's cached list hook, not a
 * local effect-fetch — that is what keeps an Overview ↔ Settings round trip
 * from refiring `GET /playlists`. Mocking the hook (rather than the API
 * module) is the seam that matches: it asserts this page consumes the CACHED
 * read, and a regression back to `listPlaylists()` would surface as an empty
 * dropdown here instead of passing silently.
 */
vi.mock('@/hooks/usePlaylists', () => ({
  playlistsKeys: {
    list: (orgId: string | null, filters: { pageSize?: number }) =>
      ['playlists', orgId, 'list', filters] as const,
  },
  usePlaylistsList: () => ({ data: h.playlists }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(
    selector: (s: {
      activeOrgId: string | null;
      organizations: Array<{ id: string; slug: string }>;
    }) => T,
  ): T =>
    selector({
      activeOrgId: 'org-1',
      organizations: [{ id: 'org-1', slug: 'acme' }],
    }),
}));

vi.mock('@/stores/screensStore', () => ({
  useScreensStore: {
    getState: () => ({ upsertScreen: h.upsertScreen, removeScreen: h.removeScreen }),
  },
}));

vi.mock('@/hooks/useScreenDiagnostics', () => ({
  useScreenDiagnostics: () => ({ diagnostics: [], loading: false, error: null }),
}));

/**
 * The screen fetch, the pairing modal and the delete arming all moved up to
 * `[id]/layout.tsx`. Mocking the context is the cleanest seam: it keeps this
 * file testing the Overview page alone, with no layout, no query and no nav.
 */
vi.mock('@/components/screens/ScreenDetailProvider', () => ({
  useScreenDetail: () => ({
    screen: h.screen,
    orgSlug: 'acme',
    refreshScreen: h.refreshScreen,
    openRegenerate: h.openRegenerate,
    onDelete: h.onDelete,
    deleteArmed: false,
    deleting: false,
  }),
}));

vi.mock('@/lib/api-client', () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock('@/lib/screens-api', () => ({
  getScreen: vi.fn(async () => h.screen),
  getNowPlaying: (...args: unknown[]) => h.getNowPlaying(...args),
}));

vi.mock('@/lib/playlists-api', () => ({
  assignPlaylistToScreen: (...args: unknown[]) => h.assignPlaylistToScreen(...args),
  createPlaylist: vi.fn(),
  addPlaylistItem: vi.fn(),
}));

vi.mock('@/lib/designs-api', () => ({
  listDesigns: vi.fn(async () => ({ data: [] })),
  isSystemDesign: () => false,
}));

// Child components with their own suites → light stubs.
vi.mock('@/components/screens/ScreenLiveSnapshot', () => ({
  ScreenLiveSnapshot: (): JSX.Element => <div data-testid="stub-live-snapshot" />,
}));
vi.mock('@/components/screens/PairingAccessCard', () => ({
  PairingAccessCard: (): JSX.Element => <div data-testid="stub-pairing-access" />,
}));
vi.mock('@/components/screens/ScreenClaimDevicePrompt', () => ({
  ScreenClaimDevicePrompt: (): JSX.Element => <div data-testid="stub-claim-prompt" />,
}));
vi.mock('@/components/screens/RecentIssuesPanel', () => ({
  RecentIssuesPanel: (): null => null,
}));
vi.mock('@/components/screens/RecordScreenButton', () => ({
  RecordScreenButton: (): JSX.Element => <div data-testid="stub-record" />,
}));
vi.mock('@/components/screens/StatusBadge', () => ({
  StatusBadge: (): JSX.Element => <span data-testid="stub-status" />,
}));
vi.mock('@/components/shared/HelpHint', () => ({
  HelpHint: ({ testId }: { testId?: string }): JSX.Element => (
    <span data-testid={testId} />
  ),
}));
vi.mock('@/components/screens/useFormatRelativeTime', () => ({
  useFormatRelativeTime: () => (): string => 'just now',
}));

import ScreenOverviewPage from '../page';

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

const PLAYLISTS = [
  { id: 'pl-1', name: 'Morning loop' },
  { id: 'pl-2', name: 'Afternoon loop' },
] as unknown as Playlist[];

describe('ScreenOverviewPage — merged Overview surface (S1)', () => {
  beforeEach(() => {
    h.screen = screenFixture();
    h.routerPush.mockClear();
    h.upsertScreen.mockClear();
    h.assignPlaylistToScreen
      .mockReset()
      .mockImplementation(async (_id: string, playlistId: string | null) =>
        screenFixture({ currentPlaylistId: playlistId }),
      );
    h.playlists = PLAYLISTS;
    h.setQueryData.mockReset();
    h.getNowPlaying.mockReset().mockResolvedValue({
      source: 'playlist',
      playlistId: 'pl-1',
      playlistName: 'Morning loop',
      totalItems: 0,
      currentItemIndex: null,
      currentCompositionId: null,
      currentCompositionName: null,
      activeScheduleId: null,
      activeScheduleName: null,
      playhead: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the merged Overview page with the playlist select', async () => {
    const view = render(<ScreenOverviewPage />);

    // The section nav moved to `[id]/layout.tsx`, so there are no `role=tab`
    // elements to assert here any more — the nav has its own suite
    // (`ScreenDetailNav.test.tsx`). What matters on this page is that the
    // merged content surface renders with no tab interaction at all.
    expect(view.queryAllByRole('tab')).toHaveLength(0);
    expect(view.getByTestId('screen-overview-tab')).toBeTruthy();
    const select = (await view.findByTestId('screen-playlist-select')) as HTMLSelectElement;
    expect(select.value).toBe('pl-1');

    // The 'New playlist' shortcut survived the merge, beside the select.
    expect(view.getByTestId('screen-new-playlist-shortcut')).toBeTruthy();
    // The claim prompt slot renders directly on the merged tab.
    expect(view.getByTestId('stub-claim-prompt')).toBeTruthy();
  });

  it('assigns a playlist immediately on select change', async () => {
    const view = render(<ScreenOverviewPage />);
    const select = (await view.findByTestId('screen-playlist-select')) as HTMLSelectElement;

    fireEvent.change(select, { target: { value: 'pl-2' } });

    await waitFor(() => {
      expect(h.assignPlaylistToScreen).toHaveBeenCalledWith('screen-uuid-1', 'pl-2');
    });
    await waitFor(() => {
      expect(h.upsertScreen).toHaveBeenCalledWith(
        expect.objectContaining({ currentPlaylistId: 'pl-2' }),
      );
    });
  });

  it('demotes the express card to the compact button when a playlist is assigned', async () => {
    const view = render(<ScreenOverviewPage />);
    await view.findByTestId('screen-playlist-select');

    // Assigned → compact secondary button beside the select, no full card.
    expect(view.getByTestId('screen-express-compact')).toBeTruthy();
    expect(view.queryByTestId('screen-express-card')).toBeNull();
    expect(view.queryByTestId('screen-express-button')).toBeNull();
  });

  it('shows the FULL express card only in the no-playlist empty state', async () => {
    h.screen = screenFixture({ currentPlaylistId: null });
    const view = render(<ScreenOverviewPage />);
    await view.findByTestId('screen-playlist-select');

    expect(view.getByTestId('screen-express-card')).toBeTruthy();
    expect(view.getByTestId('screen-express-button')).toBeTruthy();
    expect(view.queryByTestId('screen-express-compact')).toBeNull();
  });
});

describe('ScreenOverviewPage — Now Playing playhead position + progress (W3)', () => {
  const NOW = new Date('2026-07-16T12:00:00.000Z');

  /** Full ScreenNowPlaying fixture — page 2 of 5, 0:43 into a 2:00 item. */
  function nowPlayingFixture(
    playhead: {
      itemIndex: number;
      positionSec: number;
      durationSec: number | null;
      reportedAt: string;
    } | null,
  ): Record<string, unknown> {
    return {
      source: 'playlist',
      playlistId: 'pl-1',
      playlistName: 'Morning loop',
      totalItems: 5,
      currentItemIndex: 1,
      currentCompositionId: 'comp-2',
      currentCompositionName: 'Menu',
      advanceAt: null,
      emergencyOverrideUrl: null,
      activeScheduleId: null,
      activeScheduleName: null,
      playhead,
    };
  }

  beforeEach(() => {
    // Freeze ONLY Date (not setTimeout/setInterval) so RTL's async utils
    // keep working on real timers while the card's Date.now()-based
    // freshness gate and extrapolation stay deterministic.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.screen = screenFixture();
    h.playlists = PLAYLISTS;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders position text and a progress bar for a FRESH playhead', async () => {
    h.getNowPlaying.mockReset().mockResolvedValue(
      nowPlayingFixture({
        itemIndex: 1,
        positionSec: 43,
        durationSec: 120,
        reportedAt: NOW.toISOString(),
      }),
    );
    const view = render(<ScreenOverviewPage />);

    const page = await view.findByTestId('now-playing-page');
    expect(page.textContent).toBe('Page 2 of 5 · 0:43 / 2:00');

    const bar = view.getByTestId('now-playing-progress');
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('120');
    expect(bar.getAttribute('aria-valuenow')).toBe('43');
    expect(bar.getAttribute('aria-label')).toBe('Playback position');
  });

  it('keeps the bar when the server clock is skewed (reportedAt 10min off, response fresh)', async () => {
    // FX3b regression: freshness is gated on the poll's browser-clock
    // receipt time, NEVER on Date.parse(reportedAt) — a dashboard clock
    // 10 minutes ahead of the server must not hide the progress UI.
    h.getNowPlaying.mockReset().mockResolvedValue(
      nowPlayingFixture({
        itemIndex: 1,
        positionSec: 43,
        durationSec: 120,
        reportedAt: new Date(NOW.getTime() - 600_000).toISOString(),
      }),
    );
    const view = render(<ScreenOverviewPage />);

    const page = await view.findByTestId('now-playing-page');
    expect(page.textContent).toBe('Page 2 of 5 · 0:43 / 2:00');

    const bar = view.getByTestId('now-playing-progress');
    expect(bar.getAttribute('aria-valuenow')).toBe('43');
  });

  it('suppresses position + bar once the RESPONSE goes stale (wedged poll, 65s re-gate)', async () => {
    // First poll succeeds; every re-poll wedges (never resolves) so the
    // receipt timestamp cannot refresh. Jumping the (faked) Date 120s
    // ahead models a background-throttled tab: the next real 1s
    // extrapolation tick re-evaluates the gate and drops the bar.
    h.getNowPlaying
      .mockReset()
      .mockResolvedValueOnce(
        nowPlayingFixture({
          itemIndex: 1,
          positionSec: 43,
          durationSec: 120,
          reportedAt: NOW.toISOString(),
        }),
      )
      .mockImplementation(() => new Promise(() => undefined));
    const view = render(<ScreenOverviewPage />);

    // Fresh on arrival — bar present.
    await view.findByTestId('now-playing-progress');

    vi.setSystemTime(new Date(NOW.getTime() + 120_000));

    await waitFor(
      () => {
        expect(view.queryByTestId('now-playing-progress')).toBeNull();
      },
      { timeout: 4_000 },
    );
    // Exactly today's fallback rendering: page label only, no suffix.
    expect(view.getByTestId('now-playing-page').textContent).toBe('Page 2 of 5');
  });

  it('renders the plain page label with NO bar when playhead is null', async () => {
    h.getNowPlaying.mockReset().mockResolvedValue(nowPlayingFixture(null));
    const view = render(<ScreenOverviewPage />);

    const page = await view.findByTestId('now-playing-page');
    expect(page.textContent).toBe('Page 2 of 5');
    expect(view.queryByTestId('now-playing-progress')).toBeNull();
  });

  it('shows the position WITHOUT a bar for an unbounded (null-duration) hold', async () => {
    h.getNowPlaying.mockReset().mockResolvedValue(
      nowPlayingFixture({
        itemIndex: 1,
        positionSec: 43,
        durationSec: null,
        reportedAt: NOW.toISOString(),
      }),
    );
    const view = render(<ScreenOverviewPage />);

    const page = await view.findByTestId('now-playing-page');
    expect(page.textContent).toBe('Page 2 of 5 · 0:43');
    expect(view.queryByTestId('now-playing-progress')).toBeNull();
  });
});

describe('ScreenOverviewPage — live socket integration (PERFORMANCE_PLAN 4.1 web)', () => {
  const NOW = new Date('2026-07-16T12:00:00.000Z');

  /** Same shape as the W3 suite's fixture, duplicated locally to keep this
   *  describe block self-contained. */
  function nowPlayingFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      source: 'playlist',
      playlistId: 'pl-1',
      playlistName: 'Morning loop',
      totalItems: 5,
      currentItemIndex: 1,
      currentCompositionId: 'comp-2',
      currentCompositionName: 'Menu',
      advanceAt: null,
      emergencyOverrideUrl: null,
      activeScheduleId: null,
      activeScheduleName: null,
      playhead: null,
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.screen = screenFixture();
    h.playlists = PLAYLISTS;
    useNowPlayingLiveStore.setState({
      activeScreenId: null,
      patch: null,
      lastItemId: null,
      refetchNonce: 0,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (document as unknown as { hidden?: boolean }).hidden;
  });

  it('patches the playhead live via screen:now-playing without waiting for a poll tick', async () => {
    h.getNowPlaying.mockReset().mockResolvedValue(nowPlayingFixture());
    const view = render(<ScreenOverviewPage />);
    await view.findByTestId('now-playing-page');
    // The poll's own playhead is null — no bar yet.
    expect(view.queryByTestId('now-playing-progress')).toBeNull();

    act(() => {
      useNowPlayingLiveStore.getState().applyNowPlaying({
        screenId: 'screen-uuid-1',
        playhead: { itemId: 'item-x', positionSeconds: 50, durationSeconds: 120 },
        itemChanged: false,
        at: NOW.toISOString(),
      });
    });

    await waitFor(() => {
      expect(view.getByTestId('now-playing-page').textContent).toBe(
        'Page 2 of 5 · 0:50 / 2:00',
      );
    });
    expect(view.getByTestId('now-playing-progress')).toBeTruthy();
  });

  it('ignores a live patch for a screen that is not the mounted one (active-only)', async () => {
    h.getNowPlaying.mockReset().mockResolvedValue(nowPlayingFixture());
    const view = render(<ScreenOverviewPage />);
    await view.findByTestId('now-playing-page');

    act(() => {
      useNowPlayingLiveStore.getState().applyNowPlaying({
        screenId: 'some-other-screen',
        playhead: { itemId: 'item-x', positionSeconds: 50, durationSeconds: 120 },
        itemChanged: false,
        at: NOW.toISOString(),
      });
    });

    expect(view.getByTestId('now-playing-page').textContent).toBe('Page 2 of 5');
    expect(view.queryByTestId('now-playing-progress')).toBeNull();
  });

  it('itemChanged triggers an active-only refetch of the full now-playing payload', async () => {
    h.getNowPlaying
      .mockReset()
      .mockResolvedValueOnce(nowPlayingFixture())
      .mockResolvedValue(nowPlayingFixture({ currentCompositionName: 'Updated Menu' }));

    const view = render(<ScreenOverviewPage />);
    await view.findByTestId('now-playing-headline');
    expect(view.getByTestId('now-playing-headline').textContent).toBe('Menu');

    act(() => {
      useNowPlayingLiveStore.getState().applyNowPlaying({
        screenId: 'screen-uuid-1',
        playhead: { itemId: 'item-y', positionSeconds: 0, durationSeconds: 30 },
        itemChanged: true,
        at: NOW.toISOString(),
      });
    });

    await waitFor(() => {
      expect(view.getByTestId('now-playing-headline').textContent).toBe('Updated Menu');
    });
    expect(h.getNowPlaying).toHaveBeenCalledTimes(2);
  });

  it('shows the staleness chip once neither channel has updated in over 65s', async () => {
    h.getNowPlaying
      .mockReset()
      .mockResolvedValueOnce(nowPlayingFixture())
      .mockImplementation(() => new Promise(() => undefined));

    const view = render(<ScreenOverviewPage />);
    await view.findByTestId('now-playing-page');
    expect(view.queryByTestId('now-playing-stale-chip')).toBeNull();

    vi.setSystemTime(new Date(NOW.getTime() + 70_000));

    await waitFor(
      () => {
        expect(view.getByTestId('now-playing-stale-chip')).toBeTruthy();
      },
      { timeout: 4_000 },
    );
  });

  it('pauses the poll while the tab is hidden and resumes with an immediate refetch on visibilitychange', async () => {
    h.getNowPlaying.mockReset().mockResolvedValue(nowPlayingFixture());
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
    const setIntervalSpy = vi.spyOn(window, 'setInterval');

    const view = render(<ScreenOverviewPage />);
    await view.findByTestId('now-playing-page');
    const callsBeforeHide = h.getNowPlaying.mock.calls.length;
    setIntervalSpy.mockClear();

    // Tab goes to the background — the poll must stop.
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(clearIntervalSpy).toHaveBeenCalled();

    // Tab comes back — immediate refetch + a fresh interval.
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() => {
      expect(h.getNowPlaying.mock.calls.length).toBeGreaterThan(callsBeforeHide);
    });
    expect(setIntervalSpy).toHaveBeenCalled();
  });
});
