'use client';

import { useEffect, useState } from 'react';
import { notify } from '@/lib/notify';
import { ShieldCheck, ShieldOff, Copy, RefreshCw } from 'lucide-react';
import QRCode from 'qrcode';
import { useTranslations } from 'next-intl';
import type { TotpEnrollment } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import {
  activateTotp,
  disableTotp,
  enrollTotp,
  regenerateRecoveryCodes,
} from '@/lib/auth-api';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { OtpInput } from '@/components/shared/OtpInput';
import { RecoveryCodesDisplay } from '@/components/shared/RecoveryCodesDisplay';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { CheckboxField } from '@/components/shared/checkbox';

export function TwoFactorSettingsCard(): JSX.Element {
  const t = useTranslations('settings.twoFactor');
  const tCommon = useTranslations('common');
  const tDesc = useTranslations('settings.twoFactor.description');
  const tSetup = useTranslations('settings.twoFactor.setup');
  const tManage = useTranslations('settings.twoFactor.manage');
  const tCopy = useTranslations('settings.twoFactor.copy');
  const tToast = useTranslations('settings.twoFactor.toasts');
  const getErrorMessage = useErrorMessage();

  function describe(error: unknown): string {
    return error instanceof ApiError ? error.message : getErrorMessage(error);
  }

  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const enabled = user?.totpEnabled ?? false;

  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [savedAck, setSavedAck] = useState(false);
  const [password, setPassword] = useState('');
  const [regenCodes, setRegenCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  // Render the otpauth URI as a QR so the user can scan instead of
  // hand-typing the secret. (web carries the qrcode dep since the
  // keyboardless pairing work — no new dependency here.)
  useEffect(() => {
    if (!enrollment) {
      setQrUrl(null);
      return;
    }
    let active = true;
    QRCode.toDataURL(enrollment.otpauthUri, {
      width: 200,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#ffffff' },
    })
      .then((url: string) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {
        if (active) setQrUrl(null);
      });
    return () => {
      active = false;
    };
  }, [enrollment]);

  async function doRegenerate(): Promise<void> {
    setBusy(true);
    try {
      const { recoveryCodes } = await regenerateRecoveryCodes();
      setRegenCodes(recoveryCodes);
      notify.success(tToast('regenSuccess'));
    } catch (e) {
      notify.error(describe(e));
    } finally {
      setBusy(false);
    }
  }

  async function startEnroll(): Promise<void> {
    setBusy(true);
    try {
      setEnrollment(await enrollTotp());
    } catch (e) {
      notify.error(describe(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmActivate(codeOverride?: string): Promise<void> {
    const activationCode = codeOverride ?? code;
    if (!/^\d{6}$/.test(activationCode.replace(/\s/g, '')) || !savedAck || busy) return;
    setBusy(true);
    try {
      await activateTotp(activationCode.replace(/\s/g, ''));
      if (user) setUser({ ...user, totpEnabled: true });
      setEnrollment(null);
      setCode('');
      setSavedAck(false);
      notify.success(tToast('activated'));
    } catch (e) {
      notify.error(describe(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDisable(): Promise<void> {
    setBusy(true);
    try {
      await disableTotp(password);
      if (user) setUser({ ...user, totpEnabled: false });
      setPassword('');
      notify.success(tToast('disabled'));
    } catch (e) {
      notify.error(describe(e));
    } finally {
      setBusy(false);
    }
  }

  function copy(text: string, label: string): void {
    void navigator.clipboard?.writeText(text).then(
      () => notify.success(tToast('copied', { label })),
      () => notify.error(tToast('copyFailed')),
    );
  }

  return (
    <Card data-testid="twofactor-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {enabled ? (
            <ShieldCheck className="h-5 w-5 text-success" aria-hidden />
          ) : (
            <ShieldOff className="h-5 w-5 text-text-tertiary" aria-hidden />
          )}
          {t('title')}
        </CardTitle>
        <CardDescription>
          {enabled ? tDesc('enabled') : tDesc('disabled')}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {!enabled && !enrollment ? (
          <Button
            variant="primary"
            size="md"
            onClick={startEnroll}
            disabled={busy}
            data-testid="twofactor-enable"
          >
            {busy ? <LoadingSpinner size={16} /> : null}
            <span>{t('enable')}</span>
          </Button>
        ) : null}

        {!enabled && enrollment ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm text-text-secondary">{tSetup('step1')}</p>
              {qrUrl ? (
                <div className="w-fit rounded-lg border border-border bg-white p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={qrUrl}
                    alt={tSetup('qrAlt')}
                    className="h-[10rem] w-[10rem]"
                  />
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <code className="rounded-md bg-bg-tertiary px-3 py-2 text-sm tracking-widest">
                  {enrollment.secret}
                </code>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => copy(enrollment.secret, tCopy('setupKey'))}
                >
                  <Copy className="h-4 w-4" aria-hidden />
                  <span>{tSetup('copyKey')}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => copy(enrollment.otpauthUri, tCopy('otpauthLink'))}
                >
                  <Copy className="h-4 w-4" aria-hidden />
                  <span>{tSetup('copyLink')}</span>
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-sm text-text-secondary">{tSetup('step2')}</p>
              <RecoveryCodesDisplay
                codes={enrollment.recoveryCodes}
                copyLabel={tSetup('copyAllCodes')}
                downloadLabel={tSetup('downloadCodes')}
                printLabel={tSetup('printCodes')}
                copiedMessage={tToast('copied', { label: tCopy('recoveryCodes') })}
                copyFailedMessage={tToast('recoveryCopyFailed')}
                printTitle={tSetup('printTitle')}
                printBlockedMessage={tSetup('printBlocked')}
                testIdPrefix="twofactor-recovery-codes"
              />
              <CheckboxField
                labelClassName="gap-2 text-sm text-text-secondary"
                checked={savedAck}
                onChange={(e) => setSavedAck(e.target.checked)}
                data-testid="twofactor-saved-ack"
              >
                {tSetup('savedAck')}
              </CheckboxField>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium text-text-primary">
                {tSetup('step3')}
              </label>
              <OtpInput
                value={code}
                onChange={setCode}
                onComplete={(c) => void confirmActivate(c)}
                disabled={busy}
                groupLabel={tSetup('step3')}
                getDigitLabel={(index, total) =>
                  tCommon('otpInput.digitLabel', { index, total })
                }
                testId="twofactor-confirm-code"
              />
            </div>

            <div className="flex gap-2">
              <Button
                variant="primary"
                size="md"
                onClick={() => void confirmActivate()}
                disabled={
                  busy || !savedAck || !/^\d{6}$/.test(code.replace(/\s/g, ''))
                }
                data-testid="twofactor-activate"
              >
                {busy ? <LoadingSpinner size={16} /> : null}
                <span>{tSetup('activate')}</span>
              </Button>
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  setEnrollment(null);
                  setCode('');
                  setSavedAck(false);
                }}
                disabled={busy}
              >
                {tSetup('cancel')}
              </Button>
            </div>
          </div>
        ) : null}

        {enabled ? (
          <div className="space-y-5">
            <div className="space-y-2">
              <p className="text-sm font-medium text-text-primary">
                {tManage('recoveryHeader')}
              </p>
              <p className="text-sm text-text-secondary">{tManage('regenHelp')}</p>
              {regenCodes ? (
                <div className="space-y-2">
                  <RecoveryCodesDisplay
                    codes={regenCodes}
                    copyLabel={tSetup('copyAllCodes')}
                    downloadLabel={tSetup('downloadCodes')}
                    printLabel={tSetup('printCodes')}
                    copiedMessage={tToast('copied', { label: tCopy('recoveryCodes') })}
                    copyFailedMessage={tToast('recoveryCopyFailed')}
                    printTitle={tSetup('printTitle')}
                    printBlockedMessage={tSetup('printBlocked')}
                    testIdPrefix="twofactor-regen-codes"
                  />
                  <p className="text-xs text-text-secondary">{tManage('savePrompt')}</p>
                </div>
              ) : (
                <Button
                  variant="secondary"
                  size="md"
                  onClick={doRegenerate}
                  disabled={busy}
                  data-testid="twofactor-regen-recovery"
                >
                  {busy ? (
                    <LoadingSpinner size={16} />
                  ) : (
                    <RefreshCw className="h-4 w-4" aria-hidden />
                  )}
                  <span>{tManage('regen')}</span>
                </Button>
              )}
            </div>

            <FormField label={tManage('disableLabel')} required>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder={tManage('disablePlaceholder')}
                  data-testid="twofactor-disable-password"
                />
              )}
            </FormField>
            <Button
              variant="danger"
              size="md"
              onClick={confirmDisable}
              disabled={busy || password.length === 0}
              data-testid="twofactor-disable"
            >
              {busy ? <LoadingSpinner size={16} /> : null}
              <span>{tManage('disable')}</span>
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
