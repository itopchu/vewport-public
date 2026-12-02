'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { recoverTotp, verifyTotp } from '@/lib/auth-api';
import { ApiError } from '@/lib/api-client';
import { formatErrorMessage } from '@/lib/utils';
import {
  TOTP_CHALLENGE_STORAGE_KEY,
  clearTotpChallenge,
} from '@/lib/totp-challenge';
import { AuthCard } from '@/components/layout/auth-card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { OtpInput } from '@/components/shared/OtpInput';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

function resolveRedirect(target: string | null): string {
  if (!target) return '/dashboard';
  if (!target.startsWith('/') || target.startsWith('//')) return '/dashboard';
  return target;
}

export default function TwoFactorVerifyPage(): JSX.Element {
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useTranslations('auth.twoFactor');
  const tCommon = useTranslations('common');
  const setSession = useAuthStore((s) => s.setSession);
  const redirectTo = resolveRedirect(searchParams.get('redirect'));

  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [value, setValue] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // No challenge in sessionStorage → user hit this page directly or it
  // expired; send them back to sign in.
  useEffect(() => {
    const token = window.sessionStorage.getItem(TOTP_CHALLENGE_STORAGE_KEY);
    if (!token) {
      router.replace('/login');
      return;
    }
    setChallengeToken(token);
  }, [router]);

  const canSubmit = useMemo(() => {
    if (submitting || !challengeToken) return false;
    return mode === 'totp'
      ? /^\d{6}$/.test(value.replace(/\s/g, ''))
      : value.trim().length >= 8;
  }, [submitting, challengeToken, mode, value]);

  async function submitCode(codeValue: string): Promise<void> {
    if (!challengeToken || submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const session =
        mode === 'totp'
          ? await verifyTotp({
              challengeToken,
              code: codeValue.replace(/\s/g, ''),
            })
          : await recoverTotp({
              challengeToken,
              recoveryCode: codeValue.trim(),
            });
      clearTotpChallenge();
      setSession(session);
      router.replace(redirectTo);
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : formatErrorMessage(error);
      setFormError(message);
      setSubmitting(false);
    }
  }

  async function onSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!canSubmit) return;
    await submitCode(value);
  }

  return (
    <AuthCard
      title={t('title')}
      description={mode === 'totp' ? t('descriptionTotp') : t('descriptionRecovery')}
      footer={
        <button
          type="button"
          className="text-accent-text hover:underline"
          onClick={() => {
            setMode((m) => (m === 'totp' ? 'recovery' : 'totp'));
            setValue('');
            setFormError(null);
          }}
        >
          {mode === 'totp' ? t('switchToRecovery') : t('switchToTotp')}
        </button>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="error" title={t('alertError')}>
            {formError}
          </Alert>
        ) : null}

        {mode === 'totp' ? (
          <OtpInput
            value={value}
            onChange={setValue}
            onComplete={(code) => void submitCode(code)}
            autoFocus
            disabled={submitting}
            groupLabel={t('labelTotp')}
            getDigitLabel={(index, total) => tCommon('otpInput.digitLabel', { index, total })}
            testId="totp-input"
          />
        ) : (
          <FormField label={t('labelRecovery')} required>
            {(fieldProps) => (
              <Input
                {...fieldProps}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                inputMode="text"
                autoComplete="one-time-code"
                autoCapitalize="off"
                autoFocus
                placeholder={t('placeholderRecovery')}
                data-testid="totp-input"
              />
            )}
          </FormField>
        )}

        <Button
          type="submit"
          variant="primary"
          size="md"
          className="w-full"
          disabled={!canSubmit}
          data-testid="totp-submit"
        >
          {submitting ? (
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
