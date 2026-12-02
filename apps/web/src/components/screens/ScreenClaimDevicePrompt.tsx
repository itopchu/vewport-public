'use client';

import { Lock, ScanLine } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Screen } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { isScreenPaired } from '@/lib/screen-status';
import { usePairingPolicy } from '@/hooks/usePairingPolicy';

interface ScreenClaimDevicePromptProps {
  screen: Screen;
  /**
   * Open the shared pairing modal to claim a device for this screen. The
   * caller re-fetches the screen first to guard the status race, so this
   * affordance never opens against an already-paired screen.
   */
  onClaimDevice: () => void;
}

/**
 * Content-first "Claim device" affordance for the screen-detail Content tab.
 *
 * Renders ONLY when this screen has content to show (a playlist assigned) but
 * no device is bound yet — exactly the moment to invite the operator to point
 * a display at it without leaving the Content tab. Clicking it opens the
 * existing shared pairing modal (`RegenerateCodeModal` → `PairingScanner` →
 * `bindDevice`); no new endpoint, no forked modal (Rule 14).
 *
 * `locked` is the authoritative bind flag (`tokenHash !== null`); we fall back
 * to status for payloads minted before the field existed. A `pairing`-status,
 * unlocked screen with a playlist assigned is the only state that shows this.
 */
export function ScreenClaimDevicePrompt({
  screen,
  onClaimDevice,
}: ScreenClaimDevicePromptProps): JSX.Element | null {
  const t = useTranslations('screens');
  const tRestrict = useTranslations('screens.pairing.orgSettings');
  // Effective pairing lock (ADR 175): `screen.pairingLocked ??
  // org.disableSelfServicePairing`. While ON, the claim would 403
  // server-side for EVERY dashboard role — including the OWNER (only
  // SUPER_ADMIN bypasses) — so replace the claim button with the
  // pairing-locked explanation instead.
  const { restricted } = usePairingPolicy(screen);

  const hasContentAssigned = screen.currentPlaylistId !== null;
  const show =
    !isScreenPaired(screen) && screen.status === 'pairing' && hasContentAssigned;

  if (!show) {
    return null;
  }

  if (restricted) {
    return (
      <div
        className="flex flex-wrap items-start gap-3 rounded-md border border-border bg-bg-elevated p-3"
        data-testid="screen-claim-device-restricted"
      >
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-primary">
            {t('detail.settings.content.claimTitle')}
          </p>
          <p className="mt-0.5 text-xs text-text-tertiary">
            {tRestrict('restrictedHint')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-accent-primary/40 bg-accent-primary-muted/15 p-3"
      data-testid="screen-claim-device-prompt"
    >
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-sm font-medium text-text-primary">
          <ScanLine className="h-4 w-4 shrink-0 text-accent-primary" aria-hidden />
          {t('detail.settings.content.claimTitle')}
        </p>
        <p className="mt-0.5 text-xs text-text-tertiary">
          {t('detail.settings.content.claimHint')}
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        onClick={onClaimDevice}
        data-testid="screen-claim-device-button"
      >
        <ScanLine className="h-4 w-4" aria-hidden />
        {t('detail.settings.content.claimButton')}
      </Button>
    </div>
  );
}
