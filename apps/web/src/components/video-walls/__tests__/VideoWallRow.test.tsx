import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { VideoWall } from '@vewport/shared-types';

/**
 * RTL coverage for the Details-mode `VideoWallRow` (V1 view-toggle work):
 *
 *   1. Renders the summary columns — name, virtualW×virtualH, zone count,
 *      tile count, relative updated time — and the stretched link to the
 *      wall detail route with its aria label.
 *   2. The shared `VideoWallActionsMenu` is mounted: the kebab opens the
 *      menu, and the Delete item carries the destructive (status-error)
 *      styling.
 *   3. Delete asks for confirmation, then calls the walls API and reports
 *      back through `onDeleted`; Rename opens the inline dialog.
 *
 * The menu is the SAME component the Icons-view card mounts (Rule 14), so
 * these behaviours are covered once here for both consumers.
 */

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const CATALOG: Record<string, string> = {
  'videoWalls.row.openAria': 'Open {name}',
  'videoWalls.row.updatedShort': 'upd {time}',
  'videoWalls.card.zoneCount': '{count} zones',
  'videoWalls.card.tileCount': '{count} tiles',
  'videoWalls.card.menuAria': 'Actions for {name}',
  'videoWalls.card.rename': 'Rename',
  'videoWalls.card.delete': 'Delete',
  'videoWalls.card.renameTitle': 'Rename video wall',
  'videoWalls.card.renamePlaceholder': 'Video wall name',
  'videoWalls.card.deleteTitle': 'Delete video wall',
  'videoWalls.card.deleteBody': 'Delete video wall "{name}"? This cannot be undone.',
  'videoWalls.card.deleteSuccess': 'Video wall "{name}" deleted.',
  'videoWalls.card.deleteFailure': 'Failed to delete video wall: {error}',
  'common.cancel': 'Cancel',
  'common.save': 'Save',
  'common.saving': 'Saving…',
  'common.delete': 'Delete',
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

vi.mock('@/components/screens/useFormatRelativeTime', () => ({
  useFormatRelativeTime: () => (): string => '2d ago',
}));

const confirmMock = vi.fn().mockResolvedValue(true);
vi.mock('@/components/shared/confirm-dialog', () => ({
  useConfirm: () => ({ confirm: confirmMock, confirmElement: null }),
}));

const deleteVideoWallMock = vi.fn();
const updateVideoWallMock = vi.fn();
vi.mock('@/lib/video-walls-api', () => ({
  deleteVideoWall: (id: string) => deleteVideoWallMock(id),
  updateVideoWall: (id: string, body: { name: string }) =>
    updateVideoWallMock(id, body),
}));

import { VideoWallRow } from '../VideoWallRow';

function wall(overrides: Partial<VideoWall> = {}): VideoWall {
  return {
    id: 'wall-1',
    organizationId: 'org-1',
    name: 'Lobby wall',
    virtualW: 1440,
    virtualH: 1080,
    zones: [],
    elements: [],
    tileCount: 3,
    thumbnailUrl: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-03T00:00:00.000Z',
    createdById: 'user-1',
    lastEditedById: 'user-1',
    ...overrides,
  };
}

describe('VideoWallRow — Details-mode summary row', () => {
  beforeEach(() => {
    deleteVideoWallMock.mockReset().mockResolvedValue(undefined);
    updateVideoWallMock.mockReset();
    confirmMock.mockClear().mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders name, dimensions, zone/tile counts, updated time, and the detail link', () => {
    const { getByTestId, getAllByText, getByText } = render(
      <VideoWallRow layout={wall()} onDeleted={vi.fn()} onUpdated={vi.fn()} />,
    );

    const row = getByTestId('layout-row');
    expect(row.getAttribute('data-layout-id')).toBe('wall-1');
    expect(getByText('Lobby wall')).toBeTruthy();
    // Dimensions render in both the sm+ column and the mobile meta line.
    expect(getAllByText('1440×1080').length).toBeGreaterThan(0);
    expect(getAllByText('0 zones').length).toBeGreaterThan(0);
    expect(getAllByText('3 tiles').length).toBeGreaterThan(0);
    expect(getByText('2d ago')).toBeTruthy();

    const link = getByTestId('layout-row-link-wall-1');
    expect(link.getAttribute('href')).toBe('/video-walls/wall-1');
    expect(link.getAttribute('aria-label')).toBe('Open Lobby wall');
  });

  it('opens the shared actions menu with a destructive-styled Delete item', () => {
    const { getByTestId } = render(
      <VideoWallRow layout={wall()} onDeleted={vi.fn()} onUpdated={vi.fn()} />,
    );

    fireEvent.click(getByTestId('layout-card-menu-button'));
    const deleteItem = getByTestId('layout-card-delete');
    // Destructive actions are red: the item must carry the status-error
    // token pair, same as every other collection kebab.
    expect(deleteItem.className).toContain('text-status-error');
  });

  it('deletes through confirm → API → onDeleted', async () => {
    const onDeleted = vi.fn();
    const { getByTestId } = render(
      <VideoWallRow layout={wall()} onDeleted={onDeleted} onUpdated={vi.fn()} />,
    );

    fireEvent.click(getByTestId('layout-card-menu-button'));
    fireEvent.click(getByTestId('layout-card-delete'));

    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalledWith(
        expect.objectContaining({ destructive: true }),
      );
      expect(deleteVideoWallMock).toHaveBeenCalledWith('wall-1');
      expect(onDeleted).toHaveBeenCalledWith('wall-1');
    });
  });

  it('opens the rename dialog from the menu', async () => {
    const { getByTestId } = render(
      <VideoWallRow layout={wall()} onDeleted={vi.fn()} onUpdated={vi.fn()} />,
    );

    fireEvent.click(getByTestId('layout-card-menu-button'));
    fireEvent.click(getByTestId('layout-card-rename'));

    await waitFor(() => {
      expect(
        (getByTestId('layout-rename-input') as HTMLInputElement).value,
      ).toBe('Lobby wall');
    });
  });
});
