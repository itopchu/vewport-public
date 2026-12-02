import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { withClient } from './withClient';
import {
  useOptimisticListMutation,
  removeById,
  patchById,
  insertItem,
  removeFromInfinitePages,
} from '../useOptimisticListMutation';

interface Row {
  id: string;
  name: string;
}

const LIST_KEY = ['rows', 'org-1'] as const;


function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

describe('useOptimisticListMutation', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('applies the optimistic update synchronously in onMutate, before the network call resolves', async () => {
    const qc = makeClient();
    qc.setQueryData<Row[]>(LIST_KEY, [
      { id: 'a', name: 'Alice' },
      { id: 'b', name: 'Bob' },
    ]);

    let resolveMutation: (() => void) | undefined;
    const mutationFn = vi.fn(
      (_id: string) =>
        new Promise<void>((resolve) => {
          resolveMutation = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useOptimisticListMutation<Row[], string, void>({
          queryKey: [...LIST_KEY],
          mutationFn,
          updater: (previous, id) => removeById(id, previous),
        }),
      { wrapper: withClient(qc) },
    );

    act(() => {
      result.current.mutate('a');
    });

    // The row is gone from the cache immediately — before the mutationFn
    // promise has resolved — which is the whole point of "optimistic".
    await waitFor(() => {
      expect(qc.getQueryData<Row[]>(LIST_KEY)).toEqual([{ id: 'b', name: 'Bob' }]);
    });
    // v5's mutationFn receives a second context arg ({ client, meta,
    // mutationKey }); assert on the variable itself, not the full call.
    expect(mutationFn.mock.calls[0]?.[0]).toBe('a');

    resolveMutation?.();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('rolls back to the snapshot when the mutation rejects', async () => {
    const qc = makeClient();
    const original: Row[] = [
      { id: 'a', name: 'Alice' },
      { id: 'b', name: 'Bob' },
    ];
    qc.setQueryData<Row[]>(LIST_KEY, original);

    // Controllable timing so the intermediate optimistic state is
    // deterministically observable before the rejection lands.
    let rejectMutation: ((err: Error) => void) | undefined;
    const mutationFn = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectMutation = reject;
        }),
    );

    const { result } = renderHook(
      () =>
        useOptimisticListMutation<Row[], string, void>({
          queryKey: [...LIST_KEY],
          mutationFn,
          updater: (previous, id) => removeById(id, previous),
        }),
      { wrapper: withClient(qc) },
    );

    act(() => {
      result.current.mutate('a');
    });

    // Optimistically removed first...
    await waitFor(() => {
      expect(qc.getQueryData<Row[]>(LIST_KEY)).toEqual([{ id: 'b', name: 'Bob' }]);
    });

    // ...then restored once the rejection lands.
    act(() => {
      rejectMutation?.(new Error('server rejected'));
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(qc.getQueryData<Row[]>(LIST_KEY)).toEqual(original);
  });

  it('invalidates the query key on settle (both success and error)', async () => {
    const qc = makeClient();
    qc.setQueryData<Row[]>(LIST_KEY, [{ id: 'a', name: 'Alice' }]);
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    const { result } = renderHook(
      () =>
        useOptimisticListMutation<Row[], string, void>({
          queryKey: [...LIST_KEY],
          mutationFn: () => Promise.resolve(),
          updater: (previous, id) => removeById(id, previous),
        }),
      { wrapper: withClient(qc) },
    );

    act(() => {
      result.current.mutate('a');
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: [...LIST_KEY] });
  });

  it('invalidates a broader invalidateKey when provided, not the narrower queryKey', async () => {
    const qc = makeClient();
    qc.setQueryData<Row[]>(LIST_KEY, [{ id: 'a', name: 'Alice' }]);
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    const clusterRoot = ['rows', 'org-1', 'ALL'] as const;

    const { result } = renderHook(
      () =>
        useOptimisticListMutation<Row[], string, void>({
          queryKey: [...LIST_KEY],
          invalidateKey: [...clusterRoot],
          mutationFn: () => Promise.resolve(),
          updater: (previous, id) => removeById(id, previous),
        }),
      { wrapper: withClient(qc) },
    );

    act(() => {
      result.current.mutate('a');
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: [...clusterRoot] });
  });

  it('reconciles the row with the server response via onSuccessExtra', async () => {
    const qc = makeClient();
    qc.setQueryData<Row[]>(LIST_KEY, [{ id: 'a', name: 'Alice (pending)' }]);

    const { result } = renderHook(
      () =>
        useOptimisticListMutation<Row[], { id: string; name: string }, Row>({
          queryKey: [...LIST_KEY],
          mutationFn: (vars) => Promise.resolve({ id: vars.id, name: vars.name }),
          updater: (previous, vars) => patchById(vars.id, { name: vars.name }, previous),
          onSuccessExtra: (server, _vars, client) => {
            client.setQueryData<Row[]>(LIST_KEY, (rows) =>
              (rows ?? []).map((r) => (r.id === server.id ? server : r)),
            );
          },
        }),
      { wrapper: withClient(qc) },
    );

    act(() => {
      result.current.mutate({ id: 'a', name: 'Alice' });
    });

    await waitFor(() => {
      expect(qc.getQueryData<Row[]>(LIST_KEY)).toEqual([{ id: 'a', name: 'Alice' }]);
    });
  });
});

describe('convenience updaters', () => {
  it('removeById filters the matching row and treats undefined as empty', () => {
    expect(removeById('a', [{ id: 'a' }, { id: 'b' }])).toEqual([{ id: 'b' }]);
    expect(removeById('a', undefined)).toEqual([]);
  });

  it('patchById shallow-merges only the matching row', () => {
    const rows = [
      { id: 'a', name: 'Alice', role: 'member' },
      { id: 'b', name: 'Bob', role: 'member' },
    ];
    expect(patchById('a', { role: 'admin' }, rows)).toEqual([
      { id: 'a', name: 'Alice', role: 'admin' },
      { id: 'b', name: 'Bob', role: 'member' },
    ]);
  });

  it('insertItem prepends and treats undefined as empty', () => {
    expect(insertItem({ id: 'new' }, [{ id: 'old' }])).toEqual([{ id: 'new' }, { id: 'old' }]);
    expect(insertItem({ id: 'new' }, undefined)).toEqual([{ id: 'new' }]);
  });

  it('removeFromInfinitePages filters every page and passes undefined through', () => {
    const data = {
      pageParams: [undefined, 'c2'],
      pages: [
        { data: [{ id: 'a' }, { id: 'b' }], nextCursor: 'c2' },
        { data: [{ id: 'c' }], nextCursor: null },
      ],
    };
    const result = removeFromInfinitePages('b', data);
    expect(result?.pages[0]?.data).toEqual([{ id: 'a' }]);
    expect(result?.pages[1]?.data).toEqual([{ id: 'c' }]);
    expect(removeFromInfinitePages('b', undefined)).toBeUndefined();
  });
});
