'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import type { PairingChallenge } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { regeneratePairingCode } from '@/lib/screens-api';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { PairingCodeView } from './PairingCodeView';
import { PairingScanner } from './PairingScanner';

interface RegenerateCodeModalProps {
  screenId: string;
  screenName: string;
  screenSlug: string;
  /** Active org slug — prefixes the displayed kiosk URL. Optional. */
  orgSlug?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Fired after the device is successfully bound via the scanner (before the
   * modal closes). Lets the caller refresh screen state — the screen is now
   * `locked` server-side. Optional; the scan path also closes the modal on its
   * own via {@link onOpenChange}.
   */
  onPaired?: () => void;
}

/**
 * Pairs (or re-pairs) an unlocked screen. Defaults to the new
 * add-first-then-scan flow: the device shows a code, the operator scans it
 * here. The legacy "this dashboard shows a code, the device types it" view is
 * kept behind a toggle so keyboard-less devices reading the ?code= deep link
 * still work. A legacy code is only requested when the operator opens that
 * view, so the default scan path costs no extra round-trip.
 */
export function RegenerateCodeModal({
  screenId,
  screenName,
  screenSlug,
  orgSlug,
  open,
  onOpenChange,
  onPaired,
}: RegenerateCodeModalProps): JSX.Element {
  const t = useTranslations('screens.regenerate');
  const getErrorMessage = useErrorMessage();
  const [mode, setMode] = useState<'scan' | 'code'>('scan');
  const [pairing, setPairing] = useState<PairingChallenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  // Reset to the scan view each time the modal opens / closes.
  useEffect(() => {
    if (!open) {
      setMode('scan');
      setPairing(null);
      setError(null);
      setLoading(false);
    }
  }, [open]);

  // Lazily request a legacy code only when the operator switches to the code
  // view (and we don't already have one for this opening).
  // `loading` must NOT gate or be a dependency here. It used to be both, which
  // deadlocked the view: the effect called setLoading(true), that state change
  // re-ran the effect, the re-run's cleanup set `cancelled = true`, and the
  // in-flight request's own closure then skipped BOTH setPairing and
  // setLoading(false). The POST still succeeded — so opening this view minted a
  // fresh code (i.e. revoked the current pairing, Decision #46) and then showed
  // a spinner forever. `pairing !== null` alone is the correct re-entry guard.
  useEffect(() => {
    if (!open || mode !== 'code' || pairing !== null) {
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    regeneratePairingCode(screenId)
      .then((result) => {
        if (cancelled) return;
        setPairing(result);
        notify.success(t('toast.success', { name: screenName }));
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        const message = getErrorMessage(caught);
        setError(message);
        notify.error(t('toast.failed', { reason: message }));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, mode, pairing, screenId, screenName, t, getErrorMessage]);

  const handleDone = (): void => {
    onOpenChange(false);
  };

  // Bound via the scanner: the screen is now locked server-side. Let the
  // caller refresh its screen state, then close the modal.
  const handleBound = (): void => {
    onPaired?.();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideCloseButton
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => event.preventDefault()}
        className="max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            {mode === 'scan' ? t('dialog.scanTitle') : t('dialog.title')}
          </DialogTitle>
          <DialogDescription>
            {mode === 'scan'
              ? t('dialog.scanDescription')
              : t('dialog.description', { name: screenName })}
          </DialogDescription>
        </DialogHeader>

        {mode === 'code' && (
          <Alert variant="error" title={t('alert.title')}>
            {t('alert.body')}
          </Alert>
        )}

        <div className="py-2">
          {mode === 'scan' ? (
            <>
              <PairingScanner screenId={screenId} onBound={handleBound} />
              <button
                type="button"
                onClick={() => setMode('code')}
                className="mt-3 block w-full text-center text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
              >
                {t('action.showCode')}
              </button>
            </>
          ) : (
            <>
              {loading && <LoadingSpinner label={t('loading')} />}
              {error && !loading && (
                <p className="text-center text-sm text-status-error">{error}</p>
              )}
              {pairing && !loading && (
                <PairingCodeView
                  code={pairing.code}
                  expiresAt={pairing.expiresAt}
                  screenSlug={screenSlug}
                  orgSlug={orgSlug}
                />
              )}
              <button
                type="button"
                onClick={() => setMode('scan')}
                className="mt-3 block w-full text-center text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
              >
                {t('action.scanInstead')}
              </button>
            </>
          )}
        </div>

        <DialogFooter>
          <Button type="button" onClick={handleDone}>
            {t('action.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
