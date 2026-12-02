'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { notify } from '@/lib/notify';
import { Copy } from 'lucide-react';
import QRCode from 'qrcode';
import type { AdminTotpEnrollment } from '@vewport/shared-types';
import { useAdminAuthStore } from '@/stores/adminAuthStore';
import { adminActivateTotp, adminEnrollTotp } from '@/lib/admin-auth-api';
import { ApiError } from '@/lib/api-client';
import { formatErrorMessage } from '@/lib/utils';
import { AuthCard } from '@/components/layout/auth-card';
import { OtpInput } from '@/components/shared/OtpInput';
import { RecoveryCodesDisplay } from '@/components/shared/RecoveryCodesDisplay';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

function describe(error: unknown): string {
  return error instanceof ApiError ? error.message : formatErrorMessage(error);
}

/**
 * Mandatory TOTP enrollment for a freshly-provisioned platform admin
 * (`mustEnrollTotp`). Mirrors the tenant {@link TwoFactorSettingsCard}
 * enrollment UX — scan the otpauth QR, save the recovery codes, confirm a
 * 6-digit code — but against the ADMIN endpoints. Activation returns a fresh
 * FULL admin session (the pre-TOTP token was restricted server-side), which we
 * store before routing to the console. English-only (staff console, no i18n keys).
 *
 * The admin layout gate refuses every other admin surface while
 * `mustEnrollTotp` is true, so this page is the only reachable destination
 * until enrollment completes.
 */
export default function AdminSetupTwoFactorPage(): JSX.Element {
  const router = useRouter();
  const accessToken = useAdminAuthStore((s) => s.accessToken);
  const hydrated = useAdminAuthStore((s) => s.hydrated);
  const setSession = useAdminAuthStore((s) => s.setSession);

  const [enrollment, setEnrollment] = useState<AdminTotpEnrollment | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [savedAck, setSavedAck] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // No session → bounce to the admin login.
  useEffect(() => {
    if (hydrated && !accessToken) {
      router.replace('/admin/login');
    }
  }, [hydrated, accessToken, router]);

  const startEnroll = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      setEnrollment(await adminEnrollTotp());
    } catch (error: unknown) {
      setLoadError(describe(error));
    }
  }, []);

  // Kick off enrollment once we have a session.
  useEffect(() => {
    if (hydrated && accessToken && !enrollment && !loadError) {
      void startEnroll();
    }
  }, [hydrated, accessToken, enrollment, loadError, startEnroll]);

  // Render the otpauth URI as a scannable QR (qrcode dep already in the app).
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

  function copy(text: string, label: string): void {
    void navigator.clipboard?.writeText(text).then(
      () => notify.success(`${label} copied`),
      () => notify.error('Could not copy to clipboard'),
    );
  }

  async function confirmActivate(codeOverride?: string): Promise<void> {
    const activationCode = codeOverride ?? code;
    if (!/^\d{6}$/.test(activationCode.replace(/\s/g, '')) || !savedAck || busy) return;
    setBusy(true);
    setFormError(null);
    try {
      // Activation returns a fresh FULL session (the pre-TOTP token was a
      // restricted enroll-scope token); storing it lifts the gate.
      const session = await adminActivateTotp(activationCode.replace(/\s/g, ''));
      setSession(session);
      notify.success('Two-factor authentication is active');
      router.replace('/admin');
    } catch (error: unknown) {
      setFormError(describe(error));
      setBusy(false);
    }
  }

  const codeValid = /^\d{6}$/.test(code.replace(/\s/g, ''));

  return (
    <AuthCard
      title="Set up two-factor authentication"
      description="Two-factor is required for the platform console. Scan the code, save your recovery codes, then confirm a code to finish."
    >
      {loadError ? (
        <div className="space-y-4">
          <Alert variant="error" title="Couldn't start enrollment">
            {loadError}
          </Alert>
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              setLoadError(null);
              void startEnroll();
            }}
          >
            Try again
          </Button>
        </div>
      ) : !enrollment ? (
        <div className="flex items-center gap-2 text-sm text-text-secondary">
          <LoadingSpinner size={16} />
          <span>Preparing enrollment…</span>
        </div>
      ) : (
        <div className="space-y-5">
          {formError ? (
            <Alert variant="error" title="Activation failed">
              {formError}
            </Alert>
          ) : null}

          <div className="space-y-2">
            <p className="text-sm text-text-secondary">
              1. Scan this QR with your authenticator app, or enter the key
              manually.
            </p>
            {qrUrl ? (
              <div className="w-fit rounded-lg border border-border bg-white p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={qrUrl}
                  alt="TOTP setup QR code"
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
                onClick={() => copy(enrollment.secret, 'Setup key')}
              >
                <Copy className="h-4 w-4" aria-hidden />
                <span>Copy key</span>
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-sm text-text-secondary">
              2. Save these recovery codes somewhere safe — each can be used
              once if you lose your authenticator.
            </p>
            <RecoveryCodesDisplay
              codes={enrollment.recoveryCodes}
              copyLabel="Copy all codes"
              downloadLabel="Download codes"
              printLabel="Print codes"
              copiedMessage="Recovery codes copied"
              copyFailedMessage="Copy failed. Your codes are still shown above — copy them manually, or use Download or Print."
              printTitle="Vewport admin recovery codes"
              printBlockedMessage="Couldn't open the print window. Check your browser's popup blocker and try again."
              testIdPrefix="admin-2fa-recovery-codes"
            />
            <label className="flex items-center gap-2 text-sm text-text-secondary">
              <input
                type="checkbox"
                checked={savedAck}
                onChange={(e) => setSavedAck(e.target.checked)}
                data-testid="admin-2fa-saved-ack"
              />
              I have saved my recovery codes
            </label>
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium text-text-primary">
              3. Enter the 6-digit code to confirm
            </label>
            <OtpInput
              value={code}
              onChange={setCode}
              onComplete={(c) => void confirmActivate(c)}
              disabled={busy}
              groupLabel="Enter the 6-digit code to confirm"
              testId="admin-2fa-confirm-code"
            />
          </div>

          <Button
            variant="primary"
            size="md"
            className="w-full"
            onClick={() => void confirmActivate()}
            disabled={busy || !savedAck || !codeValid}
            data-testid="admin-2fa-activate"
          >
            {busy ? (
              <>
                <LoadingSpinner size={16} />
                <span>Activating…</span>
              </>
            ) : (
              'Activate two-factor'
            )}
          </Button>
        </div>
      )}
    </AuthCard>
  );
}
