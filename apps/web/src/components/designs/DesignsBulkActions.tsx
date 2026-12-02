'use client';

import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Trash2, Upload } from 'lucide-react';
import { DesignBulkAction, type BulkResult } from '@vewport/shared-types';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { BulkActionBar, type BulkBarAction } from '@/components/shared/BulkActionBar';
import { bulkDesigns } from '@/lib/designs-api';
import { selectionCoverageHint } from '@/lib/selection-coverage';
import {
  useBulkSelectionIds,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { formatErrorMessage } from '@/lib/utils';

interface DesignsBulkActionsProps {
  /**
   * Refetch the designs list after a successful bulk run. Publish flips
   * `status`; delete drops rows — the page owns the reload.
   */
  onAfterBulk: () => void | Promise<void>;
  /** Rows currently loaded (the visible, filtered set) — the ceiling a
   *  "select all" can reach without paging further. */
  loadedCount: number;
  /** True when more designs match the active filters beyond what's loaded
   *  (`hasNextPage` on the infinite query). Designs has no server total
   *  (`DesignsListPage` is cursor-only), so the coverage hint this drives
   *  is approximate rather than an exact count. */
  hasMore: boolean;
}

/**
 * Bulk-action surface for the Designs list. Renders the sticky
 * <BulkActionBar> and wires each action to `POST /v1/designs/bulk`.
 *
 * Two actions, each wrapping an existing single-design operation:
 *   - publish → designsService.publish
 *   - delete  → designsService.remove
 */
export function DesignsBulkActions({
  onAfterBulk,
  loadedCount,
  hasMore,
}: DesignsBulkActionsProps): JSX.Element {
  const t = useTranslations('designs.bulk');

  const selectedIds = useBulkSelectionIds('designs');
  const clearSelection = useBulkSelectionStore((s) => s.clear);
  const coverageHint = selectionCoverageHint({
    selectedCount: selectedIds.length,
    loadedCount,
    hasMore,
  });

  const { confirm, confirmElement } = useConfirm();
  const [busy, setBusy] = useState<boolean>(false);

  /** Surface a bulk result as a success / partial / error toast. */
  const reportResult = useCallback(
    (result: BulkResult, kind: 'published' | 'deleted'): void => {
      const ok = result.succeeded.length;
      const failed = result.failed.length;
      if (failed === 0) {
        notify.success(t('toast.' + kind, { count: ok }));
      } else if (ok === 0) {
        notify.error(t('toast.failed', { count: failed }));
      } else {
        notify.error(t('toast.partial', { succeeded: ok, failed }));
      }
    },
    [t],
  );

  const run = useCallback(
    async (
      action: DesignBulkAction,
      kind: 'published' | 'deleted',
    ): Promise<void> => {
      const count = selectedIds.length;
      if (count === 0) return;
      setBusy(true);
      try {
        const result = await bulkDesigns({ ids: selectedIds, action });
        reportResult(result, kind);
        clearSelection('designs');
        await onAfterBulk();
      } catch (err: unknown) {
        notify.error(
          t('toast.requestFailed', { message: formatErrorMessage(err) }),
        );
      } finally {
        setBusy(false);
      }
    },
    [selectedIds, reportResult, clearSelection, onAfterBulk, t],
  );

  const handlePublish = useCallback(async (): Promise<void> => {
    const count = selectedIds.length;
    if (count === 0) return;
    const ok = await confirm({
      title: t('publish.confirmTitle'),
      body: t('publish.confirmBody', { count }),
      confirmLabel: t('publish.confirmLabel'),
    });
    if (!ok) return;
    await run(DesignBulkAction.PUBLISH, 'published');
  }, [selectedIds.length, confirm, t, run]);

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
    await run(DesignBulkAction.DELETE, 'deleted');
  }, [selectedIds.length, confirm, t, run]);

  const actions: BulkBarAction[] = [
    {
      id: 'publish',
      label: t('actions.publish'),
      icon: Upload,
      onSelect: () => void handlePublish(),
    },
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
        testId="designs-bulk-bar"
        count={selectedIds.length}
        actions={actions}
        busy={busy}
        onClear={() => clearSelection('designs')}
        coverageHint={coverageHint}
      />
      {confirmElement}
    </>
  );
}
