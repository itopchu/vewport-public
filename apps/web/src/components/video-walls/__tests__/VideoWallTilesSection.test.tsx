import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { VideoWallTile } from '@vewport/shared-types';

/**
 * RTL coverage for the wall detail page's tiles section (P7 cutover — the
 * structured counterpart to the editor's tile inspector):
 *
 *   1. Renders one row per tile with the live status badge, the stable slug,
 *      and the enabled switch state.
 *   2. Rename commits on blur as a `{ name }` PATCH; the enabled switch
 *      PATCHes `{ enabled }`.
 *   3. Remove asks for confirmation, then DELETEs through the tile mutation.
 *   4. The empty state renders when the wall has no tiles.
 *
 * The TanStack hooks are mocked (the query/mutation wiring is exercised by
 * the hooks themselves); the pair-code dialog is stubbed — it has its own
 * implementation shared with the editor inspector.
 */

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const CATALOG: Record<string, string> = {
  'videoWalls.detail.tilesTitle': 'Tiles ({count})',
  'videoWalls.detail.tilesEmpty':
    'No tiles on this video wall yet. Add one from the visual editor.',
  'videoWalls.detail.loading': 'Loading…',
  'videoWalls.detail.toast.tileUpdateFailed': 'Could not save tile: {error}',
  'videoWalls.editor.tiles.props.name': 'Name',
  'videoWalls.editor.tiles.props.slug': 'Slug',
  'videoWalls.editor.tiles.props.enabled': 'Enabled',
  'videoWalls.editor.tiles.props.showPairCode': 'Show pairing code',
  'videoWalls.editor.tiles.props.remove': 'Remove tile',
  'videoWalls.editor.tiles.props.removeConfirmTitle': 'Remove {name}?',
  'videoWalls.editor.tiles.props.removeConfirmBody':
    'The tile and its device pairing are deleted permanently.',
  'videoWalls.editor.tiles.props.toast.removed': '{name} removed from the wall.',
  'videoWalls.editor.tiles.props.toast.removeFailed':
    'Could not remove the tile: {error}',
  'videoWalls.editor.tiles.statuses.pairing': 'Awaiting pairing',
  'videoWalls.editor.tiles.statuses.online': 'Online',
  'videoWalls.editor.tiles.statuses.offline': 'Offline',
  'common.retry': 'Retry',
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

// The pair-code dialog is shared with the editor inspector and owns its own
// behaviour; here it only needs to mount inertly.
vi.mock('../TilePairCodeDialog', () => ({
  TilePairCodeDialog: (): null => null,
}));

// Auto-confirm destructive prompts so the remove path completes.
const confirmMock = vi.fn().mockResolvedValue(true);
vi.mock('@/components/shared/confirm-dialog', () => ({
  useConfirm: () => ({ confirm: confirmMock, confirmElement: null }),
}));

const useVideoWallTilesMock = vi.fn();
const updateMutateAsync = vi.fn();
const deleteMutateAsync = vi.fn();
vi.mock('@/hooks/useVideoWalls', () => ({
  useVideoWallTiles: (wallId: string) => useVideoWallTilesMock(wallId),
  useUpdateVideoWallTile: () => ({
    mutateAsync: updateMutateAsync,
    isPending: false,
  }),
  useDeleteVideoWallTile: () => ({
    mutateAsync: deleteMutateAsync,
    isPending: false,
  }),
}));

import { VideoWallTilesSection } from '../VideoWallTilesSection';

function tile(overrides: Partial<VideoWallTile> = {}): VideoWallTile {
  return {
    id: 'tile-1',
    videoWallId: 'wall-1',
    organizationId: 'org-1',
    name: 'North',
    slug: 'north-tile',
    aspectW: 16,
    aspectH: 9,
    resolutionW: 1920,
    resolutionH: 1080,
    orientation: 'landscape',
    viewport: { x: 0, y: 0, w: 1920, h: 1080 },
    physical: null,
    positionIndex: 0,
    status: 'online',
    enabled: true,
    lastSeenAt: '2026-07-04T12:00:00.000Z',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

function queryResult(tiles: VideoWallTile[]): unknown {
  return {
    data: tiles,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
}

describe('VideoWallTilesSection — per-tile rows on the wall detail page', () => {
  beforeEach(() => {
    useVideoWallTilesMock.mockReset();
    updateMutateAsync.mockReset().mockResolvedValue(tile());
    deleteMutateAsync.mockReset().mockResolvedValue(undefined);
    confirmMock.mockClear().mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders a row per tile with status badge, slug, and enabled state', () => {
    useVideoWallTilesMock.mockReturnValue(
      queryResult([
        tile(),
        tile({ id: 'tile-2', name: 'South', slug: 'south-tile', status: 'pairing', enabled: false }),
      ]),
    );

    const { getByTestId } = render(<VideoWallTilesSection wallId="wall-1" />);

    expect(useVideoWallTilesMock).toHaveBeenCalledWith('wall-1');
    expect(getByTestId('layout-detail-tile-tile-1-status').textContent).toBe('Online');
    expect(getByTestId('layout-detail-tile-tile-2-status').textContent).toBe(
      'Awaiting pairing',
    );
    expect(
      (getByTestId('layout-detail-tile-tile-1-slug') as HTMLInputElement).value,
    ).toBe('north-tile');
    expect(
      getByTestId('layout-detail-tile-tile-1-enabled').getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      getByTestId('layout-detail-tile-tile-2-enabled').getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('commits a rename on blur as a { name } PATCH', async () => {
    useVideoWallTilesMock.mockReturnValue(queryResult([tile()]));
    const { getByTestId } = render(<VideoWallTilesSection wallId="wall-1" />);

    const input = getByTestId('layout-detail-tile-tile-1-name');
    fireEvent.change(input, { target: { value: 'North wing' } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(updateMutateAsync).toHaveBeenCalledWith({
        tileId: 'tile-1',
        patch: { name: 'North wing' },
      });
    });
  });

  it('does not PATCH when the trimmed name is unchanged or empty', async () => {
    useVideoWallTilesMock.mockReturnValue(queryResult([tile()]));
    const { getByTestId } = render(<VideoWallTilesSection wallId="wall-1" />);

    const input = getByTestId('layout-detail-tile-tile-1-name');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);

    await waitFor(() => {
      // The buffer snaps back to the server name instead of PATCHing.
      expect((input as HTMLInputElement).value).toBe('North');
    });
    expect(updateMutateAsync).not.toHaveBeenCalled();
  });

  it('PATCHes { enabled } when the switch is toggled', async () => {
    useVideoWallTilesMock.mockReturnValue(queryResult([tile()]));
    const { getByTestId } = render(<VideoWallTilesSection wallId="wall-1" />);

    fireEvent.click(getByTestId('layout-detail-tile-tile-1-enabled'));

    await waitFor(() => {
      expect(updateMutateAsync).toHaveBeenCalledWith({
        tileId: 'tile-1',
        patch: { enabled: false },
      });
    });
  });

  it('removes a tile only after confirmation, via the DELETE mutation', async () => {
    useVideoWallTilesMock.mockReturnValue(queryResult([tile()]));
    const { getByTestId } = render(<VideoWallTilesSection wallId="wall-1" />);

    fireEvent.click(getByTestId('layout-detail-tile-tile-1-remove'));

    await waitFor(() => {
      expect(deleteMutateAsync).toHaveBeenCalledWith('tile-1');
    });
    expect(confirmMock).toHaveBeenCalledTimes(1);
  });

  it('never DELETEs when the confirmation is declined', async () => {
    confirmMock.mockResolvedValueOnce(false);
    useVideoWallTilesMock.mockReturnValue(queryResult([tile()]));
    const { getByTestId } = render(<VideoWallTilesSection wallId="wall-1" />);

    fireEvent.click(getByTestId('layout-detail-tile-tile-1-remove'));

    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalledTimes(1);
    });
    expect(deleteMutateAsync).not.toHaveBeenCalled();
  });

  it('renders the empty state when the wall has no tiles', () => {
    useVideoWallTilesMock.mockReturnValue(queryResult([]));
    const { getByTestId } = render(<VideoWallTilesSection wallId="wall-1" />);

    expect(getByTestId('layout-detail-tiles-empty')).toBeTruthy();
  });
});
