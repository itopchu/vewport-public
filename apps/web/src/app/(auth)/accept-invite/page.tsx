'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { acceptInvite } from '@/lib/auth-api';
import { ApiError } from '@/lib/api-client';
import { isPasswordReusedError } from '@/lib/password-errors';
import { formatErrorMessage } from '@/lib/utils';
import { AuthCard } from '@/components/layout/auth-card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { PasswordInput } from '@/components/shared/PasswordInput';
import { PasswordStrengthChecklist } from '@/components/shared/PasswordStrengthChecklist';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

export default function AcceptInvitePage(): JSX.Element {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token');

  const t = useTranslations('auth.acceptInvite');
  const tShared = useTranslations('auth.shared');

  const setSession = useAuthStore((state) => state.setSession);

  const [formError, setFormError] = useState<string | null>(null);

  const inviteSchema = useMemo(
    () =>
      z.object({
        firstName: z
          .string()
          .min(1, t('validationFirstNameRequired'))
          .max(80, t('validationFirstNameTooLong')),
        lastName: z
          .string()
          .min(1, t('validationLastNameRequired'))
          .max(80, t('validationLastNameTooLong')),
        password: z
          .string()
          .min(8, tShared('validation.passwordMin'))
          .regex(/[A-Za-z]/, tShared('validation.passwordLetter'))
          .regex(/[0-9]/, tShared('validation.passwordNumber')),
      }),
    [t, tShared],
  );

  type InviteFormValues = z.infer<typeof inviteSchema>;

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<InviteFormValues>({
    mode: 'onTouched',
    resolver: zodResolver(inviteSchema),
    defaultValues: { firstName: '', lastName: '', password: '' },
  });
  const passwordValue = watch('password');

  const onSubmit = handleSubmit(async (values) => {
    if (!token) return;
    setFormError(null);
    try {
      const session = await acceptInvite({
        token,
        firstName: values.firstName,
        lastName: values.lastName,
        password: values.password,
      });
      setSession(session);
      router.replace('/dashboard');
    } catch (error: unknown) {
      // The reuse rejection is the one API error we localise: its message is
      // fixed server-side copy, not situational detail, so the catalog can
      // carry it in every locale.
      const message = isPasswordReusedError(error)
        ? tShared('passwordReused')
        : error instanceof ApiError
          ? error.message
          : formatErrorMessage(error);
      setFormError(message);
    }
  });

  if (!token) {
    return (
      <AuthCard
        title={t('invalidTitle')}
        description={t('invalidDescription')}
        footer={
          <Link href="/login" className="text-accent-text hover:underline">
            {tShared('goToLogin')}
          </Link>
        }
      >
        <Alert variant="error" title={tShared('invalidLink')}>
          {t('invalidAlertBody')}
        </Alert>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t('title')}
      description={t('description')}
      footer={
        <>
          {t('footerAlreadyAccepted')}{' '}
          <Link href="/login" className="text-accent-text hover:underline">
            {t('footerLinkSignin')}
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="error" title={t('alertError')}>
            {formError}
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label={t('firstNameLabel')} error={errors.firstName?.message} required>
            {(fieldProps) => (
              <Input
                {...fieldProps}
                type="text"
                autoComplete="given-name"
                placeholder={t('firstNamePlaceholder')}
                error={Boolean(errors.firstName)}
                {...register('firstName')}
              />
            )}
          </FormField>

          <FormField label={t('lastNameLabel')} error={errors.lastName?.message} required>
            {(fieldProps) => (
              <Input
                {...fieldProps}
                type="text"
                autoComplete="family-name"
                placeholder={t('lastNamePlaceholder')}
                error={Boolean(errors.lastName)}
                {...register('lastName')}
              />
            )}
          </FormField>
        </div>

        <FormField
          label={tShared('passwordLabel')}
          hint={tShared('passwordHint')}
          error={errors.password?.message}
          required
        >
          {(fieldProps) => (
            <PasswordInput
              {...fieldProps}
              autoComplete="new-password"
              placeholder={tShared('passwordCreatePlaceholder')}
              showLabel={tShared('showPasswordAria')}
              hideLabel={tShared('hidePasswordAria')}
              error={Boolean(errors.password)}
              {...register('password')}
            />
          )}
        </FormField>
        <PasswordStrengthChecklist password={passwordValue} />

        <Button type="submit" variant="primary" size="md" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? (
            <>
              <LoadingSpinner size={16} />
              <span>{t('btnSubmitting')}</span>
            </>
          ) : (
            t('btnSubmit')
          )}
        </Button>
      </form>
    </AuthCard>
  );
}
