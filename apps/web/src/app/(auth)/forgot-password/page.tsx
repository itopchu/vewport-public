'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { forgotPassword } from '@/lib/auth-api';
import { ApiError } from '@/lib/api-client';
import { formatErrorMessage } from '@/lib/utils';
import { AuthCard } from '@/components/layout/auth-card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

export default function ForgotPasswordPage(): JSX.Element {
  const t = useTranslations('auth.forgotPassword');
  const tShared = useTranslations('auth.shared');

  const [formError, setFormError] = useState<string | null>(null);
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);

  const forgotSchema = useMemo(
    () =>
      z.object({
        email: z
          .string()
          .min(1, tShared('validation.emailRequired'))
          .email(tShared('validation.emailInvalid')),
      }),
    [tShared],
  );

  type ForgotFormValues = z.infer<typeof forgotSchema>;

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotFormValues>({
    mode: 'onTouched',
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await forgotPassword({ email: values.email });
      setSubmittedEmail(values.email);
    } catch (error: unknown) {
      const message = error instanceof ApiError ? error.message : formatErrorMessage(error);
      setFormError(message);
    }
  });

  if (submittedEmail) {
    return (
      <AuthCard
        title={t('submittedTitle')}
        description={t('submittedDescription')}
        footer={
          <Link href="/login" className="inline-flex items-center text-accent-text hover:underline max-lg:min-h-11">
            {tShared('backToLogin')}
          </Link>
        }
      >
        <div className="space-y-4">
          <Alert variant="success" title={t('submittedAlertTitle')}>
            {t.rich('submittedAlertBody', {
              email: submittedEmail,
              b: (chunks) => <span className="font-medium">{chunks}</span>,
            })}
          </Alert>
          <p className="text-sm text-text-secondary">
            {t('retryPrompt')}{' '}
            <button
              type="button"
              onClick={() => setSubmittedEmail(null)}
              className="text-accent-text hover:underline"
            >
              {t('retryLink')}
            </button>
            .
          </p>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t('title')}
      description={t('description')}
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

        <FormField label={tShared('emailLabel')} error={errors.email?.message} required>
          {(fieldProps) => (
            <Input
              {...fieldProps}
              type="email"
              autoComplete="email"
              placeholder={tShared('emailPlaceholder')}
              error={Boolean(errors.email)}
              {...register('email')}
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
