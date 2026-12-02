'use client';

import { useEffect, useMemo } from 'react';
import {
  useFieldArray,
  useForm,
  type SubmitHandler,
} from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Plus, Trash2 } from 'lucide-react';
import type { KioskCatalog } from '@vewport/shared-types';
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
import { Switch } from '@/components/shared/switch';
import {
  useCreateKioskCatalog,
  useUpdateKioskCatalog,
} from '@/hooks/useKioskCatalogs';
import { formatErrorMessage } from '@/lib/utils';

interface KioskCatalogDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: KioskCatalog | null;
}

interface ItemForm {
  name: string;
  /** Major-unit price string (e.g. "3.50"); converted to minor on submit. */
  price: string;
  soldOut: boolean;
}
interface FormValues {
  name: string;
  currency: string;
  items: ItemForm[];
}

const CURRENCIES = ['EUR', 'USD', 'GBP', 'CAD', 'AUD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN'];
const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted';

export function KioskCatalogDialog({
  open,
  onOpenChange,
  catalog,
}: KioskCatalogDialogProps): JSX.Element {
  const t = useTranslations('kiosk.menus.dialog');
  const tMenus = useTranslations('kiosk.menus');
  const tCommon = useTranslations('common');
  const createMutation = useCreateKioskCatalog();
  const updateMutation = useUpdateKioskCatalog();
  const isEdit = catalog !== null;
  const submitting = createMutation.isPending || updateMutation.isPending;

  const defaults: FormValues = useMemo(
    () => ({
      name: catalog?.name ?? '',
      currency: catalog?.currency ?? 'EUR',
      items:
        catalog?.items.map((i) => ({
          name: i.name,
          price: (i.priceMinor / 100).toFixed(2),
          soldOut: i.soldOut,
        })) ?? [{ name: '', price: '', soldOut: false }],
    }),
    [catalog],
  );

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, t('validation.nameRequired')).max(120),
        currency: z.string().length(3),
        items: z
          .array(
            z.object({
              name: z.string().trim().min(1, t('validation.itemName')),
              price: z
                .string()
                .refine((v) => Number.isFinite(Number(v)) && Number(v) >= 0, {
                  message: t('validation.itemPrice'),
                }),
              soldOut: z.boolean(),
            }),
          )
          .min(1, t('validation.itemsMin')),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    control,
    reset,
    watch,
    setValue,
    formState: { errors },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: defaults,
  });
  const { fields, append, remove } = useFieldArray({ control, name: 'items' });

  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const onSubmit: SubmitHandler<FormValues> = async (values) => {
    const payload = {
      name: values.name.trim(),
      currency: values.currency,
      sections: [],
      items: values.items.map((i) => ({
        name: i.name.trim(),
        priceMinor: Math.round(Number(i.price) * 100),
        soldOut: i.soldOut,
      })),
    };
    try {
      if (isEdit && catalog) {
        await updateMutation.mutateAsync({ id: catalog.id, patch: payload });
        notify.success(t('toast.updated', { name: payload.name }));
      } else {
        await createMutation.mutateAsync(payload);
        notify.success(t('toast.created', { name: payload.name }));
      }
      onOpenChange(false);
    } catch (error: unknown) {
      notify.error(t('toast.failed', { message: formatErrorMessage(error) }));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isEdit ? t('editTitle') : t('createTitle')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <FormField label={t('fields.name')} required error={errors.name?.message}>
                {(p) => (
                  <Input
                    {...p}
                    placeholder={t('placeholders.name')}
                    error={Boolean(errors.name)}
                    {...register('name')}
                  />
                )}
              </FormField>
            </div>
            <FormField label={t('fields.currency')}>
              {(p) => (
                <select {...p} className={SELECT_CLASS} {...register('currency')}>
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-sm font-medium text-text-secondary">{t('fields.items')}</p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => append({ name: '', price: '', soldOut: false })}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden />
                {t('addItem')}
              </Button>
            </div>
            {errors.items?.message && (
              <p className="mb-2 text-xs text-status-error">{errors.items.message}</p>
            )}
            <div className="max-h-[20rem] space-y-2 overflow-y-auto pr-1">
              {fields.map((field, idx) => (
                <div
                  key={field.id}
                  className="flex items-center gap-2 rounded-md border border-border bg-bg-secondary p-2"
                >
                  <div className="min-w-0 flex-1">
                    <Input
                      placeholder={t('placeholders.itemName')}
                      error={Boolean(errors.items?.[idx]?.name)}
                      {...register(`items.${idx}.name`)}
                    />
                  </div>
                  <div className="w-24 shrink-0">
                    <Input
                      type="text"
                      inputMode="decimal"
                      placeholder="0.00"
                      error={Boolean(errors.items?.[idx]?.price)}
                      {...register(`items.${idx}.price`)}
                    />
                  </div>
                  <label className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs text-text-tertiary">
                    <Switch
                      checked={watch(`items.${idx}.soldOut`)}
                      onCheckedChange={(v) => setValue(`items.${idx}.soldOut`, v)}
                      label={t('soldOut')}
                    />
                    {t('soldOut')}
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => remove(idx)}
                    aria-label={tMenus('card.remove')}
                    disabled={fields.length <= 1}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? tCommon('saving') : isEdit ? tCommon('save') : t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
