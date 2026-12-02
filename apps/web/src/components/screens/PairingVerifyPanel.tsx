'use client';

import { useTranslations } from 'next-intl';
import { CheckCircle2, Loader2, MonitorCheck } from 'lucide-react';
import type { PairingVerification } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';

interface PairingVerifyPanelProps {
  verification: PairingVerification;
  /** The operator ticked "I can see this phrase on the screen". */
  phraseConfirmed: boolean;
  onPhraseConfirmedChange: (checked: boolean) => void;
  confirming: boolean;
  onConfirm: () => void;
}

/**
 * Mutual-confirmation phase 2 panel — the operator visually matches the
 * verification phrase against the physical screen, ticks the box, then
 * finalizes the bind. Shared by the in-dashboard `PairingScanner` and the
 * phone claim page (`/claim`); both flows reach it when `pair-device`
 * returns `bound:false` (the API's PAIRING_REQUIRE_CONFIRMATION flag is on).
 * Presentational only: the bind/confirm requests stay with the caller.
 */
export function PairingVerifyPanel({
  verification,
  phraseConfirmed,
  onPhraseConfirmedChange,
  confirming,
  onConfirm,
}: PairingVerifyPanelProps): JSX.Element {
  const t = useTranslations('screens.pairing.scan');

  return (
    <div className="flex flex-col gap-4" data-testid="pairing-verify-panel">
      <div>
        <h3 className="text-base font-semibold text-text-primary">
          {t('verification.title')}
        </h3>
        <p className="mt-1 text-sm text-text-secondary">
          {t('verification.instruction')}
        </p>
      </div>

      <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-bg-tertiary px-4 py-6 text-center">
        <MonitorCheck className="h-6 w-6 text-accent-primary" aria-hidden />
        <p
          className="font-mono text-2xl font-bold uppercase tracking-[0.25em] text-text-primary"
          data-testid="pairing-verify-phrase"
        >
          {verification.phrase}
        </p>
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border bg-bg-tertiary px-3 py-2.5 text-sm text-text-secondary transition-colors hover:border-[color:var(--border-2)] max-lg:min-h-11">
        <input
          type="checkbox"
          checked={phraseConfirmed}
          onChange={(event) => onPhraseConfirmedChange(event.target.checked)}
          disabled={confirming}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border bg-bg-secondary accent-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
          data-testid="pairing-verify-checkbox"
        />
        <span>{t('verification.checkbox')}</span>
      </label>

      <Button
        type="button"
        onClick={onConfirm}
        disabled={!phraseConfirmed || confirming}
        className="gap-1.5"
        data-testid="pairing-verify-confirm"
      >
        {confirming ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
        )}
        <span>{t('verification.confirm')}</span>
      </Button>
    </div>
  );
}
