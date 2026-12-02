'use client';

import { useEffect, useMemo } from 'react';
import { useForm, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import {
  DEFAULT_KIOSK_THEME,
  KIOSK_TEMPLATES,
  KioskAppSource,
  type KioskApp,
  type KioskTheme,
  type KioskThemeDensity,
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
import { Switch } from '@/components/shared/switch';
import { useCreateKioskApp, useUpdateKioskApp } from '@/hooks/useKioskApps';
import { useKioskCatalogsQuery } from '@/hooks/useKioskCatalogs';
import { formatErrorMessage } from '@/lib/utils';

interface KioskAppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The app being edited, or null to create a new one. */
  app: KioskApp | null;
}

interface FormValues {
  name: string;
  source: KioskAppSource;
  appUrl: string;
  designId: string;
  templateId: string;
  catalogId: string;
  welcomeHeadline: string;
  primaryColor: string;
  accentColor: string;
  density: KioskThemeDensity;
  interactive: boolean;
  allowForms: boolean;
  idleTimeoutSec: number;
}

const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted';

const FALLBACK_PRIMARY = '#4f46e5';
const FALLBACK_ACCENT = '#22d3ee';

export function KioskAppDialog({
  open,
  onOpenChange,
  app,
}: KioskAppDialogProps): JSX.Element {
  const t = useTranslations('kiosk.dialog');
  const tKiosk = useTranslations('kiosk');
  const tCommon = useTranslations('common');
  const createMutation = useCreateKioskApp();
  const updateMutation = useUpdateKioskApp();
  const { data: catalogs } = useKioskCatalogsQuery();
  const isEdit = app !== null;
  const submitting = createMutation.isPending || updateMutation.isPending;

  const defaults: FormValues = useMemo(
    () => ({
      name: app?.name ?? '',
      source: app?.source ?? KioskAppSource.TEMPLATE,
      appUrl: app?.appUrl ?? '',
      designId: app?.designId ?? '',
      templateId: app?.templateId ?? KIOSK_TEMPLATES[0]?.id ?? '',
      catalogId: app?.catalogId ?? '',
      welcomeHeadline: app?.theme?.welcomeHeadline ?? '',
      primaryColor: app?.theme?.primaryColor ?? FALLBACK_PRIMARY,
      accentColor: app?.theme?.accentColor ?? FALLBACK_ACCENT,
      density: app?.theme?.density ?? 'comfortable',
      interactive: app?.interactive ?? true,
      allowForms: app?.allowForms ?? false,
      idleTimeoutSec: app?.idleTimeoutSec ?? 60,
    }),
    [app],
  );

  const schema = useMemo(
    () =>
      z
        .object({
          name: z.string().trim().min(1, t('validation.nameRequired')).max(120),
          source: z.nativeEnum(KioskAppSource),
          appUrl: z.string().trim().optional().default(''),
          designId: z.string().trim().optional().default(''),
          templateId: z.string().trim().optional().default(''),
          catalogId: z.string().trim().optional().default(''),
          welcomeHeadline: z.string().trim().max(160).optional().default(''),
          primaryColor: z.string(),
          accentColor: z.string(),
          density: z.enum(['comfortable', 'compact']),
          interactive: z.boolean(),
          allowForms: z.boolean(),
          idleTimeoutSec: z.coerce.number().int().min(0).max(86400),
        })
        .superRefine((val, ctx) => {
          if (
            (val.source === KioskAppSource.URL ||
              val.source === KioskAppSource.HOSTED) &&
            val.appUrl.length === 0
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['appUrl'],
              message: t('validation.urlRequired'),
            });
          }
          if (val.source === KioskAppSource.DESIGN && val.designId.length === 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['designId'],
              message: t('validation.designRequired'),
            });
          }
          if (val.source === KioskAppSource.TEMPLATE && val.templateId.length === 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['templateId'],
              message: t('validation.templateRequired'),
            });
          }
        }),
    [t],
  );

  const {
    register,
    handleSubmit,
    watch,
    reset,
    setValue,
    formState: { errors },
  } = useForm<z.input<typeof schema>, unknown, FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: defaults,
  });

  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const source = watch('source');
  const interactive = watch('interactive');
  const allowForms = watch('allowForms');
  const showUrl =
    source === KioskAppSource.URL || source === KioskAppSource.HOSTED;
  const showDesign = source === KioskAppSource.DESIGN;
  const showTemplate = source === KioskAppSource.TEMPLATE;

  const onSubmit: SubmitHandler<FormValues> = async (values) => {
    const theme: KioskTheme = {
      ...DEFAULT_KIOSK_THEME,
      welcomeHeadline: values.welcomeHeadline.trim() || null,
      primaryColor: values.primaryColor || null,
      accentColor: values.accentColor || null,
      density: values.density,
    };
    const payload = {
      name: values.name.trim(),
      source: values.source,
      appUrl: showUrl ? values.appUrl.trim() : undefined,
      designId: showDesign ? values.designId.trim() : undefined,
      templateId: showTemplate ? values.templateId : undefined,
      theme: showTemplate ? theme : undefined,
      catalogId: showTemplate && values.catalogId ? values.catalogId : undefined,
      interactive: showTemplate ? true : values.interactive,
      allowForms: values.allowForms,
      idleTimeoutSec: values.idleTimeoutSec,
    };
    try {
      if (isEdit && app) {
        await updateMutation.mutateAsync({ id: app.id, patch: payload });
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
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {showTemplate
              ? isEdit
                ? t('template.editTitle')
                : t('template.createTitle')
              : isEdit
                ? t('editTitle')
                : t('createTitle')}
          </DialogTitle>
          <DialogDescription>
            {showTemplate ? t('template.description') : t('description')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <FormField label={t('fields.name')} required error={errors.name?.message}>
            {(field) => (
              <Input
                {...field}
                placeholder={t('placeholders.name')}
                error={Boolean(errors.name)}
                {...register('name')}
              />
            )}
          </FormField>

          <FormField label={t('fields.source')} error={errors.source?.message} hint={t('fields.sourceHint')}>
            {(field) => (
              <select {...field} className={SELECT_CLASS} {...register('source')}>
                <option value={KioskAppSource.TEMPLATE}>{tKiosk('source.template')}</option>
                <option value={KioskAppSource.URL}>{tKiosk('source.url')}</option>
                <option value={KioskAppSource.HOSTED}>{tKiosk('source.hosted')}</option>
                <option value={KioskAppSource.DESIGN}>{tKiosk('source.design')}</option>
              </select>
            )}
          </FormField>

          {showTemplate && (
            <>
              <FormField label={t('fields.template')} required error={errors.templateId?.message} hint={t('fields.templateHint')}>
                {(field) => (
                  <select {...field} className={SELECT_CLASS} {...register('templateId')}>
                    {KIOSK_TEMPLATES.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                  </select>
                )}
              </FormField>

              <FormField label={t('fields.menu')} error={errors.catalogId?.message} hint={t('fields.menuHint')}>
                {(field) => (
                  <select {...field} className={SELECT_CLASS} {...register('catalogId')}>
                    <option value="">{t('fields.menuNone')}</option>
                    {(catalogs ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                )}
              </FormField>

              <FormField label={t('fields.welcomeHeadline')} error={errors.welcomeHeadline?.message}>
                {(field) => (
                  <Input
                    {...field}
                    placeholder={t('placeholders.welcomeHeadline')}
                    {...register('welcomeHeadline')}
                  />
                )}
              </FormField>

              <div className="grid grid-cols-2 gap-4">
                <FormField label={t('fields.primaryColor')}>
                  {() => (
                    <input
                      type="color"
                      aria-label={t('fields.primaryColor')}
                      className="h-10 w-full cursor-pointer rounded-md border border-border bg-bg-tertiary"
                      {...register('primaryColor')}
                    />
                  )}
                </FormField>
                <FormField label={t('fields.accentColor')}>
                  {() => (
                    <input
                      type="color"
                      aria-label={t('fields.accentColor')}
                      className="h-10 w-full cursor-pointer rounded-md border border-border bg-bg-tertiary"
                      {...register('accentColor')}
                    />
                  )}
                </FormField>
              </div>

              <FormField label={t('fields.density')} hint={t('fields.densityHint')}>
                {(field) => (
                  <select {...field} className={SELECT_CLASS} {...register('density')}>
                    <option value="comfortable">{t('density.comfortable')}</option>
                    <option value="compact">{t('density.compact')}</option>
                  </select>
                )}
              </FormField>
            </>
          )}

          {showUrl && (
            <FormField
              label={t('fields.appUrl')}
              required
              error={errors.appUrl?.message}
              hint={t('fields.appUrlHint')}
            >
              {(field) => (
                <Input
                  {...field}
                  type="url"
                  inputMode="url"
                  placeholder="https://"
                  error={Boolean(errors.appUrl)}
                  {...register('appUrl')}
                />
              )}
            </FormField>
          )}

          {showDesign && (
            <FormField
              label={t('fields.designId')}
              required
              error={errors.designId?.message}
              hint={t('fields.designIdHint')}
            >
              {(field) => (
                <Input
                  {...field}
                  placeholder={t('placeholders.designId')}
                  error={Boolean(errors.designId)}
                  {...register('designId')}
                />
              )}
            </FormField>
          )}

          {!showTemplate && (
            <>
              <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-bg-secondary px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-text-primary">{t('fields.interactive')}</p>
                  <p className="text-xs text-text-tertiary">{t('fields.interactiveHint')}</p>
                </div>
                <Switch
                  checked={interactive}
                  onCheckedChange={(v) => setValue('interactive', v)}
                  label={t('fields.interactive')}
                />
              </div>

              <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-bg-secondary px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-text-primary">{t('fields.allowForms')}</p>
                  <p className="text-xs text-text-tertiary">{t('fields.allowFormsHint')}</p>
                </div>
                <Switch
                  checked={allowForms}
                  onCheckedChange={(v) => setValue('allowForms', v)}
                  label={t('fields.allowForms')}
                />
              </div>
            </>
          )}

          <FormField
            label={t('fields.idleTimeout')}
            error={errors.idleTimeoutSec?.message}
            hint={t('fields.idleTimeoutHint')}
          >
            {(field) => (
              <Input
                {...field}
                type="number"
                inputMode="numeric"
                min={0}
                max={86400}
                error={Boolean(errors.idleTimeoutSec)}
                {...register('idleTimeoutSec')}
              />
            )}
          </FormField>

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
