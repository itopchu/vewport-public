'use client';

import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Trash2 } from 'lucide-react';
import { PlaylistBulkAction, type BulkResult } from '@vewport/shared-types';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { BulkActionBar, type BulkBarAction } from '@/components/shared/BulkActionBar';
import { bulkPlaylists } from '@/lib/playlists-api';
import {
  useBulkSelectionIds,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { usePlaylistsStore } from '@/stores/playlistsStore';
import { formatErrorMessage } from '@/lib/utils';

/**
 * Bulk-action surface for the Playlists list. Renders the sticky
 * <BulkActionBar> and wires the delete action to
 * `POST /v1/playlists/bulk`.
 *
 * One action, wrapping the existing single-playlist operation:
 *   - delete → playlistsService.remove
 */
export function PlaylistsBulkActions(): JSX.Element {
  const t = useTranslations('playlists.bulk');

  const selectedIds = useBulkSelectionIds('playlists');
  const clearSelection = useBulkSelectionStore((s) => s.clear);
  const removeFromStore = usePlaylistsStore((s) => s.removePlaylist);

  const { confirm, confirmElement } = useConfirm();
  const [busy, setBusy] = useState<boolean>(false);

  /** Surface a bulk result as a success / partial / error toast. */
  const reportResult = useCallback(
    (result: BulkResult): void => {
      const ok = result.succeeded.length;
      const failed = result.failed.length;
      if (failed === 0) {
        notify.success(t('toast.deleted', { count: ok }));
      } else if (ok === 0) {
        notify.error(t('toast.failed', { count: failed }));
      } else {
        notify.error(t('toast.partial', { succeeded: ok, failed }));
      }
    },
    [t],
  );

  const handleDelete = useCallback(async (): Promise<void> => {
    const count = selectedIds.length;
    if (count === 0) return;
    const ok = await confirm({
      title: t('confirmTitle'),
      body: t('confirmBody', { count }),
      confirmLabel: t('confirmDelete'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await bulkPlaylists({
        ids: selectedIds,
        action: PlaylistBulkAction.DELETE,
      });
      // Drop the rows that actually deleted; ids that failed stay in
      // the list (and stay selected so the operator can retry).
      for (const id of result.succeeded) removeFromStore(id);
      reportResult(result);
      clearSelection('playlists');
    } catch (err: unknown) {
      notify.error(t('toast.requestFailed', { message: formatErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  }, [selectedIds, confirm, t, removeFromStore, reportResult, clearSelection]);

  const actions: BulkBarAction[] = [
    {
      id: 'delete',
      label: t('actions.delete'),
      icon: Trash2,
      destructive: true,
      onSelect: () => void handleDelete(),
    },
  ];

  return (
    <>
      <BulkActionBar
        testId="playlists-bulk-bar"
        count={selectedIds.length}
        actions={actions}
        busy={busy}
        onClear={() => clearSelection('playlists')}
      />
      {confirmElement}
    </>
  );
}
