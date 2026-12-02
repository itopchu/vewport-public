'use client';

import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { useDesignerStore } from '@/stores/designerStore';
import { useUpdateDesign } from '@/hooks/useDesigns';
import { formatErrorMessage } from '@/lib/utils';
import type { DesignerDataAdapter } from './designer-data-adapter';

interface RenameDesignDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * OPTIONAL data seam (additive). When provided (admin console), the rename
   * routes through `adapter.updateMeta` — the audited, admin-scoped PATCH
   * (admin token, no X-Org-Id) — instead of the tenant `useUpdateDesign`
   * mutation, which would 404 cross-org AND bypass the EDIT_DESIGN audit row.
   */
  adapter?: DesignerDataAdapter;
}

/**
 * Design rename, lifted out of the old menu bar into a focused dialog.
 * The design name now lives only in the topbar breadcrumb (no duplicate
 * inline title in the editor); this is where it gets changed. Optimistic
 * like the prior inline rename — the title flips immediately and rolls
 * back on a failed write.
 */
export function RenameDesignDialog({
  open,
  onOpenChange,
  adapter,
}: RenameDesignDialogProps): JSX.Element {
  const t = useTranslations('designer.menu');
  const designId = useDesignerStore((s) => s.designId);
  const designName = useDesignerStore((s) => s.designName);
  const setDesignName = useDesignerStore((s) => s.setDesignName);
  const updateDesign = useUpdateDesign();
  const [value, setValue] = useState(designName);

  // Reset the field to the canonical name each time the dialog opens.
  useEffect(() => {
    if (open) setValue(designName);
  }, [open, designName]);

  const submit = (): void => {
    const trimmed = value.trim();
    if (!designId || !trimmed || trimmed === designName) {
      onOpenChange(false);
      return;
    }
    const previous = designName;
    setDesignName(trimmed);
    onOpenChange(false);
    const onError = (error: unknown): void => {
      setDesignName(previous);
      notify.error(t('renameFailed', { message: formatErrorMessage(error) }));
    };
    if (adapter) {
      // Admin console: audited, admin-scoped rename (no tenant identity).
      adapter.updateMeta(designId, { name: trimmed }).catch(onError);
      return;
    }
    updateDesign.mutate(
      { id: designId, payload: { name: trimmed } },
      { onError },
    );
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('renameDialogTitle')}</DialogTitle>
          <DialogDescription>{t('renameDialogDescription')}</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label={t('renameAria')}
          maxLength={255}
          data-testid="designer-rename-input"
        />
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t('renameCancel')}
          </Button>
          <Button onClick={submit} data-testid="designer-rename-submit">
            {t('renameConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
