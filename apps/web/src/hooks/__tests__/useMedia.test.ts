import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, type InfiniteData } from '@tanstack/react-query';
import { withClient } from './withClient';
import { MediaType, type MediaAsset } from '@vewport/shared-types';

/**
 * Phase 4 (ADR 191) follow-up — `useDeleteMedia` moved from a plain
 * `useMutation` (invalidate-on-success only, no optimistic patch at all)
 * onto `usePrefixOptimisticListMutation` keyed on `mediaKeys.listAll`, so a
 * delete patches EVERY cached filter tuple (mediaType/search/folderId), not
 * just whichever one the operator currently has open. This is the
 * "mutation-proof" the wave's brief calls for: seed two DIFFERENT cached
 * filter tuples that both happen to contain the same asset (mirroring the
 * media page's "All" and "Images" type tabs), delete through the hook, and
 * assert BOTH tuples lose the row immediately — then assert BOTH roll back
 * on rejection. Run against the prior plain-`useMutation` implementation,
 * these tests fail outright (no `onMutate` ran at all, so the cache is
 * untouched until an eventual `invalidateQueries` refetch).
 */

const deleteMediaMock = vi.fn();
vi.mock('@/lib/media-api', () => ({
  deleteMedia: (id: string) => deleteMediaMock(id),
  getStorageUsage: vi.fn(),
  listMedia: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: { activeOrgId: string }) => T): T =>
    selector({ activeOrgId: 'org-1' }),
}));

const removeAsset = vi.fn();
vi.mock('@/stores/mediaStore', () => ({
  useMediaStore: {
    getState: () => ({ removeAsset, setAssets: vi.fn(), setUsage: vi.fn() }),
  },
}));

const bumpGeneration = vi.fn();
vi.mock('@/stores/workflowProgressStore', () => ({
  useWorkflowProgressStore: { getState: () => ({ bumpGeneration }) },
}));

// eslint-disable-next-line import/first
import { mediaKeys, useDeleteMedia, type MediaPage } from '../useMedia';


function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function asset(id: string, overrides: Partial<MediaAsset> = {}): MediaAsset {
  return { id, fileName: `${id}.png` , ...overrides } as unknown as MediaAsset;
}

function page(assets: MediaAsset[]): InfiniteData<MediaPage> {
  return {
    pageParams: [undefined],
    pages: [
      {
        data: assets,
        meta: { nextCursor: null, hasMore: false, pageSize: 48 },
      },
    ],
  };
}

const ORG_ID = 'org-1';
const ALL_KEY = mediaKeys.list(ORG_ID, { pageSize: 48 });
const IMAGES_KEY = mediaKeys.list(ORG_ID, { pageSize: 48, mediaType: MediaType.IMAGE });

describe('useDeleteMedia', () => {
  beforeEach(() => {
    deleteMediaMock.mockReset();
    removeAsset.mockReset();
    bumpGeneration.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('optimistically removes the deleted asset from EVERY cached filter tuple — not just the active one', async () => {
    const qc = makeClient();
    const shared = asset('a1', { fileName: 'hero.png' });

    // Two distinct cached filter tuples that both happen to include the
    // same asset — "all media" and "images only" — mirroring what the
    // media page actually caches while the operator switches type tabs.
    qc.setQueryData(ALL_KEY, page([shared, asset('a2')]));
    qc.setQueryData(IMAGES_KEY, page([shared]));

    let resolveDelete: (() => void) | undefined;
    deleteMediaMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );

    const { result } = renderHook(() => useDeleteMedia(), { wrapper: withClient(qc) });

    act(() => {
      result.current.mutate('a1');
    });

    // Removed from BOTH cached tuples immediately — before the network call
    // resolves — even though only ONE of them is the "active" tab.
    await waitFor(() => {
      const allData = qc.getQueryData<InfiniteData<MediaPage>>(ALL_KEY);
      expect(allData?.pages[0]?.data.map((a) => a.id)).toEqual(['a2']);
    });
    const imagesData = qc.getQueryData<InfiniteData<MediaPage>>(IMAGES_KEY);
    expect(imagesData?.pages[0]?.data).toEqual([]);

    resolveDelete?.();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(removeAsset).toHaveBeenCalledWith('a1');
    expect(bumpGeneration).toHaveBeenCalledTimes(1);
  });

  it('rolls back EVERY patched tuple when the delete is rejected', async () => {
    const qc = makeClient();
    const shared = asset('a1');
    const allOriginal = page([shared, asset('a2')]);
    const imagesOriginal = page([shared]);
    qc.setQueryData(ALL_KEY, allOriginal);
    qc.setQueryData(IMAGES_KEY, imagesOriginal);

    let rejectDelete: ((err: Error) => void) | undefined;
    deleteMediaMock.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDelete = reject;
        }),
    );

    const { result } = renderHook(() => useDeleteMedia(), { wrapper: withClient(qc) });

    act(() => {
      result.current.mutate('a1');
    });

    // Optimistically removed from both first...
    await waitFor(() => {
      const imagesData = qc.getQueryData<InfiniteData<MediaPage>>(IMAGES_KEY);
      expect(imagesData?.pages[0]?.data).toEqual([]);
    });

    // ...then both restored once the rejection lands.
    act(() => {
      rejectDelete?.(new Error('server rejected'));
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(qc.getQueryData(ALL_KEY)).toEqual(allOriginal);
    expect(qc.getQueryData(IMAGES_KEY)).toEqual(imagesOriginal);
    expect(removeAsset).not.toHaveBeenCalled();
  });
});
