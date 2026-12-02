'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Clock, Loader2, RotateCcw } from 'lucide-react';
import type { DesignVersion } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { listVersions, restoreVersion } from '@/lib/designs-api';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import { useDesignsStore } from '@/stores/designsStore';
import { useDateFormatter } from '@/hooks/useDateFormatter';

export function VersionHistoryPanel(): JSX.Element {
  const designId = useDesignerStore((s) => s.designId);
  const versionsRefreshToken = useDesignerStore((s) => s.versionsRefreshToken);
  const setExpectedVersion = useDesignerStore((s) => s.setExpectedVersion);
  const setSaveVersionDialogOpen = useDesignerStore(
    (s) => s.setSaveVersionDialogOpen,
  );
  const setAutoSaveStatus = useDesignerStore((s) => s.setAutoSaveStatus);
  const markDirty = useDesignerStore((s) => s.markDirty);
  const upsertDesign = useDesignsStore((s) => s.upsertDesign);
  const engine = useDesignEngine();
  const { formatDateTime } = useDateFormatter();
  const t = useTranslations('designer.history');

  const [versions, setVersions] = useState<DesignVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    if (!designId) return;
    setLoading(true);
    setError(null);
    try {
      const rows = await listVersions(designId);
      setVersions(rows);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load versions';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [designId]);

  // Refetch on mount / design switch (via `refresh` → designId) and when a
  // version row was actually created (`versionsRefreshToken`). Deliberately
  // NOT keyed on canvasVersion (bumps on every edit → refetch churn) or
  // expectedVersion (bumps on the canvas PUT that precedes POST /versions —
  // refetching then races ahead of the insert and shows a stale list).
  useEffect(() => {
    void refresh();
  }, [refresh, versionsRefreshToken]);

  const onRestore = async (version: DesignVersion): Promise<void> => {
    if (!designId || !engine) return;
    setRestoringId(version.id);
    try {
      const fresh = await restoreVersion(designId, version.id);
      if (fresh.canvasData) {
        await engine.deserialize(fresh.canvasData);
      }
      upsertDesign(fresh);
      setExpectedVersion(fresh.currentVersion);
      markDirty(false);
      setAutoSaveStatus({
        kind: 'saved',
        at: Date.now(),
        version: fresh.currentVersion,
      });
      await refresh();
    } catch (err: unknown) {
      setAutoSaveStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Restore failed',
      });
    } finally {
      setRestoringId(null);
    }
  };

  if (!designId) {
    return (
      <div className="p-4 text-sm text-text-tertiary" data-testid="version-history-empty">
        No design selected.
      </div>
    );
  }

  if (loading && versions.length === 0) {
    return (
      <div
        className="flex h-full items-center justify-center text-sm text-text-tertiary"
        data-testid="version-history-loading"
      >
        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
        Loading versions…
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 text-sm text-status-error" data-testid="version-history-error">
        {error}
      </div>
    );
  }

  if (versions.length === 0) {
    return (
      <div className="p-4" data-testid="version-history-empty">
        <p className="text-sm text-text-tertiary">
          No versions saved yet. Save one to create a restore point you can
          roll back to.
        </p>
        <Button
          variant="secondary"
          size="sm"
          className="mt-3 w-full"
          onClick={() => setSaveVersionDialogOpen(true)}
          data-testid="version-history-save"
        >
          {t('saveVersionButton')}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="border-b border-border p-3">
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          onClick={() => setSaveVersionDialogOpen(true)}
          data-testid="version-history-save"
        >
          {t('saveVersionButton')}
        </Button>
      </div>
      <ul
        className="divide-y divide-border"
        data-testid="version-history-list"
      >
        {versions.map((v) => (
          <li
            key={v.id}
            data-testid="version-history-row"
            data-version-number={v.versionNumber}
            className="flex items-start gap-3 p-3"
          >
            <Clock className="h-3.5 w-3.5 mt-1 shrink-0 text-text-tertiary" />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="text-sm font-semibold text-text-primary">
                  v{v.versionNumber}
                </span>
                <span className="text-xs text-text-tertiary">
                  {formatDateTime(v.createdAt)}
                </span>
              </div>
              {v.changeNote && (
                <p className="mt-1 truncate text-xs text-text-secondary">
                  {v.changeNote}
                </p>
              )}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void onRestore(v)}
              disabled={restoringId !== null}
              data-testid="version-history-restore"
            >
              {restoringId === v.id ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
