'use client';

import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import Link from 'next/link';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Mail,
  UserRound,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { OrgPlan, OrgRole } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { updateProfile, resendVerificationEmail } from '@/lib/users-api';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { Button } from '@/components/shared/button';
import { Badge } from '@/components/shared/badge';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { LanguageSettingsCard } from '@/components/settings/LanguageSettingsCard';

interface FormValues {
  firstName: string;
  lastName: string;
}

const PLAN_LABEL_KEY: Record<OrgPlan, string> = {
  [OrgPlan.FREE]: 'free',
  [OrgPlan.STARTER]: 'starter',
  [OrgPlan.PROFESSIONAL]: 'professional',
  [OrgPlan.CUSTOM]: 'custom',
  // Deprecated legacy tiers still resolve to a label for historical rows.
  [OrgPlan.BUSINESS]: 'business',
  [OrgPlan.ENTERPRISE]: 'enterprise',
};

const ROLE_LABEL_KEY: Record<OrgRole, string> = {
  [OrgRole.OWNER]: 'owner',
  [OrgRole.ADMIN]: 'admin',
  [OrgRole.EDITOR]: 'editor',
  [OrgRole.VIEWER]: 'viewer',
};

export function ProfileSettingsCard(): JSX.Element {
  const t = useTranslations('settings.profile');
  const tToast = useTranslations('settings.profile.toasts');
  const getErrorMessage = useErrorMessage();
  const tBusiness = useTranslations('settings.profile.business');
  const tPlan = useTranslations('settings.profile.business.plan');
  const tRole = useTranslations('settings.profile.business.role');

  const user = useAuthStore((state) => state.user);
  const setUser = useAuthStore((state) => state.setUser);
  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);

  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;

  const [resending, setResending] = useState(false);

  const schema = useMemo(
    () =>
      z.object({
        firstName: z
          .string()
          .trim()
          .min(1, t('firstName.required'))
          .max(100, t('firstName.tooLong')),
        lastName: z
          .string()
          .trim()
          .max(100, t('lastName.tooLong'))
          .optional()
          .or(z.literal(''))
          .default(''),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<z.input<typeof schema>, unknown, FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: {
      firstName: user?.firstName ?? '',
      lastName: user?.lastName ?? '',
    },
  });

  useEffect(() => {
    if (user) {
      reset({
        firstName: user.firstName ?? '',
        lastName: user.lastName ?? '',
      });
    }
  }, [user, reset]);

  const onSubmit = handleSubmit(async (values) => {
    try {
      const updated = await updateProfile({
        firstName: values.firstName.trim(),
        lastName: (values.lastName ?? '').trim(),
      });
      setUser(updated);
      reset({
        firstName: updated.firstName ?? '',
        lastName: updated.lastName ?? '',
      });
      notify.success(tToast('updated'));
    } catch (error: unknown) {
      const message = error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(tToast('updateFailed', { message }));
    }
  });

  const onResend = async (): Promise<void> => {
    setResending(true);
    try {
      await resendVerificationEmail();
      notify.success(tToast('verificationSent'));
    } catch (error: unknown) {
      const message = error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(tToast('verificationFailed', { message }));
    } finally {
      setResending(false);
    }
  };

  return (
    <Card data-testid="settings-profile-card">
      <CardHeader>
        <div className="flex items-center gap-3">
          <UserRound className="h-6 w-6 text-accent-primary" />
          <div className="min-w-0">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label={t('firstName.label')} error={errors.firstName?.message} required>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="text"
                  autoComplete="given-name"
                  placeholder={t('firstName.placeholder')}
                  error={Boolean(errors.firstName)}
                  data-testid="profile-first-name-input"
                  {...register('firstName')}
                />
              )}
            </FormField>

            <FormField label={t('lastName.label')} error={errors.lastName?.message}>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="text"
                  autoComplete="family-name"
                  placeholder={t('lastName.placeholder')}
                  error={Boolean(errors.lastName)}
                  data-testid="profile-last-name-input"
                  {...register('lastName')}
                />
              )}
            </FormField>
          </div>

          <FormField label={t('email.label')}>
            {(fieldProps) => (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Input
                  {...fieldProps}
                  type="email"
                  value={user?.email ?? ''}
                  readOnly
                  disabled
                  className="flex-1"
                  data-testid="profile-email-input"
                />
                {user?.emailVerified ? (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success-500/10 px-2.5 py-1 text-xs font-medium text-success-400"
                    data-testid="profile-email-verified"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {t('email.verifiedBadge')}
                  </span>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onResend}
                    disabled={resending}
                    data-testid="profile-resend-verification"
                  >
                    {resending ? (
                      <>
                        <LoadingSpinner size={14} />
                        <span>{t('email.resending')}</span>
                      </>
                    ) : (
                      <>
                        <Mail className="h-3.5 w-3.5" />
                        <span>{t('email.resendCta')}</span>
                      </>
                    )}
                  </Button>
                )}
              </div>
            )}
          </FormField>

          <div className="flex justify-end pt-1">
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={!isDirty || isSubmitting}
              data-testid="profile-save-button"
            >
              {isSubmitting ? (
                <>
                  <LoadingSpinner size={16} />
                  <span>{t('saveSubmitting')}</span>
                </>
              ) : (
                t('save')
              )}
            </Button>
          </div>
        </form>

        <div className="mt-6 border-t border-border pt-6">
          <LanguageSettingsCard />
        </div>

        {activeOrg && (
          <div
            className="mt-6 border-t border-border pt-6"
            data-testid="profile-business-strip"
          >
            <div className="mb-3 flex items-center gap-2">
              <Building2
                className="h-4 w-4 shrink-0 text-text-tertiary"
                aria-hidden
              />
              <span className="text-sm font-medium text-text-secondary">
                {tBusiness('title')}
              </span>
            </div>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="min-w-0 space-y-1">
                <dt className="text-2xs font-medium uppercase tracking-wider text-text-tertiary">
                  {tBusiness('orgLabel')}
                </dt>
                <dd
                  className="truncate text-sm font-medium text-text-primary"
                  data-testid="profile-business-org-name"
                >
                  {activeOrg.name}
                </dd>
              </div>
              <div className="min-w-0 space-y-1">
                <dt className="text-2xs font-medium uppercase tracking-wider text-text-tertiary">
                  {tBusiness('planLabel')}
                </dt>
                <dd data-testid="profile-business-plan">
                  <Badge tone="brand" size="sm">
                    {tPlan(PLAN_LABEL_KEY[activeOrg.plan])}
                  </Badge>
                </dd>
              </div>
              <div className="min-w-0 space-y-1">
                <dt className="text-2xs font-medium uppercase tracking-wider text-text-tertiary">
                  {tBusiness('roleLabel')}
                </dt>
                <dd data-testid="profile-business-role">
                  <Badge tone="neutral" size="sm">
                    {tRole(ROLE_LABEL_KEY[activeOrg.role])}
                  </Badge>
                </dd>
              </div>
            </dl>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:gap-4">
              <Link
                href="/settings/organization"
                className="inline-flex items-center gap-1 text-sm font-medium text-[color:var(--accent-text)] underline-offset-4 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] max-lg:min-h-11"
                data-testid="profile-business-manage-org-link"
              >
                {tBusiness('manageOrgLink')}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
              <Link
                href="/billing"
                className="inline-flex items-center gap-1 text-sm font-medium text-[color:var(--accent-text)] underline-offset-4 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] max-lg:min-h-11"
                data-testid="profile-business-billing-link"
              >
                {tBusiness('viewPlanLink')}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
