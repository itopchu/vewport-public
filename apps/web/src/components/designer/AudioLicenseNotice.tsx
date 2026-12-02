'use client';

import { useTranslations } from 'next-intl';
import { X } from 'lucide-react';
import { Alert } from '@/components/shared/alert';

interface AudioLicenseNoticeProps {
  /** Persist the dismissal (one-time) and hide the notice. */
  onDismiss: () => void;
}

/**
 * One-time, dismissible music-licensing reminder shown the first time an
 * operator enables audio (unmutes a video or sets a composition's background
 * audio track). Public performance of recorded music on a screen in the EU
 * generally requires a licence from the relevant collecting societies
 * (e.g. Buma/Stemra + Sena in NL) — see docs/COMPLIANCE-EU.md. The notice is
 * informational, not a blocker; dismissal is persisted in the ui store.
 */
export function AudioLicenseNotice({
  onDismiss,
}: AudioLicenseNoticeProps): JSX.Element {
  const t = useTranslations('compliance');

  return (
    <Alert
      variant="info"
      title={t('audioLicenseNoticeTitle')}
      className="relative mt-2 pr-8"
    >
      <span data-testid="audio-license-notice">{t('audioLicenseNoticeBody')}</span>{' '}
      <a
        href="https://www.bumastemra.nl/en/"
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium underline underline-offset-2 hover:opacity-80"
      >
        {t('audioLicenseNoticeLink')}
      </a>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('audioLicenseNoticeDismiss')}
        data-testid="audio-license-dismiss"
        className="absolute right-2 top-2 rounded p-0.5 text-text-tertiary hover:text-text-primary"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </Alert>
  );
}
