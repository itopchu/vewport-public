'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { Alert } from '@/components/shared/alert';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';

/** Which operation the dialog performs. */
export type FolderDialogMode = 'create' | 'rename';

export interface FolderDialogState {
  mode: FolderDialogMode;
  /** For rename: the target folder id. For create: ignored. */
  folderId?: string;
  /** For create: the parent (`null` ⇒ root). For rename: ignored. */
  parentId?: string | null;
  /** Pre-filled name for rename; empty for create. */
  initialName?: string;
}

interface MediaFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: FolderDialogState | null;
  /**
   * Persists the name. Resolves on success (the dialog closes); rejects with an
   * {@link ApiError} on a 409 (sibling-name clash) so this dialog can surface
   * the clash inline instead of a toast — the operator stays in the dialog and
   * can rename.
   */
  onSubmit: (name: string, state: FolderDialogState) => Promise<void>;
}

/**
 * Create-or-rename folder dialog (RFC §10). Surfaces the server's 409
 * sibling-name clash as an inline error (not a transient toast) so the operator
 * can correct the name without losing context. Other errors fall back to the
 * shared error formatter.
 */
export function MediaFolderDialog({
  open,
  onOpenChange,
  state,
  onSubmit,
}: MediaFolderDialogProps): JSX.Element | null {
  const t = useTranslations('media.folders');
  const tCommon = useTranslations('common');
  const getErrorMessage = useErrorMessage();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && state) {
      setName(state.initialName ?? '');
      setError(null);
    }
  }, [open, state]);

  if (!state) return null;

  const isRename = state.mode === 'rename';

  const handleSave = async (): Promise<void> => {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError(t('validationNameRequired'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit(trimmed, state);
      onOpenChange(false);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 409) {
        setError(t('errorNameClash', { name: trimmed }));
      } else {
        setError(getErrorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="folder-dialog">
        <DialogHeader>
          <DialogTitle>{isRename ? t('renameTitle') : t('createTitle')}</DialogTitle>
          <DialogDescription>
            {isRename ? t('renameDescription') : t('createDescription')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="folder-name">{t('nameLabel')}</Label>
            <Input
              id="folder-name"
              data-testid="folder-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('namePlaceholder')}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !saving) {
                  e.preventDefault();
                  void handleSave();
                }
              }}
            />
          </div>
          {error && (
            <Alert variant="error" data-testid="folder-dialog-error">
              {error}
            </Alert>
          )}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={saving}>
            {tCommon('cancel')}
          </Button>
          <Button onClick={handleSave} disabled={saving} data-testid="folder-dialog-save">
            {saving
              ? tCommon('saving')
              : isRename
                ? tCommon('save')
                : tCommon('creating')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
