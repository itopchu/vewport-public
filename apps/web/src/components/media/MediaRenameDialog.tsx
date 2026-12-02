'use client';

import { useEffect, useState } from 'react';
import type { MediaAsset } from '@vewport/shared-types';
import { notify } from '@/lib/notify';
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
import { updateMedia } from '@/lib/media-api';
import { useMediaStore } from '@/stores/mediaStore';
import { useErrorMessage } from '@/hooks/useErrorMessage';

interface MediaRenameDialogProps {
  asset: MediaAsset | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function MediaRenameDialog({ asset, open, onOpenChange }: MediaRenameDialogProps): JSX.Element | null {
  const tRename = useTranslations('media.rename');
  const tCommon = useTranslations('common');
  const getErrorMessage = useErrorMessage();
  const [name, setName] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (asset) {
      setName(asset.fileName);
      setTagsInput(asset.tags.join(', '));
    }
  }, [asset]);

  if (!asset) return null;

  const handleSave = async (): Promise<void> => {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      notify.error(tRename('validationNameRequired'));
      return;
    }
    const tags = tagsInput
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    setSaving(true);
    try {
      const updated = await updateMedia(asset.id, { fileName: trimmed, tags });
      useMediaStore.getState().upsertAsset(updated);
      notify.success(tRename('toastSuccess'));
      onOpenChange(false);
    } catch (err: unknown) {
      notify.error(tRename('toastFailed', { error: getErrorMessage(err) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tRename('title')}</DialogTitle>
          <DialogDescription>{tRename('description')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="media-rename-name">{tRename('nameLabel')}</Label>
            <Input
              id="media-rename-name"
              data-testid="media-rename-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="media-rename-tags">{tRename('tagsLabel')}</Label>
            <Input
              id="media-rename-tags"
              data-testid="media-rename-tags"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder={tRename('tagsPlaceholder')}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={saving}>
            {tCommon('cancel')}
          </Button>
          <Button onClick={handleSave} disabled={saving} data-testid="media-rename-save">
            {saving ? tCommon('saving') : tCommon('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
