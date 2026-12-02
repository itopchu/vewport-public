'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { notify } from '@/lib/notify';
import { Eraser } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { OrgRole } from '@vewport/shared-types';
import { useClearWorkspace } from '@/hooks/useOnboarding';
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

/**
 * Settings → Danger zone card for the OWNER-only "Clear workspace" reset: it
 * permanently deletes every piece of content the workspace holds (designs,
 * media, compositions, playlists, screens, video walls, schedules, groups, org
 * templates, recordings) and re-arms onboarding so the welcome questionnaire
 * reappears. The account, members, plan and integrations are kept. The dialog
 * gates on the password, a retyped workspace name and — when enabled — a step-up
 * 2FA code, mirroring {@link DeleteAccountCard}'s deliberate friction. Renders
 * nothing for non-owners (the endpoint is owner-only server-side anyway).
 */
export function ClearWorkspaceCard(): JSX.Element | null {
  const t = useTranslations('settings.clearWorkspace');
  const tCommon = useTranslations('common');
  const getErrorMessage = useErrorMessage();
  const router = useRouter();

  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const organizations = useAuthStore((s) => s.organizations);
  const totpEnabled = useAuthStore((s) => s.user?.totpEnabled ?? false);
  const activeOrg = organizations.find((o) => o.id === activeOrgId);
  const workspaceName = activeOrg?.name ?? '';
  const isOwner = activeOrg?.role === OrgRole.OWNER;

  const clearWorkspace = useClearWorkspace();

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [totpMode, setTotpMode] = useState<'totp' | 'recovery'>('totp');
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submitting = clearWorkspace.isPending;
  const nameMatches =
    name.trim().toLowerCase() === workspaceName.trim().toLowerCase() &&
    workspaceName.length > 0;
  const totpSatisfied =
    !totpEnabled ||
    (totpMode === 'totp'
      ? /^\d{6}$/.test(totpCode.trim())
      : totpCode.trim().length >= 8);
  const canSubmit =
    nameMatches && password.length > 0 && totpSatisfied && !submitting;

  // Owner-only surface: never render the danger card for a non-owner.
  if (!isOwner) return null;

  const reset = (): void => {
    setName('');
    setPassword('');
    setTotpMode('totp');
    setTotpCode('');
    setError(null);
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
    if (!nameMatches || password.length === 0 || !satisfied || submitting) return;
    setError(null);
    try {
      const result = await clearWorkspace.mutateAsync({
        password,
        confirmName: name.trim(),
        ...(totpEnabled ? { totpCode: code.trim() } : {}),
      });
      setOpen(false);
      reset();
      notify.success(t('toasts.cleared'));
      // Land on the dashboard: onboarding is re-armed (state.completed === false
      // is already in the cache), so the welcome questionnaire reopens there.
      router.push('/dashboard');
      void result;
    } catch (err: unknown) {
      const message =
        err instanceof ApiError ? err.message : getErrorMessage(err);
      setError(message);
      notify.error(t('toasts.failed', { message }));
    }
  };

  return (
    <Card
      data-testid="settings-clear-workspace-card"
      className="border-status-warning/40"
    >
      <CardHeader>
        <div className="flex items-center gap-3">
          <Eraser className="h-6 w-6 shrink-0 text-status-warning" />
          <div className="min-w-0">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="rounded-md border border-status-warning/30 bg-status-warning/5 p-3 text-sm text-text-secondary">
          {t('warning')}
        </p>
        <div className="flex justify-end">
          <Button
            variant="secondary"
            size="md"
            onClick={() => setOpen(true)}
            data-testid="clear-workspace-open-button"
          >
            {t('button')}
          </Button>
        </div>
      </CardContent>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          className="max-w-md"
          data-testid="clear-workspace-dialog"
          onInteractOutside={(e) => {
            if (submitting) e.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('dialog.title')}</DialogTitle>
            <DialogDescription>
              {t('dialog.body', { name: workspaceName })}
            </DialogDescription>
          </DialogHeader>

          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void onConfirm();
            }}
            noValidate
          >
            <FormField label={t('dialog.nameLabel', { name: workspaceName })}>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="text"
                  autoComplete="off"
                  placeholder={workspaceName}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="clear-workspace-name-input"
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
                  data-testid="clear-workspace-password-input"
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
                      testId="clear-workspace-totp-input"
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
                        data-testid="clear-workspace-totp-input"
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
                  data-testid="clear-workspace-totp-mode-toggle"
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
                data-testid="clear-workspace-error"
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
                data-testid="clear-workspace-confirm-button"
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
