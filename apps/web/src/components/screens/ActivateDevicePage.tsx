'use client';

import { useCallback, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CheckCircle2, KeyRound, Loader2, Tv } from 'lucide-react';
import { notify } from '@/lib/notify';
import { cn, formatErrorMessage } from '@/lib/utils';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { approveDeviceAuth } from '@/lib/screens-api';

/**
 * Pairing-code alphabet — lockstep with the server's PAIRING_ALPHABET
 * (`screen-token.util.ts`) and the player/scanner sanitizers: digits 2–9 plus
 * A–H, J, K, M, N, P–Z (excludes 0, 1, I, L, O).
 */
const ALLOWED_CHAR = /[2-9A-HJKMNP-Z]/;

function sanitizeCode(raw: string): string {
  const upper = raw.toUpperCase();
  let out = '';
  for (const ch of upper) {
    if (ch === '-') continue;
    if (ALLOWED_CHAR.test(ch) && out.length < 6) {
      out += ch;
    }
  }
  return out;
}

function formatDisplay(code: string): string {
  if (code.length <= 3) return code;
  return code.slice(0, 3) + '-' + code.slice(3, 6);
}

/**
 * `/activate?code=XXXXXX` — the approve page of the device-auth TV sign-in
 * (SECURITY.md I-38). A TV showing "Sign in on this screen" displays a short
 * code (and a QR deep-linking here with it prefilled); approving pins THIS
 * workspace + user into a short-lived device-claim session, and the operator
 * then picks the screen ON the TV with the remote. The counterpart of /claim
 * (where selection happens on the phone instead).
 */
export function ActivateDevicePage(): JSX.Element {
  const t = useTranslations('screens.activate');
  const searchParams = useSearchParams();

  const [code, setCode] = useState<string>(() =>
    sanitizeCode(searchParams?.get('code') ?? ''),
  );
  const [approving, setApproving] = useState<boolean>(false);
  const [approved, setApproved] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const codeReady = code.length === 6;

  const handleApprove = useCallback(async (): Promise<void> => {
    if (!codeReady || approving || approved) return;
    setApproving(true);
    setError(null);
    try {
      await approveDeviceAuth(code);
      setApproved(true);
      notify.success(t('toast.approved'));
    } catch (err: unknown) {
      const message = formatErrorMessage(err);
      if (/invalid|expired/i.test(message)) {
        setError(t('errors.invalidCode'));
      } else {
        setError(message);
      }
    } finally {
      setApproving(false);
    }
  }, [code, codeReady, approving, approved, t]);

  const handleCodeChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      setCode(sanitizeCode(event.target.value));
      setError(null);
    },
    [],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void handleApprove();
      }
    },
    [handleApprove],
  );

  if (approved) {
    return (
      <div className="mx-auto flex w-full max-w-md flex-col gap-4">
        <Card className="flex flex-col items-center gap-3 p-6 text-center">
          <CheckCircle2
            className="h-10 w-10 text-[color:var(--tone-success-fg)]"
            aria-hidden
          />
          <div>
            <h1 className="text-lg font-semibold text-text-primary">
              {t('success.title')}
            </h1>
            <p className="mt-1 text-sm text-text-secondary">
              {t('success.subtitle')}
            </p>
          </div>
          <div className="mt-2 flex w-full flex-col gap-2">
            <Button asChild variant="secondary" className="w-full">
              <Link href="/screens">{t('success.goScreens')}</Link>
            </Button>
            <Button asChild variant="secondary" className="w-full">
              <Link href="/dashboard">{t('success.goDashboard')}</Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold text-text-primary">{t('title')}</h1>
        <p className="mt-1 text-sm text-text-secondary">{t('subtitle')}</p>
      </div>

      <Card className="flex flex-col gap-3 p-4">
        <label
          htmlFor="activate-code"
          className="flex items-center gap-1.5 text-sm font-medium text-text-secondary"
        >
          <KeyRound className="h-3.5 w-3.5" aria-hidden />
          {t('codeLabel')}
        </label>
        <input
          id="activate-code"
          type="text"
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={formatDisplay(code)}
          onChange={handleCodeChange}
          onKeyDown={handleKeyDown}
          placeholder="XXX-XXX"
          disabled={approving}
          className={cn(
            'w-full rounded-md border border-border bg-bg-tertiary px-4 py-2.5 text-center',
            'font-mono text-xl font-semibold uppercase tracking-[0.3em] text-text-primary outline-none transition-colors',
            'focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted',
          )}
        />
        {error !== null && (
          <p role="alert" className="text-sm text-[color:var(--tone-error-fg)]">
            {error}
          </p>
        )}
        <Button
          type="button"
          onClick={() => void handleApprove()}
          disabled={!codeReady || approving}
          className="gap-1.5"
          data-testid="activate-approve"
        >
          {approving && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          )}
          <span>{t('approve')}</span>
        </Button>
      </Card>

      <Card className="flex items-start gap-3 p-4">
        <Tv className="mt-0.5 h-5 w-5 shrink-0 text-text-tertiary" aria-hidden />
        <p className="text-sm text-text-secondary">{t('hint')}</p>
      </Card>
    </div>
  );
}
