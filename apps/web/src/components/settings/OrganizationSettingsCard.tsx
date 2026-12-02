'use client';

import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { Building2, Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { OrgRole } from '@vewport/shared-types';
import { LOCALES, isLocale, type Locale } from '@/i18n/routing';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { sanitizeSlugInput } from '@/lib/slug-input';
import {
  getCurrentOrganization,
  updateOrganization,
  SUPPORTED_TIMEZONES,
  SUPPORTED_LOCALES,
} from '@/lib/organizations-api';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

interface FormValues {
  name: string;
  slug: string;
  timezone: (typeof SUPPORTED_TIMEZONES)[number];
  locale: Locale;
}

// next-intl's `LOCALES` is `readonly ['en', ...]`; zod needs a non-empty
// tuple of literals. Cast preserves the literal union for `z.enum`.
const LOCALE_ENUM = LOCALES as unknown as readonly [Locale, ...Locale[]];

export function OrganizationSettingsCard(): JSX.Element {
  const t = useTranslations('settings.org');
  const tErr = useTranslations('settings.org.errors');
  const tToast = useTranslations('settings.org.toasts');
  const getErrorMessage = useErrorMessage();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);
  const setOrganizations = useAuthStore((state) => state.setOrganizations);

  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const isOwner = activeOrg?.role === OrgRole.OWNER;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, tErr('nameRequired'))
          .max(255, tErr('nameTooLong')),
        slug: z
          .string()
          .trim()
          .toLowerCase()
          .min(2, tErr('slugTooShort'))
          .max(80, tErr('slugTooLong'))
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, tErr('slugPattern')),
        timezone: z.enum(SUPPORTED_TIMEZONES),
        locale: z.enum(LOCALE_ENUM),
      }),
    [tErr],
  );

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: {
      name: '',
      slug: '',
      timezone: 'UTC',
      locale: 'en',
    },
  });

  // react-hook-form's register() returns its own onChange; we wrap it so
  // illegal characters are stripped as the user types, before they ever
  // land in form state. The zod regex still runs on submit for the
  // remaining structural rules (no leading/trailing/consecutive dashes).
  const slugRegister = register('slug');
  const handleSlugChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const cleaned = sanitizeSlugInput(event.target.value);
    if (cleaned !== event.target.value) {
      event.target.value = cleaned;
    }
    setValue('slug', cleaned, { shouldDirty: true, shouldValidate: false });
    void slugRegister.onChange(event);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    getCurrentOrganization()
      .then((d) => {
        if (cancelled) return;
        reset({
          name: d.name,
          slug: d.slug,
          timezone: SUPPORTED_TIMEZONES.includes(d.timezone as never) ? (d.timezone as never) : 'UTC',
          locale: isLocale(d.locale) ? d.locale : 'en',
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof ApiError ? error.message : getErrorMessage(error);
        setLoadError(message);
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrgId, reset, getErrorMessage]);

  const onSubmit = handleSubmit(async (values) => {
    try {
      const updated = await updateOrganization({
        name: values.name.trim(),
        slug: values.slug.trim(),
        timezone: values.timezone,
        locale: values.locale,
      });
      reset({
        name: updated.name,
        slug: updated.slug,
        timezone: SUPPORTED_TIMEZONES.includes(updated.timezone as never)
          ? (updated.timezone as never)
          : 'UTC',
        locale: isLocale(updated.locale) ? updated.locale : 'en',
      });
      // Sync renamed/re-slugged org back into authStore so the topbar +
      // anything that reads activeOrg.slug (pairing URL) reflect it.
      if (activeOrg && (updated.name !== activeOrg.name || updated.slug !== activeOrg.slug)) {
        setOrganizations(
          organizations.map((o) =>
            o.id === updated.id ? { ...o, name: updated.name, slug: updated.slug } : o,
          ),
        );
      }
      notify.success(tToast('updated'));
    } catch (error: unknown) {
      const message = error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(tToast('updateFailed', { message }));
    }
  });

  return (
    <Card data-testid="settings-organization-card" className="lg:col-span-2">
      <CardHeader>
        <div className="flex items-start gap-3">
          <Building2 className="h-6 w-6 shrink-0 text-accent-primary" />
          <div className="min-w-0 flex-1">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
          {!isOwner && (
            <Badge
              tone="neutral"
              size="sm"
              className="shrink-0"
              icon={<Lock className="h-3.5 w-3.5" />}
            >
              {t('ownerOnlyBadge')}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-6">
            <LoadingSpinner size={20} label={t('loading')} />
          </div>
        ) : loadError ? (
          <p className="text-sm text-error-400" role="alert">
            {t('loadError', { message: loadError })}
          </p>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            <FormField label={t('name.label')} error={errors.name?.message} required>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="text"
                  autoComplete="organization"
                  placeholder={t('name.placeholder')}
                  error={Boolean(errors.name)}
                  disabled={!isOwner}
                  data-testid="org-name-input"
                  {...register('name')}
                />
              )}
            </FormField>

            <FormField
              label={t('slug.label')}
              error={errors.slug?.message}
              hint={t('slug.hint')}
              required
            >
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="text"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="url"
                  placeholder={t('slug.placeholder')}
                  error={Boolean(errors.slug)}
                  disabled={!isOwner}
                  data-testid="org-slug-input"
                  {...slugRegister}
                  onChange={handleSlugChange}
                />
              )}
            </FormField>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField label={t('timezone.label')} error={errors.timezone?.message} required>
                {(fieldProps) => (
                  <Select
                    {...fieldProps}
                    disabled={!isOwner}
                    data-testid="org-timezone-select"
                    {...register('timezone')}
                  >
                    {SUPPORTED_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </Select>
                )}
              </FormField>

              <FormField label={t('language.label')} error={errors.locale?.message} required>
                {(fieldProps) => (
                  <Select
                    {...fieldProps}
                    disabled={!isOwner}
                    data-testid="org-locale-select"
                    {...register('locale')}
                  >
                    {SUPPORTED_LOCALES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </Select>
                )}
              </FormField>
            </div>

            {isOwner && (
              <div className="flex justify-end pt-1">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  disabled={!isDirty || isSubmitting}
                  data-testid="org-save-button"
                >
                  {isSubmitting ? (
                    <>
                      <LoadingSpinner size={16} />
                      <span>{t('saving')}</span>
                    </>
                  ) : (
                    t('save')
                  )}
                </Button>
              </div>
            )}
          </form>
        )}
      </CardContent>
    </Card>
  );
}
