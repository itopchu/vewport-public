'use client';

import { useState } from 'react';
import { Check, Copy, ExternalLink, Eye, Lock, ScanLine, Unlink, Unlock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import type { Screen } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { env } from '@/lib/env';
import { cn } from '@/lib/utils';
import { unlockScreen } from '@/lib/screens-api';
import { usePairingPolicy } from '@/hooks/usePairingPolicy';
import { useErrorMessage } from '@/hooks/useErrorMessage';

interface PairingAccessCardProps {
  screen: Screen;
  /**
   * Active organization slug. Prefixes the kiosk URL as
   * `{playerUrl}/{orgSlug}/{screenSlug}` so URLs are namespaced per org.
   * Optional for backwards compatibility — callers that omit it fall back
   * to the legacy `{playerUrl}/{screenSlug}` shape.
   */
  orgSlug?: string;
  /**
   * Open the "Generate pairing code" modal. Only enabled when the screen
   * is unlocked — a locked screen requires {@link onUnlocked} first.
   */
  onRegenerate: () => void;
  /**
   * Called after a successful unlock so the parent can refetch the screen
   * (the API has cleared `tokenHash`, so the next GET will return
   * `locked: false`). Optional — the card still fires its own toast.
   */
  onUnlocked?: () => void;
  className?: string;
}

function stripScheme(url: string): string {
  return url.replace(/^https?:\/\//, '');
}

function maskText(text: string): string {
  return '•'.repeat(Math.min(text.length, 32));
}

export function PairingAccessCard({
  screen,
  orgSlug,
  onRegenerate,
  onUnlocked,
  className,
}: PairingAccessCardProps): JSX.Element {
  const t = useTranslations('screens.pairing.access');
  const tRestrict = useTranslations('screens.pairing.orgSettings');
  const getErrorMessage = useErrorMessage();
  // Effective pairing lock (ADR 175): the screen's tri-state `pairingLocked`
  // override wins over the org default (`screen.pairingLocked ??
  // org.disableSelfServicePairing`). While it is ON, EVERY dashboard role —
  // including the OWNER — gets 403 from the server (only SUPER_ADMIN
  // bypasses), so hide the "Pair a device" affordance and explain.
  const { restricted } = usePairingPolicy(screen);
  // A not-yet-paired screen has no bound device or token to protect, so reveal
  // the player URL by default (ST-9 discoverability — operators couldn't find
  // the URL to open). Only a locked (paired, online) screen keeps it masked
  // behind an explicit reveal. Mirrors the `isLocked` computation below.
  const [unlocked, setUnlocked] = useState<boolean>(
    () => !(screen.locked ?? screen.status === 'online'),
  );
  const [copied, setCopied] = useState<boolean>(false);
  const [unlocking, setUnlocking] = useState<boolean>(false);
  const playerUrl =
    orgSlug && orgSlug.length > 0
      ? env.playerUrl + '/' + orgSlug + '/' + screen.slug
      : env.playerUrl + '/' + screen.slug;
  const playerUrlDisplay = stripScheme(playerUrl);
  const masked = maskText(playerUrlDisplay);
  // `locked` is the authoritative bind-to-device flag from the API
  // (`tokenHash !== null`). Falls back to status-derived inference for
  // older API responses that pre-date the `locked` field.
  const isLocked = screen.locked ?? screen.status === 'online';
  const isPairing = screen.status === 'pairing';
  const statusKey: 'locked' | 'pairing' | 'unpaired' = isLocked
    ? 'locked'
    : isPairing
      ? 'pairing'
      : 'unpaired';

  const handleUnlock = async (): Promise<void> => {
    if (unlocking) return;
    const confirmed = window.confirm(t('confirm.unlock', { name: screen.name }));
    if (!confirmed) return;
    setUnlocking(true);
    try {
      await unlockScreen(screen.id);
      notify.success(t('toast.unlocked', { name: screen.name }));
      onUnlocked?.();
    } catch (error: unknown) {
      const message = getErrorMessage(error);
      notify.error(t('toast.unlockFailed', { reason: message }));
    } finally {
      setUnlocking(false);
    }
  };

  const handleCopy = async (): Promise<void> => {
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(playerUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      notify.success(t('toast.copied'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Copy failed';
      notify.error(t('toast.copyFailed', { message }));
    }
  };

  return (
    <Card className={className}>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>
              {unlocked ? t('descriptionUnlocked') : t('descriptionLocked')}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setUnlocked((prev) => !prev)}
            aria-label={unlocked ? t('lock.ariaLock') : t('lock.ariaUnlock')}
            aria-pressed={unlocked}
            data-testid="pairing-lock-toggle"
            className="shrink-0 gap-1.5"
          >
            {unlocked ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
            <span>{unlocked ? t('lock.buttonLock') : t('lock.buttonUnlock')}</span>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
            {t('playerUrl.label')}
          </span>
          <div
            className={cn(
              'flex items-center gap-2 rounded-md border border-border bg-bg-elevated px-3 py-2',
            )}
            data-testid="pairing-player-url-row"
          >
            {unlocked ? (
              <>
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
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                  aria-label={t('playerUrl.ariaNewTab')}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => {
                    void handleCopy();
                  }}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                  aria-label={t('playerUrl.ariaCopy')}
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
              </>
            ) : (
              <>
                <span
                  className="block min-w-0 flex-1 select-none truncate font-mono text-sm text-text-tertiary"
                  aria-hidden="true"
                >
                  {masked}
                </span>
                <button
                  type="button"
                  onClick={() => setUnlocked(true)}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                  aria-label={t('playerUrl.ariaReveal')}
                  data-testid="pairing-reveal-url"
                >
                  <Eye className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2 rounded-md border border-border bg-bg-elevated p-3">
          <p className="text-sm text-text-secondary">
            {t(`status.${statusKey}`)}
          </p>
          {isLocked ? (
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={() => {
                void handleUnlock();
              }}
              disabled={unlocking}
              className="self-start gap-1.5"
              data-testid="pairing-unlock-button"
            >
              <Unlink className="h-3.5 w-3.5" />
              <span>{unlocking ? t('action.unlocking') : t('action.unlock')}</span>
            </Button>
          ) : restricted ? (
            <p
              className="flex items-start gap-1.5 text-xs text-text-tertiary"
              data-testid="pairing-restricted-hint"
            >
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{tRestrict('restrictedHint')}</span>
            </p>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={onRegenerate}
              className="self-start gap-1.5"
              data-testid="pairing-generate-button"
            >
              <ScanLine className="h-3.5 w-3.5" />
              <span>{t('action.pairDevice')}</span>
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
