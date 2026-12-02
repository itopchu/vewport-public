'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { saveVersion } from '@/lib/designs-api';
import { triggerDesignerSaveNow } from '@/hooks/useAutoSave';
import { useDesignerStore } from '@/stores/designerStore';

interface SaveVersionDialogProps {
  designId: string;
}

const MAX_NOTE_LENGTH = 1000;

export function SaveVersionDialog({
  designId,
}: SaveVersionDialogProps): JSX.Element {
  const open = useDesignerStore((s) => s.saveVersionDialogOpen);
  const setOpen = useDesignerStore((s) => s.setSaveVersionDialogOpen);
  const bumpVersionsRefresh = useDesignerStore((s) => s.bumpVersionsRefresh);

  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setNote('');
      setError(null);
    }
  }, [open]);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await triggerDesignerSaveNow();
      await saveVersion(designId, {
        changeNote: note.trim().length > 0 ? note.trim() : undefined,
      });
      // Only NOW does the version row exist — signal the History panel to
      // refetch. (The save-now PUT above bumps expectedVersion before the
      // POST lands, so refetching on that alone races ahead of the insert.)
      bumpVersionsRefresh();
      setOpen(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save version';
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
      }}
    >
      <DialogContent data-testid="save-version-dialog" className="max-w-md">
        <DialogHeader>
          <DialogTitle>Save a version</DialogTitle>
          <DialogDescription>
            Create a named snapshot you can restore later. Use this before
            publishing or making risky changes.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <label
            htmlFor="version-note"
            className="text-sm font-medium text-text-primary"
          >
            Change note (optional)
          </label>
          <textarea
            id="version-note"
            data-testid="save-version-note"
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, MAX_NOTE_LENGTH))}
            placeholder="e.g. Added Q3 promo banner"
            rows={3}
            maxLength={MAX_NOTE_LENGTH}
            className="block w-full rounded-md border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none focus:ring-2 focus:ring-accent-primary/40"
          />
          <p className="text-xs text-text-tertiary">
            {note.length} / {MAX_NOTE_LENGTH}
          </p>
        </div>
        {error && (
          <p className="text-sm text-status-error" data-testid="save-version-error">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setOpen(false)}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void submit()}
            disabled={busy}
            data-testid="save-version-submit"
          >
            {busy ? 'Saving…' : 'Save version'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
