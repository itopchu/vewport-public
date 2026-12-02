'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { notify } from '@/lib/notify';
import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { deleteAccount } from '@/lib/users-api';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { useAuthStore } from '@/stores/authStore';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/shared/dialog';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { OtpInput } from '@/components/shared/OtpInput';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

export function DeleteAccountCard(): JSX.Element {
  const t = useTranslations('settings.deleteAccount');
  const tCommon = useTranslations('common');
  const getErrorMessage = useErrorMessage();
  const router = useRouter();
  const accountEmail = useAuthStore((state) => state.user?.email ?? '');
  const totpEnabled = useAuthStore((state) => state.user?.totpEnabled ?? false);

  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpMode, setTotpMode] = useState<'totp' | 'recovery'>('totp');
  const [totpCode, setTotpCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const emailMatches =
    email.trim().toLowerCase() === accountEmail.trim().toLowerCase() &&
    accountEmail.length > 0;
  const totpSatisfied =
    !totpEnabled ||
    (totpMode === 'totp'
      ? /^\d{6}$/.test(totpCode.trim())
      : totpCode.trim().length >= 8);
  const canSubmit =
    emailMatches && password.length > 0 && totpSatisfied && !submitting;

  const reset = (): void => {
    setEmail('');
    setPassword('');
    setTotpMode('totp');
    setTotpCode('');
    setError(null);
    setSubmitting(false);
  };

  const handleOpenChange = (next: boolean): void => {
    if (submitting) return;
    setOpen(next);
    if (!next) reset();
  };

  const onConfirm = async (codeOverride?: string): Promise<void> => {
    const code = codeOverride ?? totpCode;
    const satisfied =
      !totpEnabled ||
      (totpMode === 'totp'
        ? /^\d{6}$/.test(code.trim())
        : code.trim().length >= 8);
    if (!emailMatches || password.length === 0 || !satisfied || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await deleteAccount({
        password,
        confirmEmail: email.trim(),
        ...(totpEnabled ? { totpCode: code.trim() } : {}),
      });
      // Server-side tokens are already revoked and the account is locked out;
      // drop the local session and bounce to login (mirrors sign-out).
      useAuthStore.getState().clear();
      notify.success(t('toasts.deleted'));
      router.replace('/login');
    } catch (err: unknown) {
      const message =
        err instanceof ApiError ? err.message : getErrorMessage(err);
      setError(message);
      notify.error(t('toasts.failed', { message }));
      setSubmitting(false);
    }
  };

  return (
    <Card
      data-testid="settings-delete-account-card"
      className="border-status-error/40"
    >
      <CardHeader>
        <div className="flex items-center gap-3">
          <AlertTriangle className="h-6 w-6 shrink-0 text-status-error" />
          <div className="min-w-0">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="rounded-md border border-status-error/30 bg-status-error/5 p-3 text-sm text-text-secondary">
          {t('warning')}
        </p>
        <div className="flex justify-end">
          <Button
            variant="danger"
            size="md"
            onClick={() => setOpen(true)}
            data-testid="delete-account-open-button"
          >
            {t('button')}
          </Button>
        </div>
      </CardContent>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          className="max-w-md"
          data-testid="delete-account-dialog"
          onInteractOutside={(e) => {
            if (submitting) e.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('dialog.title')}</DialogTitle>
            <DialogDescription>{t('dialog.body')}</DialogDescription>
          </DialogHeader>

          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void onConfirm();
            }}
            noValidate
          >
            <FormField label={t('dialog.emailLabel')}>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="email"
                  autoComplete="off"
                  placeholder={t('dialog.emailPlaceholder')}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  data-testid="delete-account-email-input"
                />
              )}
            </FormField>

            <FormField label={t('dialog.passwordLabel')}>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="password"
                  autoComplete="current-password"
                  placeholder={t('dialog.passwordPlaceholder')}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  data-testid="delete-account-password-input"
                />
              )}
            </FormField>

            {totpEnabled && (
              <div className="space-y-1.5">
                {totpMode === 'totp' ? (
                  <>
                    <label className="text-sm font-medium text-text-primary">
                      {t('dialog.totpLabel')}
                    </label>
                    <OtpInput
                      value={totpCode}
                      onChange={setTotpCode}
                      onComplete={(code) => void onConfirm(code)}
                      disabled={submitting}
                      groupLabel={t('dialog.totpLabel')}
                      getDigitLabel={(index, total) =>
                        tCommon('otpInput.digitLabel', { index, total })
                      }
                      testId="delete-account-totp-input"
                    />
                  </>
                ) : (
                  <FormField label={t('dialog.recoveryLabel')}>
                    {(fieldProps) => (
                      <Input
                        {...fieldProps}
                        type="text"
                        inputMode="text"
                        autoComplete="one-time-code"
                        autoCapitalize="off"
                        placeholder={t('dialog.recoveryPlaceholder')}
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value)}
                        data-testid="delete-account-totp-input"
                      />
                    )}
                  </FormField>
                )}
                <button
                  type="button"
                  className="text-xs text-accent-text hover:underline max-lg:min-h-11"
                  onClick={() => {
                    setTotpMode((m) => (m === 'totp' ? 'recovery' : 'totp'));
                    setTotpCode('');
                  }}
                  data-testid="delete-account-totp-mode-toggle"
                >
                  {totpMode === 'totp'
                    ? t('dialog.switchToRecovery')
                    : t('dialog.switchToTotp')}
                </button>
              </div>
            )}

            {error && (
              <p
                role="alert"
                className="text-sm text-status-error"
                data-testid="delete-account-error"
              >
                {error}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={() => handleOpenChange(false)}
                disabled={submitting}
              >
                {t('dialog.cancel')}
              </Button>
              <Button
                type="submit"
                variant="danger"
                size="md"
                disabled={!canSubmit}
                data-testid="delete-account-confirm-button"
              >
                {submitting ? (
                  <>
                    <LoadingSpinner size={16} />
                    <span>{t('dialog.confirming')}</span>
                  </>
                ) : (
                  t('dialog.confirm')
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
