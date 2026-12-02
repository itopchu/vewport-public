'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  TEMPLATE_CATEGORIES,
  TemplateCategory,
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
import { updateTemplate, type UpdateTemplatePayload } from '@/lib/templates-api';
import { formatErrorMessage } from '@/lib/utils';
import { templateCategoryKey } from '@/lib/format-template-category';

interface EditTemplateDialogProps {
  template: DesignTemplate;
  onClose: () => void;
  onUpdated: (template: DesignTemplate) => void;
}

/**
 * Modal that edits the editable metadata of a user-owned template
 * (name / description / category). Calls PATCH /v1/templates/:id.
 * The canvas snapshot itself is intentionally not editable — to
 * "re-snapshot" a design, save it as a new template and delete the
 * old one.
 */
export function EditTemplateDialog({
  template,
  onClose,
  onUpdated,
}: EditTemplateDialogProps): JSX.Element {
  const t = useTranslations('templates');
  const tCommon = useTranslations('common');
  const tCategory = useTranslations('templates.category');
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description ?? '');
  const [category, setCategory] = useState<TemplateCategory>(template.category);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setError(t('errors.nameRequired'));
      return;
    }
    setSubmitting(true);
    setError(null);
    // Only send fields that actually changed — the API treats absent
    // fields as unchanged, and an empty `description` as "clear it".
    const payload: UpdateTemplatePayload = {};
    if (trimmedName !== template.name) payload.name = trimmedName;
    const newDescription = description.trim();
    if (newDescription !== (template.description ?? '')) {
      payload.description = newDescription;
    }
    if (category !== template.category) payload.category = category;

    if (Object.keys(payload).length === 0) {
      // Nothing to do; close gracefully so the operator isn't stuck.
      onClose();
      return;
    }

    try {
      const updated = await updateTemplate(template.id, payload);
      onUpdated(updated);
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
      <DialogContent className="max-w-md" data-testid="template-edit-dialog">
        <DialogHeader>
          <DialogTitle>{t('edit.title')}</DialogTitle>
          <DialogDescription>{t('edit.description')}</DialogDescription>
        </DialogHeader>

        <label className="mb-3 block text-sm font-medium text-text-secondary">
          {t('fields.name')}
          <Input
            value={name}
            disabled={submitting}
            onChange={(e) => setName(e.target.value)}
            className="mt-1"
            data-testid="template-edit-name"
            autoFocus
          />
        </label>

        <label className="mb-3 block text-sm font-medium text-text-secondary">
          {t('fields.category')}
          <Select
            value={category}
            onChange={(e) => setCategory(e.target.value as TemplateCategory)}
            disabled={submitting}
            className="mt-1"
            data-testid="template-edit-category"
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
            data-testid="template-edit-description"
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
            disabled={submitting}
            data-testid="template-edit-submit"
          >
            {submitting ? tCommon('saving') : t('edit.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
