'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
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
import { Select } from '@/components/shared/select';
import { FormField } from '@/components/shared/form-field';
import { useCreateComposition } from '@/hooks/useCompositions';
import { ApiError } from '@/lib/api-client';
import { useCompositionsStore } from '@/stores/compositionsStore';

interface CreateCompositionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const RATIO_PRESETS: ReadonlyArray<{
  id: '16:9' | '9:16' | '1:1' | '4:3' | '21:9';
  w: number;
  h: number;
  ratioKey: '_16_9' | '_9_16' | '_1_1' | '_4_3' | '_21_9';
}> = [
  { id: '16:9', w: 1920, h: 1080, ratioKey: '_16_9' },
  { id: '9:16', w: 1080, h: 1920, ratioKey: '_9_16' },
  { id: '1:1', w: 1080, h: 1080, ratioKey: '_1_1' },
  { id: '4:3', w: 1440, h: 1080, ratioKey: '_4_3' },
  { id: '21:9', w: 2560, h: 1080, ratioKey: '_21_9' },
];

type Mode = (typeof RATIO_PRESETS)[number]['id'] | 'custom-ratio' | 'custom-px';

const REF_LONG_SIDE = 1920;
const W_MIN = 320;
const W_MAX = 7680;
const H_MIN = 240;
const H_MAX = 4320;

function ratioToResolution(rw: number, rh: number): { w: number; h: number } {
  if (rw <= 0 || rh <= 0) return { w: 1920, h: 1080 };
  let w: number;
  let h: number;
  if (rw >= rh) {
    w = REF_LONG_SIDE;
    h = Math.round((REF_LONG_SIDE * rh) / rw);
  } else {
    h = REF_LONG_SIDE;
    w = Math.round((REF_LONG_SIDE * rw) / rh);
  }
  return {
    w: Math.min(W_MAX, Math.max(W_MIN, w)),
    h: Math.min(H_MAX, Math.max(H_MIN, h)),
  };
}

interface FormValues {
  name: string;
  mode: Mode;
  ratioW?: number;
  ratioH?: number;
  customW?: number;
  customH?: number;
}

const DEFAULT_VALUES: FormValues = {
  name: '',
  mode: '16:9',
  ratioW: 16,
  ratioH: 9,
  customW: undefined,
  customH: undefined,
};

type DimensionInputs = Pick<FormValues, 'mode'> &
  Partial<Record<'ratioW' | 'ratioH' | 'customW' | 'customH', unknown>>;

function resolveDimensions(values: DimensionInputs): { w: number; h: number } {
  if (values.mode === 'custom-px') {
    return { w: Number(values.customW ?? 1920), h: Number(values.customH ?? 1080) };
  }
  if (values.mode === 'custom-ratio') {
    return ratioToResolution(Number(values.ratioW ?? 16), Number(values.ratioH ?? 9));
  }
  const preset = RATIO_PRESETS.find((p) => p.id === values.mode);
  return preset ? { w: preset.w, h: preset.h } : { w: 1920, h: 1080 };
}

export function CreateCompositionDialog({
  open,
  onOpenChange,
}: CreateCompositionDialogProps): JSX.Element {
  const router = useRouter();
  const upsert = useCompositionsStore((s) => s.upsertComposition);
  const createCompositionMutation = useCreateComposition();
  const t = useTranslations('compositions.create');
  const tCommon = useTranslations('common');

  const [submitting, setSubmitting] = useState<boolean>(false);

  const formSchema = useMemo(
    () =>
      z
        .object({
          name: z
            .string()
            .trim()
            .min(1, t('errors.nameRequired'))
            .max(255, t('errors.nameMax')),
          mode: z.enum([
            '16:9',
            '9:16',
            '1:1',
            '4:3',
            '21:9',
            'custom-ratio',
            'custom-px',
          ]),
          ratioW: z.coerce.number().int().min(1).max(100).optional(),
          ratioH: z.coerce.number().int().min(1).max(100).optional(),
          customW: z.coerce.number().int().min(W_MIN).max(W_MAX).optional(),
          customH: z.coerce.number().int().min(H_MIN).max(H_MAX).optional(),
        })
        .superRefine((value, ctx) => {
          if (value.mode === 'custom-ratio') {
            if (value.ratioW === undefined)
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ratioW'], message: t('errors.ratioWRequired') });
            if (value.ratioH === undefined)
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ratioH'], message: t('errors.ratioHRequired') });
          }
          if (value.mode === 'custom-px') {
            if (value.customW === undefined)
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customW'], message: t('errors.widthRequired') });
            if (value.customH === undefined)
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customH'], message: t('errors.heightRequired') });
          }
        }),
    [t],
  );

  const {
    register,
    handleSubmit,
    watch,
    reset,
    setError,
    formState: { errors },
  } = useForm<z.input<typeof formSchema>, unknown, FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(formSchema),
    defaultValues: DEFAULT_VALUES,
  });

  const mode = watch('mode');
  const dims = resolveDimensions(watch());

  const onSubmit: SubmitHandler<FormValues> = async (values) => {
    setSubmitting(true);
    try {
      const { w, h } = resolveDimensions(values);
      const created = await createCompositionMutation.mutateAsync({
        name: values.name.trim(),
        canvasW: w,
        canvasH: h,
      });
      upsert(created);
      notify.success(t('toast.success', { name: created.name }));
      reset(DEFAULT_VALUES);
      onOpenChange(false);
      router.push(`/compositions/${created.id}`);
    } catch (error: unknown) {
      if (error instanceof ApiError && error.code === 'CONFLICT') {
        setError('name', { message: error.message });
      } else {
        const message =
          error instanceof ApiError ? error.message : String(error);
        notify.error(t('toast.failure', { error: message }));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={handleSubmit(onSubmit)}
          className="space-y-4"
          data-testid="create-composition-form"
        >
          <FormField label={t('fields.nameLabel')} required error={errors.name?.message}>
            {(field) => (
              <Input
                {...field}
                {...register('name')}
                placeholder={t('fields.namePlaceholder')}
                autoFocus
                data-testid="create-composition-name"
                error={Boolean(errors.name)}
              />
            )}
          </FormField>

          <FormField label={t('fields.ratioLabel')} error={errors.mode?.message}>
            {(field) => (
              <Select {...field} {...register('mode')} data-testid="create-composition-mode">
                {RATIO_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {t(`ratio.${p.ratioKey}`)}
                  </option>
                ))}
                <option value="custom-ratio">{t('ratio.customRatio')}</option>
                <option value="custom-px">{t('ratio.customPx')}</option>
              </Select>
            )}
          </FormField>

          {mode === 'custom-ratio' && (
            <div className="grid grid-cols-2 gap-3">
              <FormField label={t('fields.ratioWLabel')} error={errors.ratioW?.message}>
                {(field) => (
                  <Input {...field} type="number" min={1} max={100} {...register('ratioW')} />
                )}
              </FormField>
              <FormField label={t('fields.ratioHLabel')} error={errors.ratioH?.message}>
                {(field) => (
                  <Input {...field} type="number" min={1} max={100} {...register('ratioH')} />
                )}
              </FormField>
            </div>
          )}

          {mode === 'custom-px' && (
            <div className="grid grid-cols-2 gap-3">
              <FormField label={t('fields.widthLabel')} error={errors.customW?.message}>
                {(field) => (
                  <Input {...field} type="number" min={W_MIN} max={W_MAX} {...register('customW')} />
                )}
              </FormField>
              <FormField label={t('fields.heightLabel')} error={errors.customH?.message}>
                {(field) => (
                  <Input {...field} type="number" min={H_MIN} max={H_MAX} {...register('customH')} />
                )}
              </FormField>
            </div>
          )}

          <p className="text-xs text-text-tertiary" data-testid="create-composition-hint">
            {t('resolutionHint', { w: dims.w, h: dims.h })}
          </p>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={submitting} data-testid="create-composition-submit">
              {submitting ? t('submitting') : t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
