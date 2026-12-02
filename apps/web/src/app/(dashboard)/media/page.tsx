'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { ArrowRight, FolderInput, Link2, PanelLeft, Radio, Upload, X } from 'lucide-react';
import { notify } from '@/lib/notify';
import { useLocale, useTranslations } from 'next-intl';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import {
  MEDIA_SORT_FIELDS,
  SortOrder,
  type MediaAsset,
  type MediaFolder,
  type MediaFolderTreeNode,
  type StorageUsage,
} from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import {
  CollectionToolbar,
  type ActiveFilterChip,
} from '@/components/shared/CollectionToolbar';
import { useViewMode } from '@/hooks/useViewMode';
import { useSectionSort } from '@/hooks/useSectionSort';
import { useAutoOpenFromQueryParam } from '@/hooks/useAutoOpenFromQueryParam';
import { useResponsiveColumns, type ColumnBreakpoint } from '@/hooks/useResponsiveColumns';
import { WindowVirtualList } from '@/components/shared/WindowVirtualList';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { EmptyState as SharedEmptyState } from '@/components/shared/empty-state';
import { EmptyStateHelp } from '@/components/shared/EmptyStateHelp';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { QueryError } from '@/components/shared/query-error';
import { cn } from '@/lib/utils';
import { deleteMedia } from '@/lib/media-api';
import {
  flattenMediaPages,
  mediaKeys,
  useDeleteMedia,
  useInvalidateMedia,
  useMediaList,
  useStorageUsage,
  type MediaListFilters,
  type MediaPage,
} from '@/hooks/useMedia';
import {
  folderKeys,
  useCreateFolder,
  useDeleteFolder,
  useInvalidateFolders,
  useMediaFolders,
  useMoveMedia,
  useUpdateFolder,
} from '@/hooks/useMediaFolders';
import {
  insertItem,
  patchQueriesByPrefix,
  removeById,
  removeFromInfinitePages,
  restoreOptimisticSnapshot,
  type PrefixQuerySnapshot,
} from '@/hooks/useOptimisticListMutation';
import { useUndoableAction } from '@/hooks/useUndoableAction';
import { useAuthStore } from '@/stores/authStore';
import { TypeTabBar } from '@/components/media/TypeTabBar';
import { TYPE_TABS, type TypeTab } from '@/components/media/media-type-tabs';
import { MediaCard } from '@/components/media/MediaCard';
import { MediaDraggable, MediaDragOverlay } from '@/components/media/MediaDraggable';
import {
  MediaTableHeader,
  MediaTableRow,
  MEDIA_TABLE_MIN_WIDTH_CLASS,
} from '@/components/media/MediaTable';
import { MediaPreviewModal } from '@/components/media/MediaPreviewModal';
import { MediaRenameDialog } from '@/components/media/MediaRenameDialog';
import { MediaFolderTree } from '@/components/media/MediaFolderTree';
import { MediaFolderBreadcrumb } from '@/components/media/MediaFolderBreadcrumb';
import {
  MediaFolderDialog,
  type FolderDialogState,
} from '@/components/media/MediaFolderDialog';
import {
  MediaMoveDialog,
  type MoveDialogState,
} from '@/components/media/MediaMoveDialog';
import {
  ALL_MEDIA_SCOPE,
  ROOT_FOLDER_SCOPE,
  type FolderScope,
  type MediaDragData,
  type FolderDropData,
  type MoveTarget,
  scopeToFolderIdParam,
  targetToFolderId,
} from '@/components/media/folder-scope';
import { folderAncestry } from '@/lib/media-folders-api';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { StorageUsageRing } from '@/components/media/StorageUsageRing';
import { StorageBreakdownBars } from '@/components/media/StorageBreakdownBars';
import { UploadDropzone } from '@/components/media/UploadDropzone';
import { AddStreamDialog } from '@/components/media/AddStreamDialog';
import { AddUrlDialog } from '@/components/media/AddUrlDialog';
import { ImportContentDialog } from '@/components/media/ImportContentDialog';
import {
  exactStoragePercent,
  formatByteLimit,
  isFiniteByteLimit,
  remainingBytes,
  useFormatBytes,
} from '@/components/media/format';
import { selectionCoverageHint } from '@/lib/selection-coverage';

/** Server page size for the cursor-paginated media list. */
const MEDIA_PAGE_SIZE = 48;

/**
 * Column rungs for the virtualized card grid (Phase 5, ADR 192) — matches
 * the breakpoints the grid used as a plain CSS `grid-cols-1 sm:grid-cols-2
 * md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5` before virtualization.
 * Module-level (not built inline in the component) so its identity is
 * stable across renders — `useResponsiveColumns` re-subscribes its
 * `matchMedia` listeners whenever the reference it's given changes.
 */
const MEDIA_GRID_BREAKPOINTS: readonly ColumnBreakpoint[] = [
  { minWidth: 1536, columns: 5 },
  { minWidth: 1280, columns: 4 },
  { minWidth: 768, columns: 3 },
  { minWidth: 640, columns: 2 },
];

const MEDIA_GRID_COL_CLASS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
};

/** Splits a flat list into `size`-wide rows so the card grid can hand
 *  `WindowVirtualList` one row per virtual item instead of one card —
 *  mirrors the identical helper in `screens/page.tsx`. */
function chunkIntoRows<T>(items: T[], size: number): T[][] {
  if (size <= 1) return items.map((item) => [item]);
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
}

interface WidgetKindPreview {
  readonly titleKey:
    | 'urlEmbedTitle'
    | 'textTitle'
    | 'weatherTitle'
    | 'fxTitle'
    | 'compositeTitle';
  readonly descriptionKey:
    | 'urlEmbedDescription'
    | 'textDescription'
    | 'weatherDescription'
    | 'fxDescription'
    | 'compositeDescription';
}

const PLANNED_WIDGET_KINDS: ReadonlyArray<WidgetKindPreview> = [
  { titleKey: 'urlEmbedTitle', descriptionKey: 'urlEmbedDescription' },
  { titleKey: 'textTitle', descriptionKey: 'textDescription' },
  { titleKey: 'weatherTitle', descriptionKey: 'weatherDescription' },
  { titleKey: 'fxTitle', descriptionKey: 'fxDescription' },
  { titleKey: 'compositeTitle', descriptionKey: 'compositeDescription' },
];

export default function MediaPage(): JSX.Element {
  const tPage = useTranslations('media.page');
  const tActions = useTranslations('media.actions');
  const tToolbar = useTranslations('media.toolbar');
  const tTabs = useTranslations('media.tabs');
  const tBulk = useTranslations('media.bulk');
  const tToast = useTranslations('media.toast');
  const tEmpty = useTranslations('media.empty');
  const tCount = useTranslations('media.count');
  const tFolders = useTranslations('media.folders');
  const tCommon = useTranslations('common');
  const tBulkShared = useTranslations('bulk');

  const { viewMode, setViewMode } = useViewMode('media', 'icons');
  const { sort, toggleSort } = useSectionSort('media');
  const mediaSortBy = MEDIA_SORT_FIELDS.find((field) => field === sort?.sortBy);
  const mediaSortOrder = mediaSortBy
    ? sort?.sortOrder === 'asc' ? SortOrder.ASC : SortOrder.DESC
    : undefined;
  const { confirm, confirmElement } = useConfirm();
  const queryClient = useQueryClient();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const { run: runUndoableDelete } = useUndoableAction();
  const [typeTab, setTypeTab] = useState<TypeTab>('all');
  // Widgets tab is a parked/coming-soon placeholder — flipping it true
  // hides the media UI and shows a planning panel. See LAUNCH_PUNCHLIST.md
  // "Library: widgets as first-class content".
  const [widgetsTab, setWidgetsTab] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [showDropzone, setShowDropzone] = useState(false);
  // The command palette's "Upload media" action lands here via `?new=1` and
  // opens the SAME uploader the page's own "Add media" button opens.
  useAutoOpenFromQueryParam('new', '/media', () => setShowDropzone(true));
  const [streamDialogOpen, setStreamDialogOpen] = useState(false);
  const [urlDialogOpen, setUrlDialogOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [previewAsset, setPreviewAsset] = useState<MediaAsset | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [renameAsset, setRenameAsset] = useState<MediaAsset | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);

  // MOBILE.md §3b rule 7: once the filter controls live behind the sheet, what
  // is currently applied still has to be visible — and clearable — without
  // reopening it. Only non-default values become chips.
  const activeFilters = useMemo(() => {
    const chips: ActiveFilterChip[] = [];
    if (typeTab !== 'all') {
      const spec = TYPE_TABS.find((t) => t.id === typeTab);
      chips.push({
        key: 'type',
        label: spec ? tTabs(spec.labelKey) : String(typeTab),
        onClear: () => setTypeTab('all'),
      });
    }
    if (tagFilter !== 'all') {
      chips.push({
        key: 'tag',
        label: tagFilter,
        onClear: () => setTagFilter('all'),
      });
    }
    return chips;
  }, [typeTab, tagFilter, tTabs]);

  // --- Folder file-manager state (RFC §10) -------------------------------
  // `null` = all media; `'root'` = un-foldered; a uuid = that folder.
  const [folderScope, setFolderScope] = useState<FolderScope>(ALL_MEDIA_SCOPE);
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderDialogState, setFolderDialogState] = useState<FolderDialogState | null>(null);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [moveDialogState, setMoveDialogState] = useState<MoveDialogState | null>(null);
  // The asset currently under the cursor/finger while drag-to-folder is in
  // flight, used to render the floating <DragOverlay> preview.
  const [activeDragAsset, setActiveDragAsset] = useState<MediaAsset | null>(null);

  // Bulk-select state. Lives in this page so navigating away clears it
  // naturally (component unmounts). Set is fine for ≤ a few thousand
  // assets; if we ever need cross-page persistence, lift to a Zustand
  // store keyed by route per the parked bulk-ops plan.
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // --- TanStack Query: cursor-paginated list + storage usage + folders ----
  // The list query owns fetching, cursor pagination, and the processing
  // poll; the usage query owns the storage gauge; the folders query owns
  // the sidebar tree. All keyed on the active org (via the hooks).
  const filters = useMemo<MediaListFilters>(
    () => ({
      pageSize: MEDIA_PAGE_SIZE,
      sortBy: mediaSortBy,
      sortOrder: mediaSortOrder,
      mediaType: typeTab === 'all' ? undefined : typeTab,
      search: debouncedSearch || undefined,
      folderId: scopeToFolderIdParam(folderScope),
    }),
    [typeTab, debouncedSearch, folderScope, mediaSortBy, mediaSortOrder],
  );

  const {
    data: listData,
    isLoading,
    isError,
    error,
    refetch: refetchMedia,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useMediaList(filters);

  const { data: usage = null } = useStorageUsage();

  const {
    folders,
    tree,
    isLoading: foldersLoading,
  } = useMediaFolders();

  const deleteMut = useDeleteMedia();
  const invalidateMedia = useInvalidateMedia();
  const invalidateFolders = useInvalidateFolders();
  const createFolderMut = useCreateFolder();
  const updateFolderMut = useUpdateFolder();
  const deleteFolderMut = useDeleteFolder();
  const moveMediaMut = useMoveMedia();

  const assets = useMemo<MediaAsset[]>(
    () => flattenMediaPages(listData),
    [listData],
  );

  // The active folder id, or null for the all-media / root scopes (those have
  // no ancestor chain). A folder uuid is any string scope that isn't the
  // root sentinel.
  const activeFolderId =
    typeof folderScope === 'string' && folderScope !== ROOT_FOLDER_SCOPE
      ? folderScope
      : null;
  const ancestry = useMemo(
    () => folderAncestry(folders, activeFolderId),
    [folders, activeFolderId],
  );

  const loadMore = useCallback((): void => {
    if (!hasNextPage || isFetchingNextPage) return;
    void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  const handleUploaded = useCallback(
    (asset: MediaAsset, duplicate: boolean): void => {
      if (duplicate) {
        notify.info(tToast('duplicateReused', { name: asset.fileName }));
      } else {
        notify.success(tToast('uploadSuccess', { name: asset.fileName }));
      }
      // The dropzone already streamed the upload; pull the canonical row
      // (and any processing → ready flip) in via the query. The list's
      // refetchInterval continues the poll while the worker runs.
      void invalidateMedia();
    },
    [invalidateMedia, tToast],
  );

  const visible = useMemo(() => {
    if (tagFilter === 'all') return assets;
    return assets.filter((a) => a.tags.includes(tagFilter));
  }, [assets, tagFilter]);

  const allTags = useMemo(() => {
    const s = new Set<string>();
    for (const a of assets) for (const tag of a.tags) s.add(tag);
    return Array.from(s).sort();
  }, [assets]);

  // Header checkbox tri-state for the virtualized Details table (Phase 5,
  // ADR 192) — computed here (not inside `MediaTableHeader`) since the header
  // and the virtualized rows are now two separate components that both need
  // to agree with `checkedIds` against the same `visible` set.
  const tableAllChecked = useMemo(
    () => visible.length > 0 && visible.every((a) => checkedIds.has(a.id)),
    [visible, checkedIds],
  );
  const tableSomeChecked = useMemo(
    () => !tableAllChecked && visible.some((a) => checkedIds.has(a.id)),
    [visible, checkedIds, tableAllChecked],
  );

  const handleCopyUrl = useCallback(
    async (asset: MediaAsset): Promise<void> => {
      try {
        await navigator.clipboard.writeText(asset.url);
        notify.success(tToast('copyUrlSuccess'));
      } catch (_err) {
        notify.error(tToast('copyUrlFailed'));
      }
    },
    [tToast],
  );

  // Phase 4 #3 (ADR 191): undo replaces the confirm dialog for a single-
  // asset delete — a reversible content-library row, not the irreversible/
  // heavyweight case `useConfirm` is for. `apply` patches the row out of
  // EVERY cached filter tuple (mediaType/search/folderId) via
  // `patchQueriesByPrefix` over `mediaKeys.listAll` — not just the
  // currently-active tab — the instant the operator clicks Delete, so
  // switching type tabs mid-undo-window never shows a since-deleted asset.
  // `commit` reuses `useDeleteMedia` as-is: by the time it fires (6s later,
  // or immediately on unmount) the row is already gone everywhere, so that
  // mutation's own optimistic patch is a redundant no-op and its onSuccess
  // still bumps the workflow-stepper generation. Bulk delete stays
  // confirm-gated below (`handleBulkDelete`) — see the wave's classification
  // audit (recordings/screens/video-walls/team/settings deletes too).
  const handleDelete = useCallback(
    (asset: MediaAsset): void => {
      const listPrefix = mediaKeys.listAll(activeOrgId);
      // Captured per-call (not a ref) so concurrent deletes of different
      // assets inside the same undo window each keep their own snapshot.
      let snapshot: PrefixQuerySnapshot<InfiniteData<MediaPage>> = [];
      runUndoableDelete({
        id: asset.id,
        apply: () => {
          snapshot = patchQueriesByPrefix<InfiniteData<MediaPage>, string>(
            queryClient,
            listPrefix,
            (data, id) => removeFromInfinitePages<MediaAsset, MediaPage>(id, data),
            asset.id,
          );
        },
        restore: () => restoreOptimisticSnapshot(queryClient, snapshot),
        commit: () => deleteMut.mutateAsync(asset.id),
        message: tToast('deleteSuccess', { name: asset.fileName }),
        undoLabel: tCommon('undo'),
        errorMessage: tToast('deleteRestoreFailed', { name: asset.fileName }),
        onCommitError: () => {
          // The delayed DELETE failed after the toast was already gone —
          // reconcile from server truth rather than a stale client snapshot.
          void invalidateMedia();
        },
      });
    },
    [activeOrgId, queryClient, runUndoableDelete, deleteMut, tToast, tCommon, invalidateMedia],
  );

  const handlePreview = useCallback((asset: MediaAsset): void => {
    setPreviewAsset(asset);
    setPreviewOpen(true);
  }, []);

  const handleRename = useCallback((asset: MediaAsset): void => {
    setRenameAsset(asset);
    setRenameOpen(true);
  }, []);

  // --- Folder operations -------------------------------------------------
  const openCreateFolder = useCallback((parentId: string | null): void => {
    setFolderDialogState({ mode: 'create', parentId, initialName: '' });
    setFolderDialogOpen(true);
  }, []);

  const openRenameFolder = useCallback((folder: MediaFolderTreeNode): void => {
    setFolderDialogState({
      mode: 'rename',
      folderId: folder.id,
      initialName: folder.name,
    });
    setFolderDialogOpen(true);
  }, []);

  const submitFolderDialog = useCallback(
    async (name: string, state: FolderDialogState): Promise<void> => {
      if (state.mode === 'create') {
        await createFolderMut.mutateAsync({ name, parentId: state.parentId ?? null });
        notify.success(tFolders('createSuccess', { name }));
      } else if (state.folderId) {
        await updateFolderMut.mutateAsync({
          id: state.folderId,
          input: { name },
        });
        notify.success(tFolders('renameSuccess', { name }));
      }
    },
    [createFolderMut, updateFolderMut, tFolders],
  );

  // Phase 4 #3 (ADR 191): undo replaces the confirm dialog for a single-
  // folder delete too — content survives server-side (orphaned to the
  // parent/root), so this is reversible, not the irreversible/heavyweight
  // case `useConfirm` is for. The folder-tree cache
  // (`folderKeys.list(orgId)`) isn't filter-keyed — one list per org — so
  // `apply`/`restore` patch it directly with the plain `removeById`/
  // `insertItem` helpers (mirrors `PlaylistsPage`'s pattern), rather than
  // the prefix-match helper the filter-keyed media/design list caches need.
  // If the deleted folder was the active scope, fall back to all-media
  // immediately so the UI never keeps filtering on an id it just made
  // disappear.
  const handleDeleteFolder = useCallback(
    (folder: MediaFolderTreeNode): void => {
      const raw = folders.find((f) => f.id === folder.id);
      if (!raw) return;
      const key = folderKeys.list(activeOrgId);
      runUndoableDelete({
        id: folder.id,
        apply: () => {
          queryClient.setQueryData<MediaFolder[]>(key, (prev) => removeById(folder.id, prev));
          if (folderScope === folder.id) setFolderScope(ALL_MEDIA_SCOPE);
        },
        restore: () => {
          queryClient.setQueryData<MediaFolder[]>(key, (prev) => insertItem(raw, prev));
        },
        commit: () => deleteFolderMut.mutateAsync(folder.id),
        message: tFolders('deleteSuccess', { name: folder.name }),
        undoLabel: tCommon('undo'),
        errorMessage: tFolders('deleteRestoreFailed', { name: folder.name }),
        onCommitError: () => {
          // The delayed DELETE failed after the toast was already gone —
          // reconcile both the folder tree and the media cluster (assets
          // may have been re-scoped) from server truth.
          void invalidateFolders();
        },
      });
    },
    [
      folders,
      activeOrgId,
      queryClient,
      runUndoableDelete,
      deleteFolderMut,
      folderScope,
      tFolders,
      tCommon,
      invalidateFolders,
    ],
  );

  // --- Move (drag + non-drag) -------------------------------------------
  // Move one or many assets to a target, surfacing any server auto-suffix.
  const moveAssetsTo = useCallback(
    async (assetIds: string[], target: MoveTarget): Promise<void> => {
      const folderId = targetToFolderId(target);
      const results = await Promise.allSettled(
        assetIds.map((id) => moveMediaMut.mutateAsync({ id, folderId })),
      );
      const moved = results.filter(
        (r): r is PromiseFulfilledResult<MediaAsset> => r.status === 'fulfilled',
      );
      const failed = results.length - moved.length;

      // Surface a single auto-suffix toast when the server renamed an entry to
      // avoid a destination clash (e.g. "logo.png" → "logo (2).png"). Match by
      // the returned asset's OWN id — `moved` is filtered, so a positional
      // index against `assetIds` would skew when some moves fail.
      const suffixed = moved.find((r) => {
        const before = assets.find((a) => a.id === r.value.id);
        return before && before.fileName !== r.value.fileName;
      });

      if (moved.length > 0 && failed === 0) {
        if (suffixed) {
          notify.success(
            tFolders('moveSuccessRenamed', {
              count: moved.length,
              name: suffixed.value.fileName,
            }),
          );
        } else {
          notify.success(tFolders('moveSuccess', { count: moved.length }));
        }
      } else if (moved.length > 0) {
        notify.error(tFolders('movePartial', { succeeded: moved.length, failed }));
      } else {
        notify.error(tFolders('moveAllFailed', { count: failed }));
      }
    },
    [assets, moveMediaMut, tFolders],
  );

  const openMoveDialog = useCallback((asset: MediaAsset): void => {
    setMoveDialogState({ assetIds: [asset.id], singleName: asset.fileName });
    setMoveDialogOpen(true);
  }, []);

  const openBulkMoveDialog = useCallback((): void => {
    if (checkedIds.size === 0) return;
    setMoveDialogState({ assetIds: Array.from(checkedIds) });
    setMoveDialogOpen(true);
  }, [checkedIds]);

  const confirmMoveDialog = useCallback(
    async (target: MoveTarget): Promise<void> => {
      if (!moveDialogState) return;
      await moveAssetsTo(moveDialogState.assetIds, target);
      // Clear any bulk selection that was just moved.
      setCheckedIds((prev) => {
        if (prev.size === 0) return prev;
        const out = new Set(prev);
        for (const id of moveDialogState.assetIds) out.delete(id);
        return out;
      });
    },
    [moveDialogState, moveAssetsTo],
  );

  // dnd-kit: drag a whole media card onto a folder/root row in the tree.
  // Mouse needs a small move before a drag begins (so clicks on the card's
  // action buttons still register); touch needs a short press-and-hold (so a
  // tap selects and a swipe scrolls the grid — only a deliberate long-press
  // drags). The "Move to folder…" dialog covers keyboard / assistive tech.
  const dndSensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent): void => {
      const dragData = event.active.data.current as MediaDragData | undefined;
      if (!dragData || dragData.kind !== 'media') return;
      setActiveDragAsset(assets.find((a) => a.id === dragData.assetId) ?? null);
    },
    [assets],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent): void => {
      setActiveDragAsset(null);
      const dragData = event.active.data.current as MediaDragData | undefined;
      const dropData = event.over?.data.current as FolderDropData | undefined;
      if (!dragData || dragData.kind !== 'media') return;
      if (!dropData || dropData.kind !== 'folder-drop') return;
      // No-op when dropped onto the folder it already lives in.
      if (dragData.currentTarget === dropData.target) return;
      void moveAssetsTo([dragData.assetId], dropData.target);
    },
    [moveAssetsTo],
  );

  const toggleChecked = useCallback((asset: MediaAsset, next: boolean): void => {
    setCheckedIds((prev) => {
      const out = new Set(prev);
      if (next) out.add(asset.id);
      else out.delete(asset.id);
      return out;
    });
  }, []);

  const checkAllVisible = useCallback(
    (next: boolean): void => {
      setCheckedIds((prev) => {
        if (!next) {
          // Uncheck only the visible ones; keep any selection from items
          // outside the current filter.
          const out = new Set(prev);
          for (const a of visible) out.delete(a.id);
          return out;
        }
        const out = new Set(prev);
        for (const a of visible) out.add(a.id);
        return out;
      });
      // visible isn't a stable ref but this handler is fired from a click
      // path so reading it inside the setter is fine.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [visible],
  );

  const clearSelection = useCallback(() => setCheckedIds(new Set()), []);

  // Bulk delete fans out to the single-asset endpoint. There's no
  // server-side bulk endpoint yet (parked, see LAUNCH_PUNCHLIST.md),
  // so we settle all in parallel and report aggregate result.
  const handleBulkDelete = useCallback(async (): Promise<void> => {
    if (checkedIds.size === 0) return;
    const n = checkedIds.size;
    const ok = await confirm({
      title: tBulk('confirmTitle'),
      body: tBulk('confirmBodyBulk', { count: n }),
      confirmLabel: tCommon('delete'),
      destructive: true,
    });
    if (!ok) return;
    setBulkBusy(true);
    const ids = Array.from(checkedIds);
    const results = await Promise.allSettled(ids.map((id) => deleteMedia(id)));
    const succeeded: string[] = [];
    let failed = 0;
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') succeeded.push(ids[i]!);
      else failed += 1;
    });
    if (succeeded.length > 0) {
      // One invalidation refetches the canonical list + usage after the
      // parallel fan-out (also re-syncs the legacy store mirror).
      await invalidateMedia();
    }
    setCheckedIds((prev) => {
      const out = new Set(prev);
      for (const id of succeeded) out.delete(id);
      return out;
    });
    setBulkBusy(false);

    if (failed === 0) {
      notify.success(tToast('bulkDeleteSuccess', { count: succeeded.length }));
    } else if (succeeded.length === 0) {
      notify.error(tToast('bulkDeleteAllFailed', { count: failed }));
    } else {
      notify.error(tToast('bulkDeletePartial', { succeeded: succeeded.length, failed }));
    }
  }, [checkedIds, invalidateMedia, confirm, tBulk, tCommon, tToast]);

  return (
    <div>
      <PageHeader
        title={tPage('title')}
        description={tPage('description')}
        // MOBILE.md §3b: ONE primary action, pinned and always visible; the
        // rest collapse into a single overflow menu below `lg`. This header
        // previously pushed six controls into a horizontal scroll rail with
        // "Upload" LAST, so on a phone the page's entire purpose sat
        // off-screen behind a swipe.
        //
        // "Add media" is deliberately one door, not four: the user should not
        // have to classify their intent (file vs URL vs stream vs import)
        // before they can start. Tapping it opens the uploader, which accepts
        // anything the library takes; the type-specific entrances stay
        // available in the overflow for people who want them.
        primaryAction={
          <Button
            onClick={() => setShowDropzone((v) => !v)}
            data-testid="media-upload-toggle"
          >
            <Upload className="h-4 w-4" aria-hidden />
            {showDropzone ? tActions('hideUploader') : tActions('addMedia')}
          </Button>
        }
        secondaryActionsLabel={tCommon('moreActions')}
        secondaryActions={[
          {
            key: 'add-url',
            label: tActions('addUrl'),
            icon: <Link2 className="h-4 w-4 shrink-0" aria-hidden />,
            onSelect: () => setUrlDialogOpen(true),
            testId: 'media-add-url',
          },
          {
            key: 'add-stream',
            label: tActions('addStream'),
            icon: <Radio className="h-4 w-4 shrink-0" aria-hidden />,
            onSelect: () => setStreamDialogOpen(true),
            testId: 'media-add-stream',
          },
          {
            key: 'import',
            label: tActions('import'),
            icon: <FolderInput className="h-4 w-4 shrink-0" aria-hidden />,
            onSelect: () => setImportDialogOpen(true),
            testId: 'media-import',
          },
          {
            // §3b rule 8: a cross-sell link is a suggestion, not a task, so it
            // no longer competes with the primary action for the visible slot.
            key: 'use-in-design',
            label: tActions('useInDesign'),
            icon: <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />,
            href: '/designs',
            testId: 'media-flow-cta',
          },
        ]}
        aside={
          <>
            <StorageUsageSummary usage={usage} className="hidden lg:flex" />
            <StorageUsageRing usage={usage} size={44} showLabel={false} />
          </>
        }
      />

      {isError && !isLoading && (
        <QueryError
          testId="media-error"
          error={error}
          onRetry={() => void refetchMedia()}
          className="mb-4"
        />
      )}

      {showDropzone && (
        <Card className="mb-4 p-4">
          <UploadDropzone onUploaded={handleUploaded} usage={usage} />
        </Card>
      )}

      {usage?.breakdown ? (
        // Hidden on phones by deliberate density trade: this panel answers
        // "what is using my storage", a management question, and cost ~145px
        // above the first media item. The actionable part — how much headroom
        // is left — is already on the header's storage ring (percent + exact
        // figure in its tooltip), so nothing actionable is lost. Returns at
        // `sm`, where there is room for it.
        <Card className="mb-4 hidden p-4 sm:block">
          <StorageBreakdownBars
            breakdown={usage.breakdown}
            usedBytes={usage.usedBytes}
          />
        </Card>
      ) : null}

      {widgetsTab ? (
        <Card className="overflow-hidden p-0">
          <CollectionToolbar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder={tToolbar('searchPlaceholder')}
            searchAriaLabel={tToolbar('searchAriaLabel')}
            searchTestId="media-search"
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            viewSection="media"
            collapseFiltersOnMobile
            activeFilters={activeFilters}
            filterSheetTitle={tCommon('filters')}
            filters={
              <TypeTabBar
                widgetsTab={widgetsTab}
                typeTab={typeTab}
                onSelectType={(id) => {
                  setWidgetsTab(false);
                  setTypeTab(id);
                }}
                onSelectWidgets={() => {
                  setWidgetsTab(true);
                  clearSelection();
                }}
                tagFilter={tagFilter}
                onTagFilter={setTagFilter}
                allTags={allTags}
                tTabs={tTabs}
                tToolbar={tToolbar}
              />
            }
          />
          <WidgetsComingSoon />
        </Card>
      ) : (
        <DndContext
          sensors={dndSensors}
          collisionDetection={pointerWithin}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveDragAsset(null)}
        >
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
            {/* Folder sidebar — fixed column on desktop, slide-over on mobile. */}
            <aside className="hidden w-64 shrink-0 lg:block" data-testid="media-folder-sidebar">
              <Card className="p-3">
                <MediaFolderTree
                  tree={tree}
                  scope={folderScope}
                  onScopeChange={setFolderScope}
                  onCreateFolder={openCreateFolder}
                  onRenameFolder={openRenameFolder}
                  onDeleteFolder={handleDeleteFolder}
                  isLoading={foldersLoading}
                />
              </Card>
            </aside>

            {treeDrawerOpen && (
              <div className="fixed inset-0 z-drawer lg:hidden" role="dialog" aria-modal="true" aria-label={tFolders('navLabel')}>
                <button
                  type="button"
                  className="absolute inset-0 bg-black/60 backdrop-blur-sm"
                  aria-label={tCommon('cancel')}
                  onClick={() => setTreeDrawerOpen(false)}
                />
                <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-bg-secondary p-3 shadow-lg">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-sm font-semibold text-text-primary">
                      {tFolders('heading')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setTreeDrawerOpen(false)}
                      aria-label={tCommon('cancel')}
                      className="inline-flex h-10 w-10 items-center justify-center rounded-md text-text-secondary hover:bg-bg-tertiary hover:text-text-primary"
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                  <div className="overflow-y-auto">
                    <MediaFolderTree
                      tree={tree}
                      scope={folderScope}
                      onScopeChange={(s) => {
                        setFolderScope(s);
                        setTreeDrawerOpen(false);
                      }}
                      onCreateFolder={openCreateFolder}
                      onRenameFolder={openRenameFolder}
                      onDeleteFolder={handleDeleteFolder}
                      isLoading={foldersLoading}
                    />
                  </div>
                </div>
              </div>
            )}

            <Card className="min-w-0 flex-1 overflow-hidden p-0">
              <CollectionToolbar
                search={search}
                onSearchChange={setSearch}
                searchPlaceholder={tToolbar('searchPlaceholder')}
                searchAriaLabel={tToolbar('searchAriaLabel')}
                searchTestId="media-search"
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                viewSection="media"
                collapseFiltersOnMobile
                activeFilters={activeFilters}
                filterSheetTitle={tCommon('filters')}
                filters={
                  <>
                    <button
                      type="button"
                      onClick={() => setTreeDrawerOpen(true)}
                      data-testid="media-folder-drawer-toggle"
                      className="inline-flex h-10 max-lg:h-11 items-center gap-1.5 rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-secondary transition-colors hover:text-text-primary lg:hidden"
                    >
                      <PanelLeft className="h-4 w-4" aria-hidden />
                      {tFolders('foldersLabel')}
                    </button>
                    <TypeTabBar
                      widgetsTab={widgetsTab}
                      typeTab={typeTab}
                      onSelectType={(id) => {
                        setWidgetsTab(false);
                        setTypeTab(id);
                      }}
                      onSelectWidgets={() => {
                        setWidgetsTab(true);
                        clearSelection();
                      }}
                      tagFilter={tagFilter}
                      onTagFilter={setTagFilter}
                      allTags={allTags}
                      tTabs={tTabs}
                      tToolbar={tToolbar}
                    />
                  </>
                }
              />

              <MediaFolderBreadcrumb
                scope={folderScope}
                ancestry={ancestry}
                onScopeChange={setFolderScope}
              />

              {checkedIds.size > 0 ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-accent-primary-muted/30 px-4 py-2 text-xs"
                  data-testid="media-bulk-toolbar"
                >
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-medium text-text-primary">
                      {tCommon('selectedCount', { count: checkedIds.size })}
                    </span>
                    {/* Select-all-matching honesty (Phase 5, ADR 192): the
                        header checkbox only reaches loaded/filtered rows
                        (`visible`) — with `hasNextPage` more assets match the
                        current type/tag/folder/search filters than are
                        loaded. `PaginatedMediaAssets` has no total field
                        (cursor-only), so this is an approximate hint, never a
                        fabricated count. */}
                    {(() => {
                      const hint = selectionCoverageHint({
                        selectedCount: checkedIds.size,
                        loadedCount: visible.length,
                        hasMore: hasNextPage,
                      });
                      if (!hint) return null;
                      return (
                        <span
                          className="text-[color:var(--tone-warning-fg)]"
                          data-testid="media-bulk-coverage-hint"
                          role="status"
                        >
                          {hint.kind === 'exact'
                            ? tBulkShared('coverageExact', {
                                selected: hint.selected,
                                total: hint.total,
                              })
                            : tBulkShared('coverageApproximate', {
                                selected: hint.selected,
                              })}
                        </span>
                      );
                    })()}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={openBulkMoveDialog}
                      className="inline-flex items-center gap-1.5 rounded bg-bg-tertiary px-2.5 py-1 font-medium text-text-primary transition-colors hover:bg-bg-secondary"
                      data-testid="media-bulk-move"
                    >
                      <FolderInput className="h-3.5 w-3.5" aria-hidden />
                      {tActions('moveToFolder')}
                    </button>
                    <button
                      type="button"
                      onClick={clearSelection}
                      className="rounded px-2 py-1 font-medium text-text-secondary transition-colors hover:text-text-primary"
                      data-testid="media-bulk-clear"
                    >
                      {tCommon('clear')}
                    </button>
                    <button
                      type="button"
                      onClick={handleBulkDelete}
                      disabled={bulkBusy}
                      className="inline-flex items-center gap-1.5 rounded bg-[color:var(--tone-error-bg)] px-2.5 py-1 font-medium text-[color:var(--tone-error-fg)] transition-colors hover:bg-[color:color-mix(in_oklch,var(--error-500)_24%,transparent)] disabled:opacity-60"
                      data-testid="media-bulk-delete"
                    >
                      {bulkBusy ? tCommon('deleting') : tCommon('delete')}
                    </button>
                  </div>
                </div>
              ) : !isLoading && assets.length > 0 ? (
                <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-text-secondary">
                  <span data-testid="media-count">
                    {visible.length === assets.length
                      ? tCount('allItems', { count: visible.length })
                      : tCount('filtered', { visible: visible.length, total: assets.length })}
                  </span>
                  {(tagFilter !== 'all' || debouncedSearch !== '' || typeTab !== 'all' || folderScope !== ALL_MEDIA_SCOPE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setTagFilter('all');
                        setSearch('');
                        setTypeTab('all');
                        setFolderScope(ALL_MEDIA_SCOPE);
                      }}
                      className="font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
                      data-testid="media-clear-filters"
                    >
                      {tCommon('clearFilters')}
                    </button>
                  )}
                </div>
              ) : null}

              {isLoading ? (
                <div className="flex items-center justify-center py-16">
                  <LoadingSpinner />
                </div>
              ) : assets.length === 0 ? (
                folderScope === ALL_MEDIA_SCOPE ? (
                  <EmptyState onUploadClick={() => setShowDropzone(true)} />
                ) : (
                  <EmptyFolderState onUploadClick={() => setShowDropzone(true)} />
                )
              ) : visible.length === 0 ? (
                <div className="p-10 text-center text-sm text-text-secondary">
                  {tEmpty('noMatch')}
                </div>
              ) : viewMode === 'icons' ? (
                <VirtualMediaGrid
                  assets={visible}
                  onPreview={handlePreview}
                  onRename={handleRename}
                  onDelete={handleDelete}
                  onCopyUrl={handleCopyUrl}
                  onMove={openMoveDialog}
                  onTagClick={setTagFilter}
                  checkedIds={checkedIds}
                  onCheckedChange={toggleChecked}
                  onEndReached={loadMore}
                />
              ) : (
                <>
                  {/* Details is a POINTER view. Its table is `min-w-[45rem]`, so
                      below `lg` every row action (Preview / Copy URL / Move /
                      Rename / Delete) sits outside the scroll viewport — all 30
                      were unreachable at 390px and 768px until 2026-08-01.
                      Below the touch floor the card grid stands in, exactly as
                      `/screens` already resolves Details on a narrow viewport
                      (`isDesktopDetails`). MOBILE.md §4. */}
                  <div className="lg:hidden">
                    <VirtualMediaGrid
                      assets={visible}
                      onPreview={handlePreview}
                      onRename={handleRename}
                      onDelete={handleDelete}
                      onCopyUrl={handleCopyUrl}
                      onMove={openMoveDialog}
                      onTagClick={setTagFilter}
                      checkedIds={checkedIds}
                      onCheckedChange={toggleChecked}
                      onEndReached={loadMore}
                    />
                  </div>
                  {/* Phase 5 (ADR 192): the desktop Details table is now a
                      CSS-grid row layout (`MediaTableHeader` + `MediaTableRow`)
                      instead of a real `<table>` — `WindowVirtualList` mounts
                      each row as an absolutely-positioned `<div>`, which cannot
                      legally be a `<tr>` inside a `<tbody>`. `overflow-x-auto` +
                      the shared `MEDIA_TABLE_MIN_WIDTH_CLASS` preserve the old
                      table's horizontal-scroll safety net at narrow desktop
                      widths (see the class's own doc comment). */}
                  <div className="hidden lg:block">
                    <div className="overflow-x-auto" data-testid="media-table">
                      <div className={MEDIA_TABLE_MIN_WIDTH_CLASS}>
                        <MediaTableHeader
                          sort={sort}
                          onSort={toggleSort}
                          allChecked={tableAllChecked}
                          someChecked={tableSomeChecked}
                          onCheckAllChange={checkAllVisible}
                        />
                        <WindowVirtualList
                          items={visible}
                          estimateSize={64}
                          getKey={(a) => a.id}
                          onEndReached={loadMore}
                          renderItem={(a) => (
                            <MediaTableRow
                              asset={a}
                              onPreview={handlePreview}
                              onRename={handleRename}
                              onDelete={handleDelete}
                              onCopyUrl={handleCopyUrl}
                              onMove={openMoveDialog}
                              onTagClick={setTagFilter}
                              checked={checkedIds.has(a.id)}
                              onCheckedChange={toggleChecked}
                            />
                          )}
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {hasNextPage && !isLoading && (
                <div className="flex justify-center border-t border-border p-4">
                  <Button variant="secondary" onClick={loadMore} disabled={isFetchingNextPage}>
                    {isFetchingNextPage ? tCommon('loading') : tCommon('loadMore')}
                  </Button>
                </div>
              )}
            </Card>
          </div>

          <DragOverlay dropAnimation={null}>
            {activeDragAsset ? <MediaDragOverlay asset={activeDragAsset} /> : null}
          </DragOverlay>
        </DndContext>
      )}

      <MediaPreviewModal asset={previewAsset} open={previewOpen} onOpenChange={setPreviewOpen} />
      <MediaRenameDialog
        asset={renameAsset}
        open={renameOpen}
        onOpenChange={(open) => {
          setRenameOpen(open);
          // The rename dialog upserts the legacy store directly; refetch so
          // the page's query (the source of truth) reflects the new name.
          if (!open) void invalidateMedia();
        }}
      />
      <MediaFolderDialog
        open={folderDialogOpen}
        onOpenChange={setFolderDialogOpen}
        state={folderDialogState}
        onSubmit={submitFolderDialog}
      />
      <MediaMoveDialog
        open={moveDialogOpen}
        onOpenChange={setMoveDialogOpen}
        state={moveDialogState}
        tree={tree}
        onConfirm={confirmMoveDialog}
      />
      <AddStreamDialog
        open={streamDialogOpen}
        onOpenChange={setStreamDialogOpen}
        onAdded={() => {
          // A stream is READY immediately (no worker job) — refetch the list
          // + usage so the new row appears at the top.
          void invalidateMedia();
        }}
      />
      <AddUrlDialog
        open={urlDialogOpen}
        onOpenChange={setUrlDialogOpen}
        onAdded={() => {
          // An embed is READY immediately (no worker job) — refetch the list
          // + usage so the new row appears at the top.
          void invalidateMedia();
        }}
      />
      <ImportContentDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        onImported={() => {
          // A deck source / Canva import lands as a (processing) row — refetch
          // so it appears; the deck flips to ready once the worker converts it.
          void invalidateMedia();
        }}
      />
      {confirmElement}
    </div>
  );
}

interface VirtualMediaGridProps {
  assets: MediaAsset[];
  onPreview: (asset: MediaAsset) => void;
  onRename: (asset: MediaAsset) => void;
  onDelete: (asset: MediaAsset) => void;
  onCopyUrl: (asset: MediaAsset) => void;
  onMove: (asset: MediaAsset) => void;
  onTagClick: (tag: string) => void;
  checkedIds: ReadonlySet<string>;
  onCheckedChange: (asset: MediaAsset, checked: boolean) => void;
  onEndReached: () => void;
}

/**
 * Window-virtualized replacement for a bare `<MediaGrid>` (Phase 5, ADR
 * 192) — mounts only the visible rows-of-N regardless of library size,
 * mirroring how `/screens`' `VirtualScreensList` virtualizes its icons grid:
 * chunk the loaded assets into `columns`-wide rows and hand each row to
 * `WindowVirtualList` as one virtual item. Each card stays individually
 * draggable-onto-folder via `MediaDraggable`, exactly like the
 * non-virtualized grid it replaces. Used both for the Icons view and as the
 * sub-`lg` fallback for the Details view (both rendered the identical
 * `<MediaGrid>` before this change).
 */
function VirtualMediaGrid({
  assets,
  onPreview,
  onRename,
  onDelete,
  onCopyUrl,
  onMove,
  onTagClick,
  checkedIds,
  onCheckedChange,
  onEndReached,
}: VirtualMediaGridProps): JSX.Element {
  const columns = useResponsiveColumns(MEDIA_GRID_BREAKPOINTS);
  const rows = useMemo(() => chunkIntoRows(assets, columns), [assets, columns]);

  return (
    <WindowVirtualList
      items={rows}
      estimateSize={260}
      getKey={(row, i) => 'media-grid-' + (row[0]?.id ?? i)}
      onEndReached={onEndReached}
      endReachedItems={4}
      renderItem={(row, i) => (
        <div
          className={cn(
            'grid gap-4 px-4 pb-4',
            MEDIA_GRID_COL_CLASS[columns] ?? 'grid-cols-1',
            i === 0 && 'pt-4',
          )}
        >
          {row.map((asset) => (
            <MediaDraggable key={asset.id} asset={asset} className="group">
              <MediaCard
                asset={asset}
                onPreview={onPreview}
                onRename={onRename}
                onDelete={onDelete}
                onCopyUrl={onCopyUrl}
                onMove={onMove}
                onTagClick={onTagClick}
                checked={checkedIds.has(asset.id)}
                onCheckedChange={onCheckedChange}
              />
            </MediaDraggable>
          ))}
        </div>
      )}
    />
  );
}

/**
 * Compact storage breakdown for the media header: "X of Y used" with a
 * thin progress bar and an "available / exact %" caption. Reuses the
 * same `usage` prop that already feeds {@link StorageUsageRing} — no
 * extra fetch. For an unlimited plan it drops the available figure and
 * exact percentage (both meaningless) and shows just used / cap.
 */
function StorageUsageSummary({
  usage,
  className,
}: {
  usage: StorageUsage | null;
  className?: string;
}): JSX.Element | null {
  const tStorage = useTranslations('media.storage');
  const tMetrics = useTranslations('dashboard.metrics');
  const locale = useLocale();
  const fmtBytes = useFormatBytes();
  if (!usage) return null;

  const finite = isFiniteByteLimit(usage.limitBytes);
  const usedLabel = fmtBytes(usage.usedBytes);
  const limitLabel = formatByteLimit(usage.limitBytes, tMetrics('unlimited'));
  const available = remainingBytes(usage.usedBytes, usage.limitBytes);
  const exact = finite ? exactStoragePercent(usage.usedBytes, usage.limitBytes) : null;
  const barPercent = Math.min(100, Math.max(0, usage.percentUsed));
  const barColor =
    barPercent >= 90
      ? 'bg-status-error'
      : barPercent >= 75
        ? 'bg-status-warning'
        : 'bg-accent-primary';

  return (
    <div
      className={cn('min-w-[12rem] flex-col gap-1 text-xs', className)}
      data-testid="media-storage-summary"
    >
      <div className="text-text-secondary">
        {tStorage('usedOfLimit', { used: usedLabel, limit: limitLabel })}
      </div>
      {finite && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-border" aria-hidden>
          <div
            className={cn('h-full rounded-full transition-all duration-300', barColor)}
            style={{ width: `${barPercent}%` }}
          />
        </div>
      )}
      <div className="text-text-tertiary" data-testid="media-storage-available">
        {available !== null
          ? tStorage('available', { available: fmtBytes(available) })
          : tStorage('unlimitedNote')}
        {exact !== null
          ? ' · ' +
            tStorage('exactPercent', {
              pct: new Intl.NumberFormat(locale, {
                minimumFractionDigits: 0,
                maximumFractionDigits: 2,
              }).format(exact),
            })
          : ''}
      </div>
    </div>
  );
}

function EmptyState({ onUploadClick }: { onUploadClick: () => void }): JSX.Element {
  const tEmpty = useTranslations('media.empty');
  const tHelp = useTranslations('help');
  return (
    <SharedEmptyState
      testId="media-empty"
      className="border-0 bg-transparent"
      icon={Upload}
      title={tEmpty('firstRunTitle')}
      description={tEmpty('firstRunDescription')}
      primaryCta={{
        label: tEmpty('firstRunPrimaryCta'),
        icon: Upload,
        onClick: onUploadClick,
      }}
      secondaryCta={{
        label: tEmpty('firstRunSecondaryCta'),
        href: '/designs',
      }}
      footer={
        <EmptyStateHelp
          testId="media-empty-help"
          prompt={tHelp('newHere')}
          learnMoreLabel={tHelp('learnMore')}
          learnMoreHref="/help#media"
          tourId="nav"
          tourLabel={tHelp('takeTour')}
        />
      }
    />
  );
}

/** Empty state for a folder/root scope that has no assets yet. */
function EmptyFolderState({ onUploadClick }: { onUploadClick: () => void }): JSX.Element {
  const tFolders = useTranslations('media.folders');
  return (
    <SharedEmptyState
      testId="media-folder-empty"
      className="border-0 bg-transparent"
      icon={FolderInput}
      title={tFolders('emptyFolderTitle')}
      description={tFolders('emptyFolderDescription')}
      primaryCta={{
        label: tFolders('emptyFolderCta'),
        icon: Upload,
        onClick: onUploadClick,
      }}
    />
  );
}

function WidgetsComingSoon(): JSX.Element {
  const tWidgets = useTranslations('media.widgets');
  return (
    <div className="px-4 py-10" data-testid="widgets-coming-soon">
      <div className="mx-auto max-w-2xl text-center">
        <span className="inline-block rounded-full bg-[var(--tone-info-bg)] px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--tone-info-fg)]">
          {tWidgets('badge')}
        </span>
        <h2 className="mt-3 font-display text-xl font-semibold text-text-primary">
          {tWidgets('heading')}
        </h2>
        <p className="mt-2 text-sm text-text-secondary">{tWidgets('intro')}</p>
      </div>
      <ul className="mx-auto mt-6 grid max-w-3xl grid-cols-1 gap-3 sm:grid-cols-2">
        {PLANNED_WIDGET_KINDS.map((kind) => (
          <li
            key={kind.titleKey}
            className="rounded-lg border border-dashed border-border bg-bg-secondary/50 p-4"
          >
            <div className="font-display text-sm font-semibold text-text-primary">
              {tWidgets(kind.titleKey)}
            </div>
            <p className="mt-1 text-xs text-text-secondary">{tWidgets(kind.descriptionKey)}</p>
          </li>
        ))}
      </ul>
      <p className="mx-auto mt-6 max-w-2xl text-center text-xs text-text-tertiary">
        {tWidgets('tracker')}
      </p>
    </div>
  );
}
