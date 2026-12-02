'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { resetPassword } from '@/lib/auth-api';
import { ApiError } from '@/lib/api-client';
import { isPasswordReusedError } from '@/lib/password-errors';
import { formatErrorMessage } from '@/lib/utils';
import { AuthCard } from '@/components/layout/auth-card';
import { FormField } from '@/components/shared/form-field';
import { PasswordInput } from '@/components/shared/PasswordInput';
import { PasswordStrengthChecklist } from '@/components/shared/PasswordStrengthChecklist';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

export default function ResetPasswordPage(): JSX.Element {
  const searchParams = useSearchParams();
  const email = searchParams.get('email') ?? '';
  const token = searchParams.get('token') ?? '';

  const t = useTranslations('auth.resetPassword');
  const tShared = useTranslations('auth.shared');

  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const resetSchema = useMemo(
    () =>
      z
        .object({
          newPassword: z
            .string()
            .min(8, tShared('validation.passwordMin'))
            .regex(/[A-Za-z]/, tShared('validation.passwordLetter'))
            .regex(/[0-9]/, tShared('validation.passwordNumber')),
          confirmPassword: z.string().min(1, t('validationConfirmRequired')),
        })
        .refine((data) => data.newPassword === data.confirmPassword, {
          path: ['confirmPassword'],
          message: t('validationPasswordsMismatch'),
        }),
    [t, tShared],
  );

  type ResetFormValues = z.infer<typeof resetSchema>;

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ResetFormValues>({
    mode: 'onTouched',
    resolver: zodResolver(resetSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });
  const newPasswordValue = watch('newPassword');

  const linkInvalid = !email || !token;

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await resetPassword({ email, token, newPassword: values.newPassword });
      setSuccess(true);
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

  if (linkInvalid) {
    return (
      <AuthCard
        title={t('invalidTitle')}
        description={t('invalidDescription')}
        footer={
          <Link href="/forgot-password" className="text-accent-text hover:underline">
            {t('invalidFooterLink')}
          </Link>
        }
      >
        <Alert variant="error" title={t('invalidAlertTitle')}>
          {t('invalidAlertBody')}
        </Alert>
      </AuthCard>
    );
  }

  if (success) {
    return (
      <AuthCard
        title={t('successTitle')}
        description={t('successDescription')}
      >
        <div className="space-y-4">
          <Alert variant="success" title={t('successAlertTitle')}>
            {t('successAlertBody')}
          </Alert>
          <Button asChild variant="primary" size="md" className="w-full">
            <Link href="/login">{t('successBtnLogin')}</Link>
          </Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t('title')}
      description={t('description', { email })}
      footer={
        <Link href="/login" className="inline-flex items-center text-accent-text hover:underline max-lg:min-h-11">
          {tShared('backToLogin')}
        </Link>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="error" title={t('alertError')}>
            {formError}
          </Alert>
        ) : null}

        <FormField
          label={t('newPasswordLabel')}
          hint={tShared('passwordHint')}
          error={errors.newPassword?.message}
          required
        >
          {(fieldProps) => (
            <PasswordInput
              {...fieldProps}
              autoComplete="new-password"
              placeholder={tShared('passwordCreatePlaceholder')}
              showLabel={tShared('showPasswordAria')}
              hideLabel={tShared('hidePasswordAria')}
              error={Boolean(errors.newPassword)}
              {...register('newPassword')}
            />
          )}
        </FormField>
        <PasswordStrengthChecklist password={newPasswordValue} />

        <FormField label={t('confirmPasswordLabel')} error={errors.confirmPassword?.message} required>
          {(fieldProps) => (
            <PasswordInput
              {...fieldProps}
              autoComplete="new-password"
              placeholder={t('confirmPasswordPlaceholder')}
              showLabel={tShared('showPasswordAria')}
              hideLabel={tShared('hidePasswordAria')}
              error={Boolean(errors.confirmPassword)}
              {...register('confirmPassword')}
            />
          )}
        </FormField>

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
