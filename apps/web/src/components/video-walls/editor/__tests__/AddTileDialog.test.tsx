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
import type { VideoWall, VideoWallTile } from '@vewport/shared-types';
import type { VideoWallTileSource } from '../video-wall-data-adapter';

/**
 * RTL coverage for the tile-native "Add tile" flow. Verifies the
 * contract-critical paths of {@link AddTileDialog}:
 *
 *   1. NAME + PRESET RATIO — submit POSTs exactly `{ name, aspectW, aspectH }`
 *      through the injected tile source (the "add tile asks only for a name +
 *      ratio" contract), registers the returned server row in the editor
 *      store, and SELECTS it on the canvas.
 *   2. CUSTOM RATIO — picking "custom" unlocks the W:H integers, which are
 *      forwarded verbatim.
 *   3. VALIDATION — an empty name blocks the POST and surfaces the error.
 *
 * External deps (next-intl, sonner) are stubbed before import. The tile
 * source is injected per-test (the editor threads the tenant client or the
 * admin-scoped implementation the same way). The Zustand editor store is
 * real and seeded per-test.
 */

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// Catalog of the exact shipped EN strings the dialog reads.
const CATALOG: Record<string, string> = {
  'videoWalls.editor.tiles.addDialog.title': 'Add a tile',
  'videoWalls.editor.tiles.addDialog.description':
    'A tile only needs a name and an aspect ratio.',
  'videoWalls.editor.tiles.addDialog.fields.nameLabel': 'Name',
  'videoWalls.editor.tiles.addDialog.fields.namePlaceholder': 'Tile {n}',
  'videoWalls.editor.tiles.addDialog.fields.aspectLabel': 'Aspect ratio',
  'videoWalls.editor.tiles.addDialog.fields.customW': 'Ratio width',
  'videoWalls.editor.tiles.addDialog.fields.customH': 'Ratio height',
  'videoWalls.editor.tiles.addDialog.fields.aspectHint':
    'The ratio locks the tile frame on the canvas.',
  'videoWalls.editor.tiles.addDialog.submit': 'Add tile',
  'videoWalls.editor.tiles.addDialog.submitting': 'Adding…',
  'videoWalls.editor.tiles.addDialog.errors.nameRequired':
    'Give the tile a name.',
  'videoWalls.editor.tiles.addDialog.errors.nameMax':
    'The name can be at most 120 characters.',
  'videoWalls.editor.tiles.addDialog.errors.aspectRange':
    'Both ratio numbers must be whole numbers between 1 and 10000.',
  'videoWalls.editor.tiles.addDialog.toast.created': '{name} added to the wall.',
  'videoWalls.editor.tiles.addDialog.toast.createFailed':
    'Could not add the tile: {error}',
  'videoWalls.editor.tiles.presets.landscape': '16:9 — landscape',
  'videoWalls.editor.tiles.presets.portrait': '9:16 — portrait',
  'videoWalls.editor.tiles.presets.fourThree': '4:3 — classic',
  'videoWalls.editor.tiles.presets.square': '1:1 — square',
  'videoWalls.editor.tiles.presets.custom': 'Custom ratio',
  'common.cancel': 'Cancel',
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

import { AddTileDialog } from '../AddTileDialog';
import { notify } from '@/lib/notify';
import { useVideoWallEditorStore } from '@/stores/videoWallEditorStore';

const toastSuccessMock = notify.success as unknown as Mock;

function wall(): VideoWall {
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
    createdById: 'user-1',
    lastEditedById: 'user-1',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  } satisfies VideoWall;
}

function serverTile(overrides: Partial<VideoWallTile> = {}): VideoWallTile {
  return {
    id: 'tile-new',
    videoWallId: 'wall-1',
    organizationId: 'org-1',
    name: 'North',
    slug: 'north',
    aspectW: 16,
    aspectH: 9,
    resolutionW: 1920,
    resolutionH: 1080,
    orientation: 'landscape',
    viewport: { x: 0, y: 0, w: 1920, h: 1080 },
    physical: null,
    positionIndex: 0,
    status: 'pairing',
    enabled: true,
    lastSeenAt: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A tile source whose non-create members explode if touched. */
function tileSourceWith(createTile: Mock): VideoWallTileSource {
  return {
    createTile: createTile as unknown as VideoWallTileSource['createTile'],
    listTiles: vi.fn().mockRejectedValue(new Error('not under test')),
    updateTile: vi.fn().mockRejectedValue(new Error('not under test')),
    deleteTile: vi.fn().mockRejectedValue(new Error('not under test')),
  };
}

describe('AddTileDialog — name + ratio create flow', () => {
  let createTileMock: Mock;

  beforeEach(() => {
    createTileMock = vi.fn();
    toastSuccessMock.mockReset();
    useVideoWallEditorStore.getState().reset();
    useVideoWallEditorStore.getState().setVideoWall(wall());
  });

  afterEach(() => {
    cleanup();
  });

  it('POSTs name + preset ratio, registers the returned row, and selects it', async () => {
    createTileMock.mockResolvedValue(serverTile());

    const onOpenChange = vi.fn();
    const { getByTestId } = render(
      <AddTileDialog
        open
        onOpenChange={onOpenChange}
        tileSource={tileSourceWith(createTileMock)}
      />,
    );

    fireEvent.change(getByTestId('layout-editor-add-tile-name'), {
      target: { value: 'North' },
    });
    fireEvent.click(getByTestId('layout-editor-add-tile-submit'));

    await waitFor(() => {
      expect(createTileMock).toHaveBeenCalledTimes(1);
    });
    expect(createTileMock).toHaveBeenCalledWith('wall-1', {
      name: 'North',
      aspectW: 16,
      aspectH: 9,
    });

    // The server row landed in the store AND is the active selection, so the
    // fresh frame is highlighted on the canvas the moment the dialog closes.
    const state = useVideoWallEditorStore.getState();
    expect(state.tiles['tile-new']?.name).toBe('North');
    expect(state.selection).toEqual({ kind: 'tile', id: 'tile-new' });
    // Fresh server row — nothing dirty to save yet.
    expect(state.dirtyTileIds.size).toBe(0);
    expect(toastSuccessMock).toHaveBeenCalledWith('North added to the wall.');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('forwards a custom W:H ratio verbatim', async () => {
    createTileMock.mockResolvedValue(serverTile({ aspectW: 32, aspectH: 9 }));

    const { getByTestId } = render(
      <AddTileDialog
        open
        onOpenChange={vi.fn()}
        tileSource={tileSourceWith(createTileMock)}
      />,
    );

    fireEvent.change(getByTestId('layout-editor-add-tile-name'), {
      target: { value: 'Ultra-wide' },
    });
    fireEvent.change(getByTestId('layout-editor-add-tile-aspect'), {
      target: { value: 'custom' },
    });
    fireEvent.change(getByTestId('layout-editor-add-tile-aspect-w'), {
      target: { value: '32' },
    });
    fireEvent.change(getByTestId('layout-editor-add-tile-aspect-h'), {
      target: { value: '9' },
    });
    fireEvent.click(getByTestId('layout-editor-add-tile-submit'));

    await waitFor(() => {
      expect(createTileMock).toHaveBeenCalledWith('wall-1', {
        name: 'Ultra-wide',
        aspectW: 32,
        aspectH: 9,
      });
    });
  });

  it('blocks submit and shows the validation error when the name is empty', () => {
    const { getByTestId } = render(
      <AddTileDialog
        open
        onOpenChange={vi.fn()}
        tileSource={tileSourceWith(createTileMock)}
      />,
    );

    fireEvent.click(getByTestId('layout-editor-add-tile-submit'));

    expect(createTileMock).not.toHaveBeenCalled();
    expect(getByTestId('layout-editor-add-tile-error').textContent).toBe(
      'Give the tile a name.',
    );
  });
});
