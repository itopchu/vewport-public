'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { DesignTemplate } from '@vewport/shared-types';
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
import { createDesignFromTemplate } from '@/lib/templates-api';

interface UseTemplateDialogProps {
  template: DesignTemplate;
  onClose: () => void;
  onCreated: (designId: string) => void;
}

/**
 * Modal asking for the new design's name, then creating it from the chosen
 * template. On success, calls `onCreated(designId)` so the parent can route
 * to `/designs/:id`.
 */
export function UseTemplateDialog({
  template,
  onClose,
  onCreated,
}: UseTemplateDialogProps): JSX.Element {
  const t = useTranslations('templates');
  const tCommon = useTranslations('common');
  const [name, setName] = useState(template.name);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(template.name);
  }, [template.name]);

  const submit = async (): Promise<void> => {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError(t('errors.nameRequired'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const design = await createDesignFromTemplate(template.id, { name: trimmed });
      onCreated(design.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !submitting) onClose();
      }}
    >
      <DialogContent className="max-w-md" data-testid="template-use-dialog">
        <DialogHeader>
          <DialogTitle>{t('use.title')}</DialogTitle>
          <DialogDescription>{t('use.description')}</DialogDescription>
        </DialogHeader>
        <label className="block text-sm font-medium text-text-secondary">
          {t('use.nameLabel')}
          <Input
            value={name}
            autoFocus
            disabled={submitting}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !submitting) void submit();
            }}
            className="mt-1"
            data-testid="template-use-name"
          />
        </label>
        {error && (
          <p
            className="mt-2 text-sm text-status-error"
            data-testid="template-use-error"
          >
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {tCommon('cancel')}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={submitting}
            data-testid="template-use-submit"
          >
            {submitting ? tCommon('creating') : t('use.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
