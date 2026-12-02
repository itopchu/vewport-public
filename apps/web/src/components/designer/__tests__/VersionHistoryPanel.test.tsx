import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { DesignVersion } from '@vewport/shared-types';
import { listVersions } from '@/lib/designs-api';
import { useDesignerStore } from '@/stores/designerStore';
import { VersionHistoryPanel } from '../VersionHistoryPanel';

/**
 * Regression tests for the version-history refresh race (the panel used to
 * refetch on `canvasVersion`/`expectedVersion` — both of which bump on the
 * canvas PUT that runs BEFORE `POST /versions` inserts the row, so a freshly
 * saved version only appeared after a remount) and for the in-panel
 * "Save version" entry point.
 *
 * The real `useDesignerStore` is used so the tests exercise the actual
 * `bumpVersionsRefresh` / `bumpCanvasVersion` actions.
 */

vi.mock('@/lib/designs-api', () => ({
  listVersions: vi.fn(),
  restoreVersion: vi.fn(),
}));

vi.mock('../DesignerEngineContext', () => ({
  useDesignEngine: (): null => null,
}));

vi.mock('@/stores/designsStore', () => ({
  useDesignsStore: (
    selector: (state: { upsertDesign: (design: unknown) => void }) => unknown,
  ): unknown => selector({ upsertDesign: (): void => undefined }),
}));

const listVersionsMock = vi.mocked(listVersions);

// `designer.history.saveVersionButton` is pending addition to messages/en.json
// (reported via i18nKeysNeeded); the test provides it locally so the button
// renders its final label.
const MESSAGES = {
  designer: { history: { saveVersionButton: 'Save version' } },
};

function renderPanel(): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={MESSAGES}>
      <VersionHistoryPanel />
    </NextIntlClientProvider>,
  );
}

function makeVersion(n: number, changeNote: string | null = null): DesignVersion {
  return {
    id: `version-${n}`,
    designId: 'design-1',
    versionNumber: n,
    canvasData: null,
    animationData: null,
    changeNote,
    createdAt: '2026-07-22T10:00:00.000Z',
    createdById: null,
  };
}

describe('VersionHistoryPanel', () => {
  beforeEach(() => {
    listVersionsMock.mockReset();
    useDesignerStore.getState().resetForNewDesign('design-1');
  });

  afterEach(() => {
    cleanup();
  });

  it('fetches once on mount and renders rows plus the Save version button', async () => {
    listVersionsMock.mockResolvedValue([makeVersion(1, 'first checkpoint')]);
    const { getByTestId, getByText } = renderPanel();

    await waitFor(() => {
      expect(getByTestId('version-history-list')).toBeTruthy();
    });
    expect(listVersionsMock).toHaveBeenCalledTimes(1);
    expect(listVersionsMock).toHaveBeenCalledWith('design-1');
    expect(getByText('v1')).toBeTruthy();
    expect(getByText('first checkpoint')).toBeTruthy();
    expect(getByTestId('version-history-save').textContent).toBe(
      'Save version',
    );
  });

  it('empty state offers a Save version button that opens the dialog', async () => {
    listVersionsMock.mockResolvedValue([]);
    const { getByTestId, queryByText } = renderPanel();

    await waitFor(() => {
      expect(getByTestId('version-history-empty')).toBeTruthy();
    });
    // The keyboard-only <kbd> hint is gone (it rendered "Ctrl" on Mac).
    expect(queryByText(/Ctrl\+Shift\+S/)).toBeNull();

    expect(useDesignerStore.getState().saveVersionDialogOpen).toBe(false);
    fireEvent.click(getByTestId('version-history-save'));
    expect(useDesignerStore.getState().saveVersionDialogOpen).toBe(true);
  });

  it('refetches when versionsRefreshToken bumps, so a saved version appears without remount', async () => {
    listVersionsMock.mockResolvedValueOnce([]);
    const { getByTestId, getByText } = renderPanel();

    await waitFor(() => {
      expect(getByTestId('version-history-empty')).toBeTruthy();
    });
    expect(listVersionsMock).toHaveBeenCalledTimes(1);

    // Simulate SaveVersionDialog's post-POST signal.
    listVersionsMock.mockResolvedValueOnce([makeVersion(1, 'saved from dialog')]);
    act(() => {
      useDesignerStore.getState().bumpVersionsRefresh();
    });

    await waitFor(() => {
      expect(getByText('saved from dialog')).toBeTruthy();
    });
    expect(listVersionsMock).toHaveBeenCalledTimes(2);
  });

  it('does NOT refetch on canvas edits (canvasVersion bumps)', async () => {
    listVersionsMock.mockResolvedValue([makeVersion(1)]);
    const { getByTestId } = renderPanel();

    await waitFor(() => {
      expect(getByTestId('version-history-list')).toBeTruthy();
    });
    expect(listVersionsMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      useDesignerStore.getState().bumpCanvasVersion();
      useDesignerStore.getState().bumpCanvasVersion();
      useDesignerStore.getState().bumpCanvasVersion();
    });

    expect(listVersionsMock).toHaveBeenCalledTimes(1);
  });
});
