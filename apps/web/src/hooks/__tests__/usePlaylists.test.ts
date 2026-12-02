import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { withClient } from './withClient';
import type { Playlist } from '@vewport/shared-types';

const deletePlaylistMock = vi.fn();

vi.mock('@/lib/playlists-api', () => ({
  addPlaylistItem: vi.fn(),
  createPlaylist: vi.fn(),
  deletePlaylist: (...args: unknown[]) => deletePlaylistMock(...args),
  getPlaylist: vi.fn(),
  getResolvedPlaylist: vi.fn(),
  listPlaylists: vi.fn(),
  removePlaylistItem: vi.fn(),
  reorderPlaylistItems: vi.fn(),
  updatePlaylist: vi.fn(),
  updatePlaylistItem: vi.fn(),
}));

// eslint-disable-next-line import/first
import { playlistsKeys, useDeletePlaylist } from '../usePlaylists';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/stores/authStore';
// eslint-disable-next-line import/first
import { usePlaylistsStore } from '@/stores/playlistsStore';
// eslint-disable-next-line import/first
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';

const ORG_ID = 'org-1';
const LIST_KEY = playlistsKeys.list(ORG_ID, { pageSize: 100 });


function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

const playlists: Playlist[] = [
  { id: 'p-1', name: 'Lobby loop' } as Playlist,
  { id: 'p-2', name: 'Menu board' } as Playlist,
];

describe('usePlaylists — useDeletePlaylist (ported onto useOptimisticListMutation)', () => {
  beforeEach(() => {
    useAuthStore.setState({ activeOrgId: ORG_ID } as never);
    usePlaylistsStore.setState({ playlists: {}, order: [], nextCursor: null } as never);
    useWorkflowProgressStore.setState({ generation: 0 } as never);
    deletePlaylistMock.mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  it('removes the row from the pageSize:100 list cache the instant the mutation fires', async () => {
    const qc = makeClient();
    qc.setQueryData(LIST_KEY, playlists);
    let resolveDelete: (() => void) | undefined;
    deletePlaylistMock.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveDelete = resolve;
      }),
    );

    const { result } = renderHook(() => useDeletePlaylist(), { wrapper: withClient(qc) });

    act(() => {
      result.current.mutate('p-1');
    });

    await waitFor(() => {
      expect(qc.getQueryData<Playlist[]>(LIST_KEY)).toEqual([playlists[1]]);
    });

    resolveDelete?.();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    // onSuccessExtra bumped the workflow-stepper generation.
    expect(useWorkflowProgressStore.getState().generation).toBe(1);
  });

  it('restores the list when the server rejects the delete', async () => {
    const qc = makeClient();
    qc.setQueryData(LIST_KEY, playlists);
    let rejectDelete: ((err: Error) => void) | undefined;
    deletePlaylistMock.mockReturnValue(
      new Promise<void>((_resolve, reject) => {
        rejectDelete = reject;
      }),
    );

    const { result } = renderHook(() => useDeletePlaylist(), { wrapper: withClient(qc) });

    act(() => {
      result.current.mutate('p-1');
    });

    await waitFor(() => {
      expect(qc.getQueryData<Playlist[]>(LIST_KEY)).toEqual([playlists[1]]);
    });

    act(() => {
      rejectDelete?.(new Error('in use by a screen'));
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(qc.getQueryData<Playlist[]>(LIST_KEY)).toEqual(playlists);
    // A failed delete must not bump the stepper generation.
    expect(useWorkflowProgressStore.getState().generation).toBe(0);
  });
});
