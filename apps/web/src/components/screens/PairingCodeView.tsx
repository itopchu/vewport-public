'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import QRCode from 'qrcode';
import { env } from '@/lib/env';
import { cn } from '@/lib/utils';

interface PairingCodeViewProps {
  code: string;
  expiresAt: string;
  /** Per-screen slug appended to the player URL so each kiosk has its own namespace. */
  screenSlug?: string;
  /**
   * Active organization slug. Prefixes the kiosk URL as
   * `{playerUrl}/{orgSlug}/{screenSlug}` so URLs are namespaced per org.
   * Optional for backwards compatibility.
   */
  orgSlug?: string;
  className?: string;
}

function formatCode(code: string): string {
  if (code.includes('-') || code.length !== 6) {
    return code;
  }
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

function formatCountdown(msRemaining: number): string {
  const totalSeconds = Math.max(0, Math.floor(msRemaining / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

function formatPlayerUrlForDisplay(url: string): string {
  return url.replace(/^https?:\/\//, '');
}

export function PairingCodeView({
  code,
  expiresAt,
  screenSlug,
  orgSlug,
  className,
}: PairingCodeViewProps): JSX.Element {
  const t = useTranslations('screens.pairing.code');
  const expiresTs = useMemo(() => new Date(expiresAt).getTime(), [expiresAt]);
  const [now, setNow] = useState<number>(() => Date.now());
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [copiedPair, setCopiedPair] = useState<boolean>(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const msRemaining = expiresTs - now;
  const expired = msRemaining <= 0;
  const displayCode = formatCode(code);
  const orgPrefix = orgSlug && orgSlug.length > 0 ? '/' + orgSlug : '';
  const playerUrl = screenSlug
    ? env.playerUrl + orgPrefix + '/' + screenSlug
    : env.playerUrl + orgPrefix;
  const playerUrlDisplay = formatPlayerUrlForDisplay(playerUrl);
  // Deep link the player auto-pairs from (PairingScreen reads ?code=).
  const rawCode = code.replace(/-/g, '').toUpperCase();
  const pairUrl = `${playerUrl}?code=${rawCode}`;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(pairUrl, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#ffffff' },
    })
      .then((url: string) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [pairUrl]);

  const handleCopyCode = async (): Promise<void> => {
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1500);
      notify.success(t('toast.codeCopied'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Copy failed';
      notify.error(t('toast.copyFailed', { message }));
    }
  };

  const handleCopyUrl = async (): Promise<void> => {
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(playerUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1500);
      notify.success(t('toast.urlCopied'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Copy failed';
      notify.error(t('toast.copyFailed', { message }));
    }
  };

  const handleCopyPairLink = async (): Promise<void> => {
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(pairUrl);
      setCopiedPair(true);
      window.setTimeout(() => setCopiedPair(false), 1500);
      notify.success(t('toast.linkCopied'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Copy failed';
      notify.error(t('toast.copyFailed', { message }));
    }
  };

  return (
    <div className={cn('flex flex-col gap-5', className)}>
      <ol className="flex flex-col gap-4 text-sm text-text-secondary">
        <li className="flex flex-col gap-2">
          <span>
            <span className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full bg-bg-elevated text-xs font-semibold text-text-primary">
              1
            </span>
            {t('step1')}
          </span>
          <div className="flex items-center gap-2 rounded-md border border-border bg-bg-elevated px-3 py-2">
            <a
              href={playerUrl}
              target="_blank"
              rel="noreferrer"
              className="block min-w-0 flex-1 truncate font-mono text-sm text-text-primary hover:text-accent-primary"
              aria-label={t('playerUrl.ariaOpen', { url: playerUrlDisplay })}
            >
              {playerUrlDisplay}
            </a>
            <a
              href={playerUrl}
              target="_blank"
              rel="noreferrer"
              className={cn(
                'inline-flex h-8 w-8 max-lg:h-11 max-lg:w-11 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors',
                'hover:bg-bg-subtle hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
              )}
              aria-label={t('playerUrl.ariaNewTab')}
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              type="button"
              onClick={() => {
                void handleCopyUrl();
              }}
              className={cn(
                'inline-flex h-8 w-8 max-lg:h-11 max-lg:w-11 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors',
                'hover:bg-bg-subtle hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
              )}
              aria-label={t('playerUrl.ariaCopy')}
            >
              {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>
        </li>
        <li className="flex flex-col items-center gap-2">
          <span className="self-start">
            <span className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full bg-bg-elevated text-xs font-semibold text-text-primary">
              2
            </span>
            {t('step2')}
          </span>
          <div className="flex items-center gap-3 pt-1">
            <span
              className="font-mono text-4xl font-semibold tracking-[0.2em] text-text-primary"
              aria-label={t('ariaCode')}
            >
              {displayCode}
            </span>
            <button
              type="button"
              onClick={() => {
                void handleCopyCode();
              }}
              className={cn(
                'inline-flex h-10 w-10 items-center justify-center rounded-md border border-border text-text-secondary transition-colors',
                'hover:border-[color:var(--border-2)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
              )}
              aria-label={t('action.copyCodeAria')}
            >
              {copiedCode ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </button>
          </div>
        </li>
      </ol>
      {!expired && qrDataUrl ? (
        <div className="flex flex-col items-center gap-2 border-t border-border pt-4">
          <span className="text-sm font-medium text-text-primary">
            {t('qr.title')}
          </span>
          <div className="rounded-lg border border-border bg-white p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrDataUrl}
              alt={t('qr.alt', { url: playerUrlDisplay, code: displayCode })}
              className="h-[11.25rem] w-[11.25rem]"
            />
          </div>
          <p className="max-w-[44ch] text-center text-xs text-text-secondary">
            {t('qr.description')}
          </p>
          <button
            type="button"
            onClick={() => {
              void handleCopyPairLink();
            }}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs text-text-secondary transition-colors',
              'hover:border-[color:var(--border-2)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
            )}
            aria-label={t('qr.copyLinkAria')}
          >
            {copiedPair ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{t('qr.copyLink')}</span>
          </button>
        </div>
      ) : null}
      <p
        className={cn(
          'self-center font-mono text-sm tabular-nums',
          expired ? 'text-status-error' : 'text-text-secondary',
        )}
        aria-live="polite"
      >
        {expired
          ? t('expired')
          : t('expiresIn', { time: formatCountdown(msRemaining) })}
      </p>
    </div>
  );
}
