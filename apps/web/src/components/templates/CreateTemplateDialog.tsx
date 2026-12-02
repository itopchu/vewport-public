'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  TEMPLATE_CATEGORIES,
  TemplateCategory,
  type Design,
  type DesignTemplate,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Alert } from '@/components/shared/alert';
import { listDesigns } from '@/lib/designs-api';
import { createTemplate } from '@/lib/templates-api';
import { formatErrorMessage } from '@/lib/utils';
import { templateCategoryKey } from '@/lib/format-template-category';

interface CreateTemplateDialogProps {
  onClose: () => void;
  onCreated: (template: DesignTemplate) => void;
  /** Optional pre-selected design id (e.g. "Save as template" from
   *  /designs). When omitted, the dialog asks the user to pick one. */
  initialDesignId?: string;
}

/**
 * Modal that saves an existing Design as a reusable user-level template.
 * Backend endpoint: POST /v1/templates with { name, category, fromDesignId }.
 */
export function CreateTemplateDialog({
  onClose,
  onCreated,
  initialDesignId,
}: CreateTemplateDialogProps): JSX.Element {
  const t = useTranslations('templates');
  const tCommon = useTranslations('common');
  const tCategory = useTranslations('templates.category');
  const [designs, setDesigns] = useState<Design[] | null>(null);
  const [designsError, setDesignsError] = useState<string | null>(null);
  const [fromDesignId, setFromDesignId] = useState<string>(initialDesignId ?? '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<TemplateCategory>(TemplateCategory.ANNOUNCEMENTS);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const page = await listDesigns({ pageSize: 100 });
        if (cancelled) return;
        setDesigns(page.data);
        // Pre-fill name from the chosen design when there's a default.
        if (initialDesignId) {
          const d = page.data.find((x) => x.id === initialDesignId);
          if (d) setName(d.name);
        }
      } catch (err: unknown) {
        if (cancelled) return;
        setDesignsError(formatErrorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialDesignId]);

  // Auto-fill the name field when the user picks a design and the
  // name field is still untouched.
  useEffect(() => {
    if (!fromDesignId || name.trim().length > 0 || !designs) return;
    const d = designs.find((x) => x.id === fromDesignId);
    if (d) setName(d.name);
  }, [fromDesignId, designs, name]);

  const submit = async (): Promise<void> => {
    if (!fromDesignId) {
      setError(t('errors.pickDesign'));
      return;
    }
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError(t('errors.nameRequired'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const tpl = await createTemplate({
        name: trimmed,
        description: description.trim() || undefined,
        category,
        fromDesignId,
      });
      onCreated(tpl);
    } catch (err: unknown) {
      setError(formatErrorMessage(err));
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
      <DialogContent className="max-w-md" data-testid="template-create-dialog">
        <DialogHeader>
          <DialogTitle>{t('create.title')}</DialogTitle>
          <DialogDescription>{t('create.description')}</DialogDescription>
        </DialogHeader>

        {designsError && (
          <Alert variant="error" className="mb-3">
            {designsError}
          </Alert>
        )}

        <label className="mb-3 block text-sm font-medium text-text-secondary">
          {t('create.sourceDesignLabel')}
          <Select
            value={fromDesignId}
            onChange={(e) => setFromDesignId(e.target.value)}
            disabled={submitting || !designs}
            className="mt-1"
            data-testid="template-create-design-picker"
          >
            <option value="">
              {designs
                ? t('create.sourceDesignPlaceholder')
                : t('create.sourceDesignLoading')}
            </option>
            {designs?.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.width}×{d.height})
              </option>
            ))}
          </Select>
        </label>

        <label className="mb-3 block text-sm font-medium text-text-secondary">
          {t('fields.name')}
          <Input
            value={name}
            disabled={submitting}
            onChange={(e) => setName(e.target.value)}
            className="mt-1"
            placeholder={t('create.namePlaceholder')}
            data-testid="template-create-name"
          />
        </label>

        <label className="mb-3 block text-sm font-medium text-text-secondary">
          {t('fields.category')}
          <Select
            value={category}
            onChange={(e) => setCategory(e.target.value as TemplateCategory)}
            disabled={submitting}
            className="mt-1"
            data-testid="template-create-category"
          >
            {TEMPLATE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {tCategory(templateCategoryKey(c))}
              </option>
            ))}
          </Select>
        </label>

        <label className="mb-3 block text-sm font-medium text-text-secondary">
          {t('fields.description')}{' '}
          <span className="text-text-tertiary">
            {t('fields.descriptionOptional')}
          </span>
          <Input
            value={description}
            disabled={submitting}
            onChange={(e) => setDescription(e.target.value)}
            className="mt-1"
            placeholder={t('fields.descriptionPlaceholder')}
            data-testid="template-create-description"
          />
        </label>

        {error && (
          <Alert variant="error" className="mt-2">
            {error}
          </Alert>
        )}

        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {tCommon('cancel')}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={submitting || !fromDesignId}
            data-testid="template-create-submit"
          >
            {submitting ? tCommon('creating') : t('create.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
