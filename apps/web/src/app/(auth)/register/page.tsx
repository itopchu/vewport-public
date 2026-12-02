'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import {
  register as registerAccount,
  getAuthProviders,
  type AuthProviders,
} from '@/lib/auth-api';
import { FederatedAuthButtons } from '@/components/auth/FederatedAuthButtons';
import { LocaleHandoff } from '../locale-handoff';
import { readReferralCode, readSignupAttribution } from '@/lib/signup-attribution';
import { track } from '@/lib/analytics';
import { ApiError } from '@/lib/api-client';
import { formatErrorMessage } from '@/lib/utils';
import { AuthCard } from '@/components/layout/auth-card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { PasswordInput } from '@/components/shared/PasswordInput';
import { PasswordStrengthChecklist } from '@/components/shared/PasswordStrengthChecklist';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

function splitName(value: string | undefined): { firstName?: string; lastName?: string } {
  const trimmed = (value ?? '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return {};
  const parts = trimmed.split(' ');
  if (parts.length === 1) return { firstName: parts[0] };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

export default function RegisterPage(): JSX.Element {
  const router = useRouter();
  const t = useTranslations('auth.register');
  const tShared = useTranslations('auth.shared');
  const accessToken = useAuthStore((state) => state.accessToken);
  const setSession = useAuthStore((state) => state.setSession);

  const [formError, setFormError] = useState<string | null>(null);
  const [providers, setProviders] = useState<AuthProviders | null>(null);

  useEffect(() => {
    if (accessToken) {
      router.replace('/dashboard');
    }
  }, [accessToken, router]);

  // Which federated providers are configured — so "Sign up with Google / Apple"
  // only renders when the api actually has them wired up.
  useEffect(() => {
    let cancelled = false;
    getAuthProviders()
      .then((data) => {
        if (!cancelled) setProviders(data);
      })
      .catch(() => {
        if (!cancelled) setProviders({ local: true });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const registerSchema = useMemo(
    () =>
      z.object({
        email: z
          .string()
          .min(1, tShared('validation.emailRequired'))
          .email(tShared('validation.emailInvalid')),
        password: z
          .string()
          .min(8, tShared('validation.passwordMin'))
          .regex(/[A-Za-z]/, tShared('validation.passwordLetter'))
          .regex(/[0-9]/, tShared('validation.passwordNumber')),
        fullName: z
          .string()
          .max(160, t('validationNameTooLong'))
          .optional()
          .or(z.literal('')),
      }),
    [t, tShared],
  );

  type RegisterFormValues = z.infer<typeof registerSchema>;

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormValues>({
    mode: 'onTouched',
    resolver: zodResolver(registerSchema),
    defaultValues: {
      email: '',
      password: '',
      fullName: '',
    },
  });
  const passwordValue = watch('password');

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const { firstName, lastName } = splitName(values.fullName);
      const attribution = readSignupAttribution();
      const referralCode = readReferralCode(window.location.search);
      const session = await registerAccount({
        email: values.email,
        password: values.password,
        ...(firstName ? { firstName } : {}),
        ...(lastName ? { lastName } : {}),
        ...(attribution ? { attribution } : {}),
        ...(referralCode ? { referralCode } : {}),
      });
      setSession(session);
      track('signup_completed', referralCode ? { referred: true } : undefined);
      router.replace('/dashboard');
    } catch (error: unknown) {
      const message = error instanceof ApiError ? error.message : formatErrorMessage(error);
      setFormError(message);
    }
  });

  return (
    <AuthCard
      title={t('title')}
      description={t('description')}
      footer={
        <>
          {t('footerHasAccount')}{' '}
          <Link href="/login" className="text-accent-text hover:underline">
            {t('footerLinkSignin')}
          </Link>
        </>
      }
    >
      {/* Seed the dashboard locale cookie from a marketing CTA's `?lng=`. */}
      <LocaleHandoff />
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

        <FormField
          label={t('nameLabel')}
          hint={t('nameHint')}
          error={errors.fullName?.message}
        >
          {(fieldProps) => (
            <Input
              {...fieldProps}
              type="text"
              autoComplete="name"
              placeholder={t('namePlaceholder')}
              error={Boolean(errors.fullName)}
              {...register('fullName')}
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

        <FederatedAuthButtons providers={providers} testIdPrefix="register" />

        <p className="text-center text-xs text-text-tertiary">
          {t('termsDisclaimer')}
        </p>
      </form>
    </AuthCard>
  );
}
