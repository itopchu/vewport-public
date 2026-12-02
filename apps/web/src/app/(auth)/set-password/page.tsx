'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { setInitialPassword } from '@/lib/users-api';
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

/**
 * Mandatory "choose a password" step for a federated (Google/Apple) account
 * that has none yet. Vewport keeps no OAuth-only accounts: the dashboard
 * AuthGate redirects here while `user.mustSetPassword` is true, and the user
 * cannot reach the app until they set one. Once set, the api clears the flag
 * and returns the refreshed user, after which we drop them into the dashboard.
 */
export default function SetPasswordPage(): JSX.Element {
  const router = useRouter();
  const t = useTranslations('auth.setPassword');
  const tShared = useTranslations('auth.shared');
  const accessToken = useAuthStore((state) => state.accessToken);
  const user = useAuthStore((state) => state.user);
  const setUser = useAuthStore((state) => state.setUser);

  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // No session -> login. Already has a password -> nothing to do here.
  useEffect(() => {
    if (!accessToken) {
      router.replace('/login');
    } else if (user && !user.mustSetPassword) {
      router.replace('/dashboard');
    }
  }, [accessToken, user, router]);

  const schema = useMemo(
    () =>
      z
        .object({
          password: z
            .string()
            .min(8, tShared('validation.passwordMin'))
            .regex(/[A-Za-z]/, tShared('validation.passwordLetter'))
            .regex(/[0-9]/, tShared('validation.passwordNumber')),
          confirmPassword: z.string().min(1, t('confirmRequired')),
        })
        .refine((d) => d.password === d.confirmPassword, {
          message: t('mismatch'),
          path: ['confirmPassword'],
        }),
    [t, tShared],
  );

  type FormValues = z.infer<typeof schema>;

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: { password: '', confirmPassword: '' },
  });
  const passwordValue = watch('password');

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const updated = await setInitialPassword(values.password);
      setUser(updated);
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

  return (
    <AuthCard title={t('title')} description={t('description')}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="error" title={t('alertError')}>
            {formError}
          </Alert>
        ) : null}

        {user?.email ? (
          <p className="text-sm text-text-secondary">
            {t('signedInAs', { email: user.email })}
          </p>
        ) : null}

        <FormField
          label={t('passwordLabel')}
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
              // Controlled: this form has ONE toggle that also reveals the
              // confirm field below, so the state has to stay on the page.
              visible={showPassword}
              onVisibleChange={setShowPassword}
              error={Boolean(errors.password)}
              data-testid="set-password-input"
              {...register('password')}
            />
          )}
        </FormField>
        <PasswordStrengthChecklist password={passwordValue} />

        <FormField
          label={t('confirmLabel')}
          error={errors.confirmPassword?.message}
          required
        >
          {(fieldProps) => (
            <Input
              {...fieldProps}
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder={t('confirmPlaceholder')}
              error={Boolean(errors.confirmPassword)}
              data-testid="set-password-confirm-input"
              {...register('confirmPassword')}
            />
          )}
        </FormField>

        <Button
          type="submit"
          variant="primary"
          size="md"
          className="w-full"
          disabled={isSubmitting}
          data-testid="set-password-submit"
        >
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
