'use client';

import { useCallback, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { getDesign } from '@/lib/designs-api';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import { useDesignsStore } from '@/stores/designsStore';
import { triggerDesignerSaveNow } from '@/hooks/useAutoSave';
import type { DesignerDataAdapter } from './designer-data-adapter';

interface ConflictResolutionDialogProps {
  designId: string;
  /**
   * OPTIONAL data seam (additive). When provided (admin console), the
   * reload-remote fetch routes through `adapter.loadDesign` (admin token, no
   * X-Org-Id) instead of the tenant `getDesign` — otherwise an admin's only
   * non-destructive recovery would 404 / eject to /login, leaving the
   * destructive "Overwrite with mine" as the sole working action.
   */
  adapter?: DesignerDataAdapter;
}

/**
 * Opens automatically when `autoSaveStatus.kind === 'conflict'`. Offers two
 * actions:
 *   - Reload remote: fetches the latest Design and deserialises it into the
 *     engine, discarding local edits.
 *   - Overwrite with mine: bumps the local expectedVersion to latestVersion
 *     and calls saveNow() to force a save.
 */
export function ConflictResolutionDialog({
  designId,
  adapter,
}: ConflictResolutionDialogProps): JSX.Element {
  const status = useDesignerStore((s) => s.autoSaveStatus);
  const setExpectedVersion = useDesignerStore((s) => s.setExpectedVersion);
  const setAutoSaveStatus = useDesignerStore((s) => s.setAutoSaveStatus);
  const markDirty = useDesignerStore((s) => s.markDirty);
  const upsertDesign = useDesignsStore((s) => s.upsertDesign);
  const engine = useDesignEngine();

  const [busy, setBusy] = useState(false);

  const open = status.kind === 'conflict';
  const latestVersion = status.kind === 'conflict' ? status.latestVersion : 0;

  const reloadRemote = useCallback(async (): Promise<void> => {
    if (!engine) return;
    setBusy(true);
    try {
      const fresh = adapter
        ? await adapter.loadDesign(designId)
        : await getDesign(designId);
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
    } catch (err: unknown) {
      setAutoSaveStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Reload failed',
      });
    } finally {
      setBusy(false);
    }
  }, [
    adapter,
    designId,
    engine,
    markDirty,
    setAutoSaveStatus,
    setExpectedVersion,
    upsertDesign,
  ]);

  const overwriteMine = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      setExpectedVersion(latestVersion);
      setAutoSaveStatus({ kind: 'idle' });
      await triggerDesignerSaveNow();
    } finally {
      setBusy(false);
    }
  }, [latestVersion, setAutoSaveStatus, setExpectedVersion]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) {
          setAutoSaveStatus({ kind: 'idle' });
        }
      }}
    >
      <DialogContent
        hideCloseButton
        data-testid="conflict-resolution-dialog"
        className="max-w-md"
      >
        <DialogHeader>
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-full bg-status-warning/10 text-status-warning">
              <AlertTriangle className="h-[1.125rem] w-[1.125rem]" />
            </div>
            <div className="flex-1">
              <DialogTitle>Someone else edited this design</DialogTitle>
              <DialogDescription>
                The server is at version {latestVersion}, but your edits are
                based on an older version. Choose which version to keep.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <div className="text-sm text-text-secondary">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong className="text-text-primary">Reload remote</strong> —
              discard your unsaved edits and load the latest design.
            </li>
            <li>
              <strong className="text-text-primary">Overwrite with mine</strong>{' '}
              — replace the server version with your current canvas. The other
              user&apos;s changes will be lost.
            </li>
          </ul>
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void reloadRemote()}
            disabled={busy}
            data-testid="conflict-reload-remote"
          >
            Reload remote
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => void overwriteMine()}
            disabled={busy}
            data-testid="conflict-overwrite-mine"
          >
            Overwrite with mine
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
