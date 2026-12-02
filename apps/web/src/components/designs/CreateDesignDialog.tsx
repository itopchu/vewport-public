'use client';

import { useEffect, useMemo, useState } from 'react';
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
import { FormField } from '@/components/shared/form-field';
import { ApiError } from '@/lib/api-client';
import { useCreateDesign } from '@/hooks/useDesigns';
import { formatErrorMessage } from '@/lib/utils';

interface CreateDesignDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Ratio is the primary anchor. Each preset maps to a reference
// resolution that becomes the design's coordinate space; the player
// scales the whole stage to any screen of the same ratio, so the
// pixels are just the authoring grid, not a hard target. An explicit
// pixel override is still available when an operator needs exact px.
type RatioKey = '_16_9' | '_9_16' | '_1_1' | '_4_3' | '_21_9';

const RATIO_PRESETS: ReadonlyArray<{
  id: '16:9' | '9:16' | '1:1' | '4:3' | '21:9';
  w: number;
  h: number;
  ratioKey: RatioKey;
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

/** Reference resolution for an arbitrary w:h ratio (long side = 1920). */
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

/**
 * Pulls a user-readable name-field error out of an {@link ApiError}.
 *
 * The API surfaces two name-shaped failures:
 *  - 409 CONFLICT: a design with the same name already exists; the
 *    error's `message` IS the user-facing copy.
 *  - 400 VALIDATION_ERROR: class-validator failed; the controller's
 *    validation pipe flattens each constraint into
 *    `"name: <constraint message>"` entries on `details` (string[])
 *    AND uses the first entry as `message`. Anything keyed to `name`
 *    can be hoisted onto the form field; everything else stays in the
 *    toast fallback.
 */
function extractNameFieldMessage(error: ApiError): string | null {
  if (error.code === 'CONFLICT') {
    return error.message;
  }
  if (error.code === 'VALIDATION_ERROR') {
    const details = Array.isArray(error.details) ? error.details : null;
    const nameDetail = details?.find(
      (entry): entry is string =>
        typeof entry === 'string' && entry.startsWith('name:'),
    );
    if (nameDetail) {
      return nameDetail.slice('name:'.length).trim();
    }
  }
  return null;
}

function resolveDimensions(values: FormValues): { w: number; h: number } {
  if (values.mode === 'custom-px') {
    return { w: values.customW ?? 1920, h: values.customH ?? 1080 };
  }
  if (values.mode === 'custom-ratio') {
    return ratioToResolution(values.ratioW ?? 16, values.ratioH ?? 9);
  }
  const preset = RATIO_PRESETS.find((p) => p.id === values.mode);
  return preset ? { w: preset.w, h: preset.h } : { w: 1920, h: 1080 };
}

export function CreateDesignDialog({
  open,
  onOpenChange,
}: CreateDesignDialogProps): JSX.Element {
  const router = useRouter();
  const createDesignMutation = useCreateDesign();
  const t = useTranslations('designs.create');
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
            if (value.ratioW === undefined) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['ratioW'],
                message: t('errors.ratioWRequired'),
              });
            }
            if (value.ratioH === undefined) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['ratioH'],
                message: t('errors.ratioHRequired'),
              });
            }
          }
          if (value.mode === 'custom-px') {
            if (value.customW === undefined) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['customW'],
                message: t('errors.widthRequired'),
              });
            }
            if (value.customH === undefined) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['customH'],
                message: t('errors.heightRequired'),
              });
            }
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

  const mode: Mode = watch('mode');
  const ratioW = watch('ratioW');
  const ratioH = watch('ratioH');
  const resolved = resolveDimensions({
    mode,
    ratioW,
    ratioH,
    customW: watch('customW'),
    customH: watch('customH'),
  } as FormValues);

  useEffect(() => {
    if (!open) {
      setSubmitting(false);
      reset(DEFAULT_VALUES);
    }
  }, [open, reset]);

  const onSubmit: SubmitHandler<FormValues> = async (values) => {
    setSubmitting(true);
    try {
      const { w, h } = resolveDimensions(values);
      const created = await createDesignMutation.mutateAsync({
        name: values.name.trim(),
        width: w,
        height: h,
      });
      notify.success(t('toast.success', { name: created.name }));
      onOpenChange(false);
      router.push(`/designs/${created.id}`);
    } catch (error: unknown) {
      // Surface API failures so the user knows WHY the create failed
      // instead of staring at an unchanged dialog. Three tiers:
      //   1. PLAN_LIMIT_EXCEEDED is already handled globally by the
      //      upgrade-prompt listener — skip the toast to avoid double
      //      messaging (the modal IS the feedback).
      //   2. Name-shaped failures (validation on `name`, CONFLICT) map
      //      to an inline form error on the name field so the user sees
      //      what to fix without leaving the dialog.
      //   3. Everything else falls through to a toast carrying the
      //      API's actual `error.message` (NestJS exception message).
      if (error instanceof ApiError) {
        if (error.code === 'PLAN_LIMIT_EXCEEDED') {
          // Upgrade modal pops via planLimitListener; nothing else to do.
          return;
        }
        const nameMessage = extractNameFieldMessage(error);
        if (nameMessage) {
          setError('name', { type: 'server', message: nameMessage });
          return;
        }
      }
      notify.error(t('toast.failure', { error: formatErrorMessage(error) }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" data-testid="create-design-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <FormField label={t('fields.nameLabel')} required error={errors.name?.message}>
            {(field) => (
              <Input
                {...field}
                {...register('name')}
                placeholder={t('fields.namePlaceholder')}
                autoFocus
                data-testid="create-design-name"
                error={Boolean(errors.name)}
              />
            )}
          </FormField>

          <FormField
            label={t('fields.ratioLabel')}
            error={errors.mode?.message}
          >
            {(field) => (
              <select
                {...field}
                {...register('mode')}
                data-testid="create-design-mode"
                className="flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
              >
                {RATIO_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {t(`ratio.${p.ratioKey}`)}
                  </option>
                ))}
                <option value="custom-ratio">{t('ratio.customRatio')}</option>
                <option value="custom-px">{t('ratio.customPx')}</option>
              </select>
            )}
          </FormField>

          {mode === 'custom-ratio' && (
            <div className="grid grid-cols-2 gap-3">
              <FormField
                label={t('fields.ratioWLabel')}
                required
                error={errors.ratioW?.message}
              >
                {(field) => (
                  <Input
                    {...field}
                    {...register('ratioW')}
                    type="number"
                    min={1}
                    max={100}
                    placeholder="16"
                    data-testid="create-design-ratio-w"
                    error={Boolean(errors.ratioW)}
                  />
                )}
              </FormField>
              <FormField
                label={t('fields.ratioHLabel')}
                required
                error={errors.ratioH?.message}
              >
                {(field) => (
                  <Input
                    {...field}
                    {...register('ratioH')}
                    type="number"
                    min={1}
                    max={100}
                    placeholder="9"
                    data-testid="create-design-ratio-h"
                    error={Boolean(errors.ratioH)}
                  />
                )}
              </FormField>
            </div>
          )}

          {mode === 'custom-px' && (
            <div className="grid grid-cols-2 gap-3">
              <FormField label={t('fields.widthLabel')} required error={errors.customW?.message}>
                {(field) => (
                  <Input
                    {...field}
                    {...register('customW')}
                    type="number"
                    min={W_MIN}
                    max={W_MAX}
                    placeholder="1920"
                    data-testid="create-design-width"
                    error={Boolean(errors.customW)}
                  />
                )}
              </FormField>
              <FormField label={t('fields.heightLabel')} required error={errors.customH?.message}>
                {(field) => (
                  <Input
                    {...field}
                    {...register('customH')}
                    type="number"
                    min={H_MIN}
                    max={H_MAX}
                    placeholder="1080"
                    data-testid="create-design-height"
                    error={Boolean(errors.customH)}
                  />
                )}
              </FormField>
            </div>
          )}

          <p
            className="text-xs text-text-secondary"
            data-testid="create-design-resolution-hint"
          >
            {t('resolutionHint', { w: resolved.w, h: resolved.h })}
          </p>

          {/* Duration intentionally NOT collected here. A design is a
              stable visual; per-playback time is owned by the playlist
              item or schedule that references the design. */}

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              data-testid="create-design-submit"
            >
              {submitting ? t('submitting') : t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
