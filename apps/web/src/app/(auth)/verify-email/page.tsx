'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { getMe, verifyEmail } from '@/lib/auth-api';
import { ApiError, apiPostVoid } from '@/lib/api-client';
import { formatErrorMessage } from '@/lib/utils';
import { AuthCard } from '@/components/layout/auth-card';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

type VerificationStatus = 'loading' | 'success' | 'error' | 'invalid';

export default function VerifyEmailPage(): JSX.Element {
  const searchParams = useSearchParams();
  const token = searchParams.get('token');
  const accessToken = useAuthStore((state) => state.accessToken);
  const user = useAuthStore((state) => state.user);

  const t = useTranslations('auth.verifyEmail');
  const tShared = useTranslations('auth.shared');

  const [status, setStatus] = useState<VerificationStatus>(token ? 'loading' : 'invalid');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);

  const hasRun = useRef(false);

  useEffect(() => {
    if (hasRun.current) return;
    if (!token) return;
    hasRun.current = true;

    let cancelled = false;
    const run = async (): Promise<void> => {
      try {
        await verifyEmail({ token });
        // The persisted auth-store user was seeded at login and still says
        // emailVerified: false — refresh it from /auth/me so surfaces like
        // ProfileSettingsCard flip to the verified badge without a re-login.
        // Best-effort: the verification itself already succeeded, and /auth/me
        // is ground truth for whoever is signed in (which may not be the
        // account the token belonged to — getMe cannot mislabel them).
        const { accessToken: liveAccessToken, setUser, setOrganizations } = useAuthStore.getState();
        if (liveAccessToken) {
          try {
            const profile = await getMe();
            if (!cancelled) {
              setUser(profile.user);
              setOrganizations(profile.organizations);
            }
          } catch {
            // Stale badge until next login is acceptable; verification stands.
          }
        }
        if (!cancelled) {
          setStatus('success');
        }
      } catch (error: unknown) {
        if (cancelled) return;
        const message = error instanceof ApiError ? error.message : formatErrorMessage(error);
        setErrorMessage(message);
        setStatus('error');
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleResend = async (): Promise<void> => {
    setResending(true);
    setResendMessage(null);
    setResendError(null);
    try {
      await apiPostVoid('/users/me/resend-verification', undefined);
      setResendMessage(t('resendSuccessMessage'));
    } catch (error: unknown) {
      const message = error instanceof ApiError ? error.message : formatErrorMessage(error);
      setResendError(message);
    } finally {
      setResending(false);
    }
  };

  if (status === 'invalid') {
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

  if (status === 'loading') {
    return (
      <AuthCard title={t('loadingTitle')} description={t('loadingDescription')}>
        <div className="flex items-center justify-center py-6">
          <LoadingSpinner size={28} label={t('loadingSpinnerLabel')} />
        </div>
      </AuthCard>
    );
  }

  if (status === 'success') {
    const ctaHref = accessToken ? '/dashboard' : '/login';
    const ctaLabel = accessToken ? t('successCtaAuthed') : t('successCtaGuest');
    return (
      <AuthCard
        title={t('successTitle')}
        description={t('successDescription')}
      >
        <div className="space-y-4">
          <Alert variant="success" title={t('successAlertTitle')}>
            {user?.email
              ? t.rich('successAlertBodyWithEmail', {
                  email: user.email,
                  b: (chunks) => <span className="font-medium">{chunks}</span>,
                })
              : t('successAlertBodyNoEmail')}
          </Alert>
          <Button asChild variant="primary" size="md" className="w-full">
            <Link href={ctaHref}>{ctaLabel}</Link>
          </Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t('errorTitle')}
      description={t('errorDescription')}
      footer={
        <Link href="/login" className="inline-flex items-center text-accent-text hover:underline max-lg:min-h-11">
          {tShared('backToLogin')}
        </Link>
      }
    >
      <div className="space-y-4">
        <Alert variant="error" title={t('errorAlertTitle')}>
          {errorMessage ?? t('errorAlertFallbackBody')}
        </Alert>

        {resendMessage ? (
          <Alert variant="success" title={t('errorResendSuccessTitle')}>
            {resendMessage}
          </Alert>
        ) : null}

        {resendError ? (
          <Alert variant="error" title={t('errorResendFailureTitle')}>
            {resendError}
          </Alert>
        ) : null}

        {accessToken ? (
          <Button
            type="button"
            variant="primary"
            size="md"
            className="w-full"
            onClick={handleResend}
            disabled={resending}
          >
            {resending ? (
              <>
                <LoadingSpinner size={16} />
                <span>{t('errorBtnResending')}</span>
              </>
            ) : (
              t('errorBtnResend')
            )}
          </Button>
        ) : (
          <Button asChild variant="primary" size="md" className="w-full">
            <Link href="/login">{t('errorBtnRequestNewLink')}</Link>
          </Button>
        )}
      </div>
    </AuthCard>
  );
}
