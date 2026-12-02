'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import {
  TEMPLATE_CATEGORIES,
  TemplateCategory,
} from '@vewport/shared-types';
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
import { FormField } from '@/components/shared/form-field';
import { createTemplate } from '@/lib/templates-api';
import { formatErrorMessage } from '@/lib/utils';

interface SaveAsTemplateDialogProps {
  designId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface FormValues {
  name: string;
  description?: string;
  category: TemplateCategory;
}

const DEFAULT_VALUES: FormValues = {
  name: '',
  description: undefined,
  category: TemplateCategory.ANNOUNCEMENTS,
};

function formatCategory(c: TemplateCategory): string {
  return c.charAt(0) + c.slice(1).toLowerCase();
}

/**
 * Designer dialog for "File -> Save as template..." (Session 6.2 Track A).
 *
 * Uses the same react-hook-form + zodResolver pattern as
 * `AddScreenModal`. On submit, calls `POST /templates` with
 * `fromDesignId` = the current design, which clones the canvas into a
 * new org-scoped template.
 */
export function SaveAsTemplateDialog({
  designId,
  open,
  onOpenChange,
}: SaveAsTemplateDialogProps): JSX.Element {
  const t = useTranslations('designer.template');

  const formSchema = z.object({
    name: z
      .string()
      .trim()
      .min(1, t('nameRequired'))
      .max(255, t('nameMaxLength')),
    description: z
      .string()
      .max(2000, t('descriptionMaxLength'))
      .optional()
      .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
    category: z.nativeEnum(TemplateCategory),
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(formSchema),
    defaultValues: DEFAULT_VALUES,
  });

  useEffect(() => {
    if (!open) {
      reset(DEFAULT_VALUES);
    }
  }, [open, reset]);

  const onSubmit: SubmitHandler<FormValues> = async (values) => {
    try {
      await createTemplate({
        name: values.name,
        description: values.description,
        category: values.category,
        fromDesignId: designId,
      });
      notify.success(t('savedToOrgTemplates'));
      onOpenChange(false);
    } catch (error: unknown) {
      notify.error(formatErrorMessage(error));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="save-as-template-dialog" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('dialogTitle')}</DialogTitle>
          <DialogDescription>{t('dialogDescription')}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={handleSubmit(onSubmit)}
          className="space-y-4"
          noValidate
        >
          <FormField label={t('nameLabel')} required error={errors.name?.message}>
            {(field) => (
              <Input
                {...field}
                placeholder={t('namePlaceholder')}
                error={Boolean(errors.name)}
                data-testid="save-as-template-name"
                {...register('name')}
              />
            )}
          </FormField>

          <FormField
            label={t('descriptionLabel')}
            error={errors.description?.message}
            hint={t('descriptionHint')}
          >
            {(field) => (
              <textarea
                {...field}
                rows={3}
                placeholder={t('descriptionPlaceholder')}
                className="flex min-h-[5rem] w-full rounded-md border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted disabled:cursor-not-allowed disabled:opacity-50"
                data-testid="save-as-template-description"
                {...register('description')}
              />
            )}
          </FormField>

          <FormField
            label={t('categoryLabel')}
            required
            error={errors.category?.message}
          >
            {(field) => (
              <select
                {...field}
                className="flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
                data-testid="save-as-template-category"
                {...register('category')}
              >
                {TEMPLATE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {formatCategory(c)}
                  </option>
                ))}
              </select>
            )}
          </FormField>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              {t('cancelButton')}
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              data-testid="save-as-template-submit"
            >
              {isSubmitting ? t('savingButton') : t('saveTemplateButton')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
