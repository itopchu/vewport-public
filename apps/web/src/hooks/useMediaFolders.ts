'use client';

/**
 * TanStack-Query data layer for the **media folders** tree (RFC §10).
 *
 * Sits alongside `useMedia.ts` (the media-asset cluster). Folder mutations
 * invalidate BOTH this folder query AND the media cluster (`mediaKeys.all`),
 * because moving / creating / deleting a folder changes which assets a folder
 * scope returns and can re-home assets to the root. Every query key embeds the
 * active org id so an org switch (`queryClient.clear()` in the shell) drops the
 * prior org's folders automatically.
 */

import { useMemo } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  MediaAsset,
  MediaFolder,
  MediaFolderTreeNode,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { mediaKeys } from '@/hooks/useMedia';
import { useMediaStore } from '@/stores/mediaStore';
import {
  buildFolderTree,
  createFolder,
  deleteFolder,
  listFolders,
  moveMedia,
  updateFolder,
  type CreateFolderInput,
  type UpdateFolderInput,
} from '@/lib/media-folders-api';
import {
  removeById,
  useOptimisticListMutation,
  type OptimisticListMutationContext,
} from '@/hooks/useOptimisticListMutation';

/** Query-key factory for the folder tree, mirroring {@link mediaKeys}. */
export const folderKeys = {
  all: (orgId: string | null) => ['media-folders', orgId] as const,
  list: (orgId: string | null) =>
    [...folderKeys.all(orgId), 'list'] as const,
};

export interface FoldersQueryResult {
  /** The flat folder list (authoritative ordering: server order). */
  readonly folders: MediaFolder[];
  /** The assembled, name-sorted forest the sidebar renders. */
  readonly tree: MediaFolderTreeNode[];
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: Error | null;
}

/**
 * The org's folder list + assembled tree. The tree is memoised off the flat
 * list so it is a stable reference between renders that did not refetch.
 */
export function useMediaFolders(): FoldersQueryResult {
  const orgId = useAuthStore((s) => s.activeOrgId);

  const query: UseQueryResult<MediaFolder[], Error> = useQuery<
    MediaFolder[],
    Error
  >({
    queryKey: folderKeys.list(orgId),
    queryFn: listFolders,
    enabled: !!orgId,
    staleTime: 60_000,
  });

  const folders = useMemo<MediaFolder[]>(() => query.data ?? [], [query.data]);
  const tree = useMemo<MediaFolderTreeNode[]>(
    () => buildFolderTree(folders),
    [folders],
  );

  return {
    folders,
    tree,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
  };
}

/**
 * Imperatively refresh both the folder tree and the media cluster for the
 * active org. The single entrypoint every folder/move mutation calls on
 * success so the sidebar counts, the breadcrumb, and the asset grid all
 * recompute from the canonical server state.
 */
export function useInvalidateFolders(): () => Promise<void> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: folderKeys.all(orgId) }),
      qc.invalidateQueries({ queryKey: mediaKeys.all(orgId) }),
    ]);
  };
}

/** Create a folder, then refresh the tree (and the media cluster). */
export function useCreateFolder(): UseMutationResult<
  MediaFolder,
  Error,
  CreateFolderInput
> {
  const invalidate = useInvalidateFolders();
  return useMutation<MediaFolder, Error, CreateFolderInput>({
    mutationFn: (input: CreateFolderInput) => createFolder(input),
    onSuccess: () => invalidate(),
  });
}

export interface UpdateFolderVariables {
  id: string;
  input: UpdateFolderInput;
}

/** Rename and/or reparent a folder, then refresh. */
export function useUpdateFolder(): UseMutationResult<
  MediaFolder,
  Error,
  UpdateFolderVariables
> {
  const invalidate = useInvalidateFolders();
  return useMutation<MediaFolder, Error, UpdateFolderVariables>({
    mutationFn: ({ id, input }: UpdateFolderVariables) =>
      updateFolder(id, input),
    onSuccess: () => invalidate(),
  });
}

/**
 * Delete a folder. The sidebar tree row is removed the instant the mutation
 * fires (restored on error) — content survives server-side (orphaned to
 * root), so on success we also invalidate the media cluster so the
 * orphaned assets reappear under the root / all-media scopes.
 */
export function useDeleteFolder(): UseMutationResult<
  void,
  Error,
  string,
  OptimisticListMutationContext<MediaFolder[]>
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const key = folderKeys.list(orgId);
  return useOptimisticListMutation<MediaFolder[], string, void>({
    queryKey: key,
    mutationFn: (id: string) => deleteFolder(id),
    updater: (rows, id) => removeById(id, rows),
    onSuccessExtra: (_result, _id, qc) => {
      void qc.invalidateQueries({ queryKey: mediaKeys.all(orgId) });
    },
    invalidateKey: folderKeys.all(orgId),
  });
}

export interface MoveMediaVariables {
  id: string;
  /** Destination folder, or `null` for the org root. */
  folderId: string | null;
}

/**
 * Move a single media entry into a folder. The server may auto-suffix the name
 * on a destination collision — the resolved {@link MediaAsset} (with its
 * applied `fileName`) is returned so the caller can surface the suffix. Keeps
 * the legacy `mediaStore` mirror in step, then refreshes the folder tree +
 * media cluster.
 */
export function useMoveMedia(): UseMutationResult<
  MediaAsset,
  Error,
  MoveMediaVariables
> {
  const invalidate = useInvalidateFolders();
  return useMutation<MediaAsset, Error, MoveMediaVariables>({
    mutationFn: ({ id, folderId }: MoveMediaVariables) => moveMedia(id, folderId),
    onSuccess: async (asset) => {
      useMediaStore.getState().upsertAsset(asset);
      await invalidate();
    },
  });
}
