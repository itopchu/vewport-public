'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Mail } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { getMe, logout } from '@/lib/auth-api';
import { resendVerificationEmail } from '@/lib/users-api';
import { ApiError } from '@/lib/api-client';
import { formatErrorMessage } from '@/lib/utils';
import { AuthCard } from '@/components/layout/auth-card';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

/**
 * ADR 196 — the holding page an unverified account lands on. AuthGate funnels
 * every dashboard entry here while `user.emailVerified` is false; TenantGuard
 * enforces the same condition server-side, so this page is UX around a real
 * gate, not the gate itself. Lives in the (auth) group — outside AuthGate — so
 * the redirect cannot loop, and the emailed /verify-email link stays reachable.
 */
export default function VerifyEmailPendingPage(): JSX.Element {
  const router = useRouter();
  const t = useTranslations('auth.verifyEmailPending');

  const user = useAuthStore((state) => state.user);
  const refreshToken = useAuthStore((state) => state.refreshToken);
  const setUser = useAuthStore((state) => state.setUser);
  const setOrganizations = useAuthStore((state) => state.setOrganizations);
  const clear = useAuthStore((state) => state.clear);

  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notYet, setNotYet] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onResend = async (): Promise<void> => {
    setResending(true);
    setError(null);
    setNotYet(false);
    try {
      await resendVerificationEmail();
      setResent(true);
    } catch (err: unknown) {
      const message = err instanceof ApiError ? err.message : formatErrorMessage(err);
      setError(t('resendFailed', { message }));
    } finally {
      setResending(false);
    }
  };

  const onCheck = async (): Promise<void> => {
    setChecking(true);
    setError(null);
    setNotYet(false);
    try {
      const profile = await getMe();
      setUser(profile.user);
      setOrganizations(profile.organizations);
      if (profile.user.emailVerified) {
        router.replace('/dashboard');
        return;
      }
      setNotYet(true);
    } catch (err: unknown) {
      const message = err instanceof ApiError ? err.message : formatErrorMessage(err);
      setError(message);
    } finally {
      setChecking(false);
    }
  };

  const onSignOut = async (): Promise<void> => {
    if (refreshToken) {
      await logout(refreshToken);
    }
    clear();
    router.replace('/login');
  };

  return (
    <AuthCard title={t('title')} description={t('description')}>
      <div className="space-y-4">
        <Alert variant="info" title={t('sentTitle')}>
          {user?.email
            ? t.rich('sentToWithEmail', {
                email: user.email,
                b: (chunks) => <span className="font-medium">{chunks}</span>,
              })
            : t('sentToNoEmail')}
        </Alert>

        {resent ? (
          <Alert variant="success" title={t('resentTitle')}>
            {t('resentBody')}
          </Alert>
        ) : null}

        {notYet ? (
          <Alert variant="warning" title={t('notYetTitle')}>
            {t('notYetBody')}
          </Alert>
        ) : null}

        {error ? (
          <Alert variant="error" title={t('errorTitle')}>
            {error}
          </Alert>
        ) : null}

        <Button
          type="button"
          variant="primary"
          size="md"
          className="w-full"
          onClick={onCheck}
          disabled={checking}
          data-testid="verify-pending-check"
        >
          {checking ? (
            <>
              <LoadingSpinner size={16} />
              <span>{t('checking')}</span>
            </>
          ) : (
            t('check')
          )}
        </Button>

        <Button
          type="button"
          variant="secondary"
          size="md"
          className="w-full"
          onClick={onResend}
          disabled={resending}
          data-testid="verify-pending-resend"
        >
          {resending ? (
            <>
              <LoadingSpinner size={16} />
              <span>{t('resending')}</span>
            </>
          ) : (
            <>
              <Mail className="h-4 w-4" />
              <span>{t('resend')}</span>
            </>
          )}
        </Button>

        <div className="text-center">
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="text-sm text-text-tertiary underline-offset-4 hover:underline max-lg:min-h-11"
            data-testid="verify-pending-signout"
          >
            {t('signOut')}
          </button>
        </div>
      </div>
    </AuthCard>
  );
}
