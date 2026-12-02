'use client';

import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { Briefcase, Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { OrgRole, type OrganizationBusinessProfile } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import {
  getCurrentOrganization,
  updateOrganization,
  COMPANY_SIZE_OPTIONS,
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

/**
 * The business-account form values. Every field is a string for the form
 * (empty = unset); on submit each is trimmed and an empty string is mapped to
 * `null` before the payload is sent, matching `OrganizationBusinessProfile`.
 */
interface FormValues {
  billingEmail: string;
  vatId: string;
  legalName: string;
  industry: string;
  companySize: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  postalCode: string;
  country: string;
}

const EMPTY_FORM: FormValues = {
  billingEmail: '',
  vatId: '',
  legalName: '',
  industry: '',
  companySize: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  postalCode: '',
  country: '',
};

/** Map a stored profile (nulls) into the all-string form shape. */
function profileToForm(profile: OrganizationBusinessProfile | null): FormValues {
  if (!profile) return { ...EMPTY_FORM };
  return {
    billingEmail: profile.billingEmail ?? '',
    vatId: profile.vatId ?? '',
    legalName: profile.legalName ?? '',
    industry: profile.industry ?? '',
    companySize: profile.companySize ?? '',
    addressLine1: profile.addressLine1 ?? '',
    addressLine2: profile.addressLine2 ?? '',
    city: profile.city ?? '',
    postalCode: profile.postalCode ?? '',
    country: profile.country ?? '',
  };
}

/** Trim a form string; empty → null. */
function nullify(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function BusinessProfileCard(): JSX.Element {
  const t = useTranslations('settings.business');
  const tErr = useTranslations('settings.business.errors');
  const tToast = useTranslations('settings.business.toasts');
  const getErrorMessage = useErrorMessage();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);

  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const isOwner = activeOrg?.role === OrgRole.OWNER;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        // Optional email: empty passes; a non-empty value must look like an email.
        billingEmail: z
          .string()
          .trim()
          .refine((v) => v === '' || z.string().email().safeParse(v).success, {
            message: tErr('billingEmailInvalid'),
          }),
        vatId: z.string().trim().max(64, tErr('tooLong')),
        legalName: z.string().trim().max(255, tErr('tooLong')),
        industry: z.string().trim().max(120, tErr('tooLong')),
        companySize: z
          .string()
          .refine((v) => v === '' || COMPANY_SIZE_OPTIONS.includes(v as never), {
            message: tErr('companySizeInvalid'),
          }),
        addressLine1: z.string().trim().max(255, tErr('tooLong')),
        addressLine2: z.string().trim().max(255, tErr('tooLong')),
        city: z.string().trim().max(120, tErr('tooLong')),
        postalCode: z.string().trim().max(32, tErr('tooLong')),
        country: z.string().trim().max(120, tErr('tooLong')),
      }),
    [tErr],
  );

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: EMPTY_FORM,
  });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    getCurrentOrganization()
      .then((d) => {
        if (cancelled) return;
        reset(profileToForm(d.businessProfile));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof ApiError ? error.message : getErrorMessage(error);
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
      const businessProfile: OrganizationBusinessProfile = {
        billingEmail: nullify(values.billingEmail),
        vatId: nullify(values.vatId),
        legalName: nullify(values.legalName),
        industry: nullify(values.industry),
        companySize:
          values.companySize === ''
            ? null
            : (values.companySize as OrganizationBusinessProfile['companySize']),
        addressLine1: nullify(values.addressLine1),
        addressLine2: nullify(values.addressLine2),
        city: nullify(values.city),
        postalCode: nullify(values.postalCode),
        country: nullify(values.country),
      };
      const updated = await updateOrganization({ businessProfile });
      reset(profileToForm(updated.businessProfile));
      notify.success(tToast('updated'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(tToast('updateFailed', { message }));
    }
  });

  return (
    <Card data-testid="settings-business-card" className="lg:col-span-2">
      <CardHeader>
        <div className="flex items-start gap-3">
          <Briefcase className="h-6 w-6 shrink-0 text-accent-primary" />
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
          <p className="text-sm text-status-error" role="alert">
            {t('loadError', { message: loadError })}
          </p>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                label={t('billingEmail.label')}
                error={errors.billingEmail?.message}
                hint={t('billingEmail.hint')}
              >
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    type="email"
                    autoComplete="email"
                    placeholder={t('billingEmail.placeholder')}
                    error={Boolean(errors.billingEmail)}
                    disabled={!isOwner}
                    data-testid="business-billing-email-input"
                    {...register('billingEmail')}
                  />
                )}
              </FormField>

              <FormField label={t('vatId.label')} error={errors.vatId?.message}>
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    type="text"
                    placeholder={t('vatId.placeholder')}
                    error={Boolean(errors.vatId)}
                    disabled={!isOwner}
                    data-testid="business-vat-id-input"
                    {...register('vatId')}
                  />
                )}
              </FormField>

              <FormField label={t('legalName.label')} error={errors.legalName?.message}>
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    type="text"
                    autoComplete="organization"
                    placeholder={t('legalName.placeholder')}
                    error={Boolean(errors.legalName)}
                    disabled={!isOwner}
                    data-testid="business-legal-name-input"
                    {...register('legalName')}
                  />
                )}
              </FormField>

              <FormField label={t('industry.label')} error={errors.industry?.message}>
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    type="text"
                    placeholder={t('industry.placeholder')}
                    error={Boolean(errors.industry)}
                    disabled={!isOwner}
                    data-testid="business-industry-input"
                    {...register('industry')}
                  />
                )}
              </FormField>

              <FormField
                label={t('companySize.label')}
                error={errors.companySize?.message}
              >
                {(fieldProps) => (
                  <Select
                    {...fieldProps}
                    disabled={!isOwner}
                    data-testid="business-company-size-select"
                    {...register('companySize')}
                  >
                    <option value="">{t('companySize.unset')}</option>
                    {COMPANY_SIZE_OPTIONS.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </Select>
                )}
              </FormField>
            </div>

            <fieldset className="space-y-4 border-t border-border pt-4">
              <legend className="text-sm font-medium text-text-secondary">
                {t('addressGroup')}
              </legend>

              <FormField
                label={t('addressLine1.label')}
                error={errors.addressLine1?.message}
              >
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    type="text"
                    autoComplete="address-line1"
                    placeholder={t('addressLine1.placeholder')}
                    error={Boolean(errors.addressLine1)}
                    disabled={!isOwner}
                    data-testid="business-address-line1-input"
                    {...register('addressLine1')}
                  />
                )}
              </FormField>

              <FormField
                label={t('addressLine2.label')}
                error={errors.addressLine2?.message}
              >
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    type="text"
                    autoComplete="address-line2"
                    placeholder={t('addressLine2.placeholder')}
                    error={Boolean(errors.addressLine2)}
                    disabled={!isOwner}
                    data-testid="business-address-line2-input"
                    {...register('addressLine2')}
                  />
                )}
              </FormField>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <FormField label={t('city.label')} error={errors.city?.message}>
                  {(fieldProps) => (
                    <Input
                      {...fieldProps}
                      type="text"
                      autoComplete="address-level2"
                      placeholder={t('city.placeholder')}
                      error={Boolean(errors.city)}
                      disabled={!isOwner}
                      data-testid="business-city-input"
                      {...register('city')}
                    />
                  )}
                </FormField>

                <FormField
                  label={t('postalCode.label')}
                  error={errors.postalCode?.message}
                >
                  {(fieldProps) => (
                    <Input
                      {...fieldProps}
                      type="text"
                      autoComplete="postal-code"
                      placeholder={t('postalCode.placeholder')}
                      error={Boolean(errors.postalCode)}
                      disabled={!isOwner}
                      data-testid="business-postal-code-input"
                      {...register('postalCode')}
                    />
                  )}
                </FormField>

                <FormField label={t('country.label')} error={errors.country?.message}>
                  {(fieldProps) => (
                    <Input
                      {...fieldProps}
                      type="text"
                      autoComplete="country-name"
                      placeholder={t('country.placeholder')}
                      error={Boolean(errors.country)}
                      disabled={!isOwner}
                      data-testid="business-country-input"
                      {...register('country')}
                    />
                  )}
                </FormField>
              </div>
            </fieldset>

            {isOwner && (
              <div className="flex justify-end pt-1">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  disabled={!isDirty || isSubmitting}
                  data-testid="business-save-button"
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
