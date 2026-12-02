import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import {
  CompositionStatus,
  TransitionType,
  type Composition,
  type Playlist,
  type PlaylistWithItems,
} from '@vewport/shared-types';
import { PlaylistCard } from '../PlaylistCard';

// next-intl: echo "<ns>.<key>" so the card renders without a message catalog.
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const base = `${ns}.${key}`;
      if (!vars) return base;
      return `${base}(${Object.values(vars).map(String).join(',')})`;
    },
  useLocale: (): string => 'en',
}));

// next/link → plain anchor for the jsdom render (project pattern).
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@/components/screens/useFormatRelativeTime', () => ({
  useFormatRelativeTime: () => (iso: string) => 'rel:' + iso,
}));

// The mini-preview is unit-tested on its own; here we pin that the card
// resolves the FIRST item's composition lazily and hands it over statically.
vi.mock('@/components/compositions/CompositionMiniPreview', () => ({
  CompositionMiniPreview: ({
    composition,
  }: {
    composition: Pick<Composition, 'id'>;
  }) => <div data-testid="mini-preview" data-composition-id={composition.id} />,
}));

const api = vi.hoisted(() => ({
  getPlaylist: vi.fn(),
  getComposition: vi.fn(),
}));
vi.mock('@/lib/playlists-api', () => ({ getPlaylist: api.getPlaylist }));
vi.mock('@/lib/compositions-api', () => ({ getComposition: api.getComposition }));

/** IntersectionObserver stub that reports "visible" immediately on observe. */
class ImmediateIO {
  private readonly cb: IntersectionObserverCallback;
  constructor(cb: IntersectionObserverCallback) {
    this.cb = cb;
  }
  observe(): void {
    this.cb(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  disconnect(): void {}
  unobserve(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

function makePlaylist(overrides: Partial<Playlist> = {}): Playlist {
  return {
    id: 'pl-' + Math.random().toString(36).slice(2),
    organizationId: 'org-1',
    name: 'Lobby loop',
    description: null,
    defaults: {
      itemDurationSeconds: 10,
      transition: { type: TransitionType.FADE, durationMs: 400 },
    },
    itemCount: 2,
    totalDurationSeconds: 20,
    isSample: false,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
    ...overrides,
  };
}

function makeComposition(id: string): Composition {
  return {
    id,
    organizationId: 'org-1',
    name: 'Comp ' + id,
    description: null,
    canvasW: 1920,
    canvasH: 1080,
    backgroundColor: null,
    placements: [],
    audioTrack: null,
    thumbnailUrl: null,
    status: CompositionStatus.DRAFT,
    currentVersion: 1,
    isAuto: false,
    createdById: null,
    lastEditedById: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  };
}

function withItems(
  playlist: Playlist,
  items: Array<{ position: number; compositionId: string | null }>,
): PlaylistWithItems {
  return {
    ...playlist,
    items: items.map((it, i) => ({
      id: 'item-' + i,
      playlistId: playlist.id,
      compositionId: it.compositionId,
      position: it.position,
      durationSecondsOverride: null,
      transitionOverride: null,
      advance: null,
      createdAt: playlist.createdAt,
      updatedAt: playlist.updatedAt,
    })),
  };
}

describe('PlaylistCard — lazy first-item preview', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', ImmediateIO);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('fetches the playlist lazily and statically renders the FIRST item (lowest position)', async () => {
    const playlist = makePlaylist();
    api.getPlaylist.mockResolvedValue(
      withItems(playlist, [
        { position: 1, compositionId: 'comp-second' },
        { position: 0, compositionId: 'comp-first' },
      ]),
    );
    api.getComposition.mockImplementation((id: string) =>
      Promise.resolve(makeComposition(id)),
    );

    render(
      <PlaylistCard playlist={playlist} lengthLabel="20s" onDelete={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mini-preview')).toBeDefined();
    });
    expect(api.getPlaylist).toHaveBeenCalledTimes(1);
    expect(api.getPlaylist).toHaveBeenCalledWith(playlist.id);
    // Position order wins, not array order.
    expect(api.getComposition).toHaveBeenCalledTimes(1);
    expect(api.getComposition).toHaveBeenCalledWith('comp-first');
    expect(
      screen.getByTestId('mini-preview').getAttribute('data-composition-id'),
    ).toBe('comp-first');
  });

  it('dedupes across cards: same playlist@updatedAt resolves through one cached fetch', async () => {
    const playlist = makePlaylist();
    api.getPlaylist.mockResolvedValue(
      withItems(playlist, [{ position: 0, compositionId: 'comp-x' }]),
    );
    api.getComposition.mockImplementation((id: string) =>
      Promise.resolve(makeComposition(id)),
    );

    render(
      <>
        <PlaylistCard playlist={playlist} lengthLabel="20s" onDelete={vi.fn()} />
        <PlaylistCard playlist={playlist} lengthLabel="20s" onDelete={vi.fn()} />
      </>,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId('mini-preview')).toHaveLength(2);
    });
    expect(api.getPlaylist).toHaveBeenCalledTimes(1);
    expect(api.getComposition).toHaveBeenCalledTimes(1);
  });

  it('empty playlists keep the glyph and never fetch', async () => {
    const playlist = makePlaylist({ itemCount: 0 });

    render(
      <PlaylistCard playlist={playlist} lengthLabel="0s" onDelete={vi.fn()} />,
    );

    // The preview host renders the glyph, no mini-preview, no requests.
    expect(screen.getByTestId('playlist-card-preview')).toBeDefined();
    expect(screen.queryByTestId('mini-preview')).toBeNull();
    await Promise.resolve();
    expect(api.getPlaylist).not.toHaveBeenCalled();
    expect(api.getComposition).not.toHaveBeenCalled();
  });
});
