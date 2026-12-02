'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Power, RefreshCw, ListVideo } from 'lucide-react';
import { ScreenBulkAction, type BulkResult, type Playlist } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Select } from '@/components/shared/select';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { BulkActionBar, type BulkBarAction } from '@/components/shared/BulkActionBar';
import { bulkScreens } from '@/lib/screens-api';
import { listPlaylists } from '@/lib/playlists-api';
import { screensKeys } from '@/hooks/useScreens';
import { selectionCoverageHint } from '@/lib/selection-coverage';
import {
  useBulkSelectionIds,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { useAuthStore } from '@/stores/authStore';
import { useErrorMessage } from '@/hooks/useErrorMessage';

interface ScreensBulkActionsProps {
  /** Rows currently loaded (the current infinite-query page window) — the
   *  ceiling a "select all" can reach without paging further. */
  loadedCount: number;
  /** Fleet-wide count matching the active filters, from the server stats
   *  query — lets the coverage hint state an EXACT gap instead of an
   *  approximate one. */
  totalMatching: number | null;
  /** True when more pages remain (`hasNextPage`). */
  hasMore: boolean;
}

/**
 * Bulk-action surface for the Screens list. Renders the sticky
 * <BulkActionBar> plus the assign-playlist picker dialog, and wires each
 * action to `POST /v1/screens/bulk`. After a successful run it refetches
 * the screens list and clears the selection.
 *
 * Three actions, each wrapping an existing single-screen operation:
 *   - assign-playlist → screensService.assignPlaylist
 *   - force-refresh   → screensService.sendCommand(REFRESH)
 *   - disable         → screensService.update({ enabled: false })
 */
export function ScreensBulkActions({
  loadedCount,
  totalMatching,
  hasMore,
}: ScreensBulkActionsProps): JSX.Element {
  const t = useTranslations('screens.bulk');
  const getErrorMessage = useErrorMessage();

  const selectedIds = useBulkSelectionIds('screens');
  const clearSelection = useBulkSelectionStore((s) => s.clear);
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const coverageHint = selectionCoverageHint({
    selectedCount: selectedIds.length,
    loadedCount,
    totalMatching,
    hasMore,
  });

  const { confirm, confirmElement } = useConfirm();
  const [busy, setBusy] = useState<boolean>(false);
  const [assignOpen, setAssignOpen] = useState<boolean>(false);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [playlistsLoaded, setPlaylistsLoaded] = useState<boolean>(false);

  // Prefetch the playlist options once a selection exists, so the
  // assign-playlist picker opens without a loading flash.
  useEffect(() => {
    if (selectedIds.length === 0 || playlistsLoaded) return;
    let cancelled = false;
    listPlaylists({ pageSize: 100 })
      .then((res) => {
        if (cancelled) return;
        setPlaylists(res.data);
        setPlaylistsLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        // A failed prefetch just leaves the picker empty; the action
        // button stays enabled and surfaces the error on submit.
        setPlaylistsLoaded(true);
      });
    return (): void => {
      cancelled = true;
    };
  }, [selectedIds.length, playlistsLoaded]);

  /** Re-page the screens list + refresh the counters after a mutation so the
   *  list reflects the new state. Invalidating the cluster refetches the
   *  loaded pages (and the stats query) and upserts the fresh rows into the
   *  store — far cheaper at fleet scale than re-pulling every row. */
  const refreshScreens = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: screensKeys.all(orgId) });
  }, [queryClient, orgId]);

  /** Surface a bulk result as a success / partial / error toast. */
  const reportResult = useCallback(
    (result: BulkResult): void => {
      const ok = result.succeeded.length;
      const failed = result.failed.length;
      if (failed === 0) {
        notify.success(t('toast.success', { count: ok }));
      } else if (ok === 0) {
        notify.error(t('toast.failed', { count: failed }));
      } else {
        notify.error(t('toast.partial', { succeeded: ok, failed }));
      }
    },
    [t],
  );

  const runForceRefresh = useCallback(async (): Promise<void> => {
    const count = selectedIds.length;
    if (count === 0) return;
    const ok = await confirm({
      title: t('refresh.confirmTitle'),
      body: t('refresh.confirmBody', { count }),
      confirmLabel: t('refresh.confirmLabel'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await bulkScreens({
        ids: selectedIds,
        action: ScreenBulkAction.FORCE_REFRESH,
      });
      reportResult(result);
      clearSelection('screens');
    } catch (err: unknown) {
      notify.error(t('toast.requestFailed', { message: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  }, [selectedIds, confirm, t, reportResult, clearSelection, getErrorMessage]);

  const runDisable = useCallback(async (): Promise<void> => {
    const count = selectedIds.length;
    if (count === 0) return;
    const ok = await confirm({
      title: t('disable.confirmTitle'),
      body: t('disable.confirmBody', { count }),
      confirmLabel: t('disable.confirmLabel'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await bulkScreens({
        ids: selectedIds,
        action: ScreenBulkAction.DISABLE,
      });
      reportResult(result);
      clearSelection('screens');
      await refreshScreens();
    } catch (err: unknown) {
      notify.error(t('toast.requestFailed', { message: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  }, [selectedIds, confirm, t, reportResult, clearSelection, refreshScreens, getErrorMessage]);

  const runAssignPlaylist = useCallback(
    async (playlistId: string): Promise<void> => {
      const count = selectedIds.length;
      if (count === 0) return;
      setBusy(true);
      try {
        const result = await bulkScreens({
          ids: selectedIds,
          action: ScreenBulkAction.ASSIGN_PLAYLIST,
          playlistId,
        });
        reportResult(result);
        setAssignOpen(false);
        clearSelection('screens');
        await refreshScreens();
      } catch (err: unknown) {
        notify.error(
          t('toast.requestFailed', { message: getErrorMessage(err) }),
        );
      } finally {
        setBusy(false);
      }
    },
    [
      selectedIds,
      reportResult,
      clearSelection,
      refreshScreens,
      t,
      getErrorMessage,
    ],
  );

  const actions: BulkBarAction[] = [
    {
      id: 'assign-playlist',
      label: t('actions.assignPlaylist'),
      icon: ListVideo,
      onSelect: () => setAssignOpen(true),
    },
    {
      id: 'force-refresh',
      label: t('actions.forceRefresh'),
      icon: RefreshCw,
      onSelect: () => void runForceRefresh(),
    },
    {
      id: 'disable',
      label: t('actions.disable'),
      icon: Power,
      destructive: true,
      onSelect: () => void runDisable(),
    },
  ];

  return (
    <>
      <BulkActionBar
        testId="screens-bulk-bar"
        count={selectedIds.length}
        actions={actions}
        busy={busy}
        onClear={() => clearSelection('screens')}
        coverageHint={coverageHint}
      />
      <AssignPlaylistDialog
        open={assignOpen}
        onOpenChange={setAssignOpen}
        playlists={playlists}
        count={selectedIds.length}
        busy={busy}
        onConfirm={(playlistId) => void runAssignPlaylist(playlistId)}
      />
      {confirmElement}
    </>
  );
}

interface AssignPlaylistDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  playlists: Playlist[];
  count: number;
  busy: boolean;
  onConfirm: (playlistId: string) => void;
}

/**
 * Playlist picker for the bulk assign-playlist action. A clear assignment
 * is not offered here — bulk-clearing playlists is a destructive edge
 * case and the per-screen path already covers it.
 */
function AssignPlaylistDialog({
  open,
  onOpenChange,
  playlists,
  count,
  busy,
  onConfirm,
}: AssignPlaylistDialogProps): JSX.Element {
  const t = useTranslations('screens.bulk');
  const tCommon = useTranslations('common');
  const [playlistId, setPlaylistId] = useState<string>('');

  // Reset the picker each time the dialog opens.
  useEffect(() => {
    if (open) setPlaylistId('');
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md" data-testid="screens-bulk-assign-dialog">
        <DialogHeader>
          <DialogTitle>{t('assign.title')}</DialogTitle>
          <DialogDescription>
            {t('assign.description', { count })}
          </DialogDescription>
        </DialogHeader>
        <label className="block text-sm font-medium text-text-secondary">
          {t('assign.playlistLabel')}
          <Select
            className="mt-1"
            value={playlistId}
            disabled={busy}
            onChange={(e) => setPlaylistId(e.target.value)}
            data-testid="screens-bulk-assign-select"
          >
            <option value="" disabled>
              {t('assign.playlistPlaceholder')}
            </option>
            {playlists.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </label>
        {playlists.length === 0 && (
          <p className="text-xs text-text-tertiary" data-testid="screens-bulk-assign-empty">
            {t('assign.noPlaylists')}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {tCommon('cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => onConfirm(playlistId)}
            disabled={busy || playlistId === ''}
            data-testid="screens-bulk-assign-submit"
          >
            {busy ? t('assign.submitBusy') : t('assign.submitIdle')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
