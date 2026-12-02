'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isAdminTotpChallenge } from '@vewport/shared-types';
import { useAdminAuthStore } from '@/stores/adminAuthStore';
import {
  adminLogin,
  adminVerifyRecovery,
  adminVerifyTotp,
} from '@/lib/admin-auth-api';
import { ApiError } from '@/lib/api-client';
import { formatErrorMessage } from '@/lib/utils';
import { AuthCard } from '@/components/layout/auth-card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { OtpInput } from '@/components/shared/OtpInput';
import { PasswordInput } from '@/components/shared/PasswordInput';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

type Step =
  | { kind: 'credentials' }
  | { kind: 'totp'; challengeToken: string };

/**
 * Platform-admin sign-in (`admin.vewport.com`). A SEPARATE identity from the
 * tenant login: it authenticates against `/v1/admin/auth/*` and stores its
 * session in {@link useAdminAuthStore}, so it never bounces to the tenant
 * `/login`. Copy is English — the console is staff-only (consistent with the
 * Growth tab), so no i18n keys are added.
 *
 * Flow: email + password → on an `AdminTotpChallenge`, a 6-digit code step
 * (with a recovery-code fallback) → on an `AdminSession`, store it and route
 * to TOTP setup (`mustEnrollTotp`) or the console.
 */
export default function AdminLoginPage(): JSX.Element {
  const router = useRouter();
  const accessToken = useAdminAuthStore((s) => s.accessToken);
  const hydrated = useAdminAuthStore((s) => s.hydrated);
  const mustEnrollTotp = useAdminAuthStore((s) => s.mustEnrollTotp);
  const setSession = useAdminAuthStore((s) => s.setSession);

  const [step, setStep] = useState<Step>({ kind: 'credentials' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [code, setCode] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Already signed in → leave the login page for the right destination.
  useEffect(() => {
    if (!hydrated || !accessToken) return;
    router.replace(mustEnrollTotp ? '/admin/setup-2fa' : '/admin');
  }, [hydrated, accessToken, mustEnrollTotp, router]);

  function describe(error: unknown): string {
    if (error instanceof ApiError) {
      if (error.status === 503) {
        return 'Admin login is not enabled on this deployment.';
      }
      if (error.status === 401) {
        return 'Invalid email or password, or this account is locked.';
      }
      return error.message;
    }
    return formatErrorMessage(error);
  }

  async function onSubmitCredentials(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const result = await adminLogin({ email: email.trim(), password });
      if (isAdminTotpChallenge(result)) {
        setStep({ kind: 'totp', challengeToken: result.challengeToken });
        setCode('');
        setRecoveryMode(false);
        setSubmitting(false);
        return;
      }
      setSession(result);
      router.replace(result.mustEnrollTotp ? '/admin/setup-2fa' : '/admin');
    } catch (error: unknown) {
      setFormError(describe(error));
      setSubmitting(false);
    }
  }

  async function submitTotp(codeValue: string): Promise<void> {
    if (submitting || step.kind !== 'totp') return;
    setSubmitting(true);
    setFormError(null);
    try {
      const session = recoveryMode
        ? await adminVerifyRecovery({
            challengeToken: step.challengeToken,
            recoveryCode: codeValue.trim(),
          })
        : await adminVerifyTotp({
            challengeToken: step.challengeToken,
            code: codeValue.replace(/\s/g, ''),
          });
      setSession(session);
      router.replace(session.mustEnrollTotp ? '/admin/setup-2fa' : '/admin');
    } catch (error: unknown) {
      setFormError(describe(error));
      setSubmitting(false);
    }
  }

  async function onSubmitTotp(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!codeValid) return;
    await submitTotp(code);
  }

  const codeValid = recoveryMode
    ? code.trim().length >= 8
    : /^\d{6}$/.test(code.replace(/\s/g, ''));

  if (step.kind === 'totp') {
    return (
      <AuthCard
        title="Two-factor verification"
        description={
          recoveryMode
            ? 'Enter one of your recovery codes.'
            : 'Enter the 6-digit code from your authenticator app.'
        }
        footer={
          <button
            type="button"
            className="text-accent-text hover:underline"
            onClick={() => {
              setRecoveryMode((m) => !m);
              setCode('');
              setFormError(null);
            }}
          >
            {recoveryMode ? 'Use an authenticator code' : 'Use a recovery code'}
          </button>
        }
      >
        <form onSubmit={onSubmitTotp} className="space-y-4" noValidate>
          {formError ? (
            <Alert variant="error" title="Verification failed">
              {formError}
            </Alert>
          ) : null}

          {recoveryMode ? (
            <FormField label="Recovery code" required>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  value={code}
                  onChange={(ev) => setCode(ev.target.value)}
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoCapitalize="off"
                  autoFocus
                  placeholder="XXXX-XXXX"
                  data-testid="admin-totp-input"
                />
              )}
            </FormField>
          ) : (
            <OtpInput
              value={code}
              onChange={setCode}
              onComplete={(c) => void submitTotp(c)}
              autoFocus
              disabled={submitting}
              groupLabel="Authentication code"
              testId="admin-totp-input"
            />
          )}

          <Button
            type="submit"
            variant="primary"
            size="md"
            className="w-full"
            disabled={submitting || !codeValid}
            data-testid="admin-totp-submit"
          >
            {submitting ? (
              <>
                <LoadingSpinner size={16} />
                <span>Verifying…</span>
              </>
            ) : (
              'Verify'
            )}
          </Button>
        </form>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Platform admin"
      description="Sign in to the Vewport staff console."
    >
      <form onSubmit={onSubmitCredentials} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="error" title="Sign-in failed">
            {formError}
          </Alert>
        ) : null}

        <FormField label="Email" required>
          {(fieldProps) => (
            <Input
              {...fieldProps}
              type="email"
              autoComplete="username"
              placeholder="fixture-account-2@example.invalid"
              value={email}
              onChange={(ev) => setEmail(ev.target.value)}
              data-testid="admin-login-email"
            />
          )}
        </FormField>

        <FormField label="Password" required>
          {(fieldProps) => (
            <PasswordInput
              {...fieldProps}
              autoComplete="current-password"
              placeholder="Enter your password"
              // The admin console is English-only by design (reached solely via
              // the desktop admin.vewport.com gateway), so these stay literals.
              showLabel="Show password"
              hideLabel="Hide password"
              value={password}
              onChange={(ev) => setPassword(ev.target.value)}
              data-testid="admin-login-password"
            />
          )}
        </FormField>

        <Button
          type="submit"
          variant="primary"
          size="md"
          className="w-full"
          disabled={submitting || email.trim().length === 0 || password.length === 0}
          data-testid="admin-login-submit"
        >
          {submitting ? (
            <>
              <LoadingSpinner size={16} />
              <span>Signing in…</span>
            </>
          ) : (
            'Sign in'
          )}
        </Button>
      </form>
    </AuthCard>
  );
}
