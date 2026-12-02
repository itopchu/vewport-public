import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { VideoWall } from '@vewport/shared-types';

/**
 * RTL coverage for the Video Walls list page's view system (V1):
 *
 *   1. The `CollectionToolbar` renders with the section-scoped
 *      Details/Icons `ViewModeToggle` and the name search box.
 *   2. Icons mode renders the card grid; Details mode renders the
 *      `VideoWallRow` list; the toggle drives `useViewMode` with the
 *      'video-walls' section key.
 *   3. Client-side search filters the loaded set and swaps the count
 *      line for the filtered variant; no match shows `empty.noMatch`.
 *
 * The card/row internals are stubbed — they have their own tests
 * (`VideoWallRow.test.tsx`); this file owns the page wiring only.
 */

const CATALOG: Record<string, string> = {
  'videoWalls.page.title': 'Video Walls',
  'videoWalls.page.description': 'desc',
  'videoWalls.actions.new': 'New video wall',
  'videoWalls.toolbar.searchPlaceholder': 'Search by name…',
  'videoWalls.toolbar.searchAriaLabel': 'Search video walls',
  'videoWalls.count': '{count} video walls',
  'videoWalls.countFiltered': '{visible} of {total} video walls',
  'videoWalls.empty.title': 'No video walls yet',
  'videoWalls.empty.description': 'empty-desc',
  'videoWalls.empty.noMatch': 'No video walls match your search.',
  'common.retry': 'Retry',
  'common.loading': 'Loading…',
  'common.loadMore': 'Load more',
};

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const raw = CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
      if (!vars) return raw;
      return raw.replace(/\{(\w+)\}/g, (_m, name: string) =>
        vars[name] !== undefined ? String(vars[name]) : '',
      );
    },
  useLocale: (): string => 'en',
}));

// The page only pulls `useQueryClient` for cache invalidation.
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: { activeOrgId: string | null }) => T): T =>
    selector({ activeOrgId: 'org-1' }),
}));

// Controllable view mode — the real hook is a thin uiStore selector with
// its own persistence concerns; here we only assert the page honours the
// mode and reports toggles with the 'video-walls' section key.
let viewModeValue: 'icons' | 'details' = 'icons';
const setViewModeMock = vi.fn();
vi.mock('@/hooks/useViewMode', () => ({
  useViewMode: (section: string, fallback: string) => ({
    viewMode: viewModeValue,
    setViewMode: (mode: 'icons' | 'details') => setViewModeMock(section, mode, fallback),
    hydrated: true,
  }),
}));

const useVideoWallsInfiniteListMock = vi.fn();
vi.mock('@/hooks/useVideoWalls', () => ({
  useVideoWallsInfiniteList: () => useVideoWallsInfiniteListMock(),
  videoWallsKeys: { all: (orgId: string | null) => ['video-walls', orgId] },
}));

// Card/row internals are exercised by their own suites — stub to markers.
vi.mock('@/components/video-walls/VideoWallCard', () => ({
  VideoWallCard: ({ layout }: { layout: VideoWall }): JSX.Element => (
    <div data-testid="stub-card">{layout.name}</div>
  ),
}));
vi.mock('@/components/video-walls/VideoWallRow', () => ({
  VideoWallRow: ({ layout }: { layout: VideoWall }): JSX.Element => (
    <div data-testid="stub-row">{layout.name}</div>
  ),
}));
vi.mock('@/components/video-walls/CreateVideoWallDialog', () => ({
  CreateVideoWallDialog: (): null => null,
}));

import VideoWallsPage from '../page';

function wall(overrides: Partial<VideoWall> = {}): VideoWall {
  return {
    id: 'wall-1',
    organizationId: 'org-1',
    name: 'Lobby wall',
    virtualW: 1920,
    virtualH: 1080,
    zones: [],
    elements: [],
    tileCount: 0,
    thumbnailUrl: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-03T00:00:00.000Z',
    createdById: null,
    lastEditedById: null,
    ...overrides,
  };
}

function listResult(walls: VideoWall[]): unknown {
  return {
    data: { pages: [{ data: walls }] },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
  };
}

const WALLS = [wall(), wall({ id: 'wall-2', name: 'Atrium wall' })];

describe('VideoWallsPage — toolbar, view toggle, search', () => {
  beforeEach(() => {
    viewModeValue = 'icons';
    setViewModeMock.mockClear();
    useVideoWallsInfiniteListMock.mockReset().mockReturnValue(listResult(WALLS));
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the CollectionToolbar with search and the section view toggle', () => {
    const { getByTestId } = render(<VideoWallsPage />);

    expect(getByTestId('layouts-search')).toBeTruthy();
    expect(getByTestId('view-mode-video-walls-icons')).toBeTruthy();
    expect(getByTestId('view-mode-video-walls-details')).toBeTruthy();
    expect(getByTestId('layouts-grid')).toBeTruthy();
    expect(getByTestId('layouts-count').textContent).toBe('2 video walls');
  });

  it('reports a toggle to details under the video-walls section key', () => {
    const { getByTestId } = render(<VideoWallsPage />);

    fireEvent.click(getByTestId('view-mode-video-walls-details'));
    expect(setViewModeMock).toHaveBeenCalledWith('video-walls', 'details', 'icons');
  });

  it('renders the row list in details mode', () => {
    viewModeValue = 'details';
    const { getByTestId, getAllByTestId, queryByTestId } = render(
      <VideoWallsPage />,
    );

    expect(getByTestId('layouts-list')).toBeTruthy();
    expect(getAllByTestId('stub-row')).toHaveLength(2);
    expect(queryByTestId('layouts-grid')).toBeNull();
  });

  it('filters client-side and shows the filtered count / no-match state', () => {
    const { getByTestId, getAllByTestId, getByText } = render(
      <VideoWallsPage />,
    );

    const search = getByTestId('layouts-search');
    fireEvent.change(search, { target: { value: 'atrium' } });
    expect(getAllByTestId('stub-card')).toHaveLength(1);
    expect(getByTestId('layouts-count').textContent).toBe(
      '1 of 2 video walls',
    );

    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(getByText('No video walls match your search.')).toBeTruthy();
  });
});
