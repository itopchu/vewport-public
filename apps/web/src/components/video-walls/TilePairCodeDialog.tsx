'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { notify } from '@/lib/notify';
import type { VideoWallTile } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import {
  issueTilePairCode,
  type TilePairingCode,
} from '@/lib/video-wall-tiles-api';
import { formatErrorMessage } from '@/lib/utils';

/**
 * The pairing-code dialog for one wall tile (operator-shows-code direction:
 * the DASHBOARD displays the minted code and the DEVICE types it into the
 * player). A fresh code is minted every time the dialog opens — issuing
 * invalidates any previous code — and shown BIG with a live countdown to its
 * expiry; the operator (or installer on the phone with them) types it into
 * the player on the physical panel. Regenerate mints a replacement once it
 * lapses.
 *
 * Shared by the wall editor's tile inspector and the wall detail page's
 * tile rows — exactly one pairing implementation. Tenant-only surface
 * (pairing has no admin route), so the admin editor never opens it.
 */
export function TilePairCodeDialog({
  open,
  onOpenChange,
  wallId,
  tile,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  wallId: string;
  tile: VideoWallTile;
}): JSX.Element {
  const t = useTranslations('videoWalls.editor.tiles.pairCode');
  const tCommon = useTranslations('common');
  const [issued, setIssued] = useState<TilePairingCode | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [remaining, setRemaining] = useState<number | null>(null);

  const issue = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const next = await issueTilePairCode(wallId, tile.id);
      setIssued(next);
    } catch (err: unknown) {
      notify.error(t('toast.issueFailed', { error: formatErrorMessage(err) }));
    } finally {
      setLoading(false);
    }
  }, [wallId, tile.id, t]);

  // Mint on open; drop the stale code on close so reopening mints fresh.
  useEffect(() => {
    if (open) {
      void issue();
    } else {
      setIssued(null);
      setRemaining(null);
    }
  }, [open, issue]);

  // Tick the expiry countdown once a second while a code is showing.
  useEffect(() => {
    if (!issued) return;
    const target = Date.parse(issued.expiresAt);
    const compute = (): number =>
      Number.isNaN(target)
        ? 0
        : Math.max(0, Math.ceil((target - Date.now()) / 1000));
    setRemaining(compute());
    const id = window.setInterval(() => setRemaining(compute()), 1000);
    return () => window.clearInterval(id);
  }, [issued]);

  const expired = issued !== null && remaining !== null && remaining <= 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md"
        data-testid="layout-editor-tile-pair-code-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('title', { name: tile.name })}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col items-center gap-2 py-4">
          {loading ? (
            <Loader2
              className="h-6 w-6 animate-spin text-text-tertiary"
              aria-hidden
            />
          ) : issued ? (
            <>
              <p
                className={
                  'select-all font-mono text-4xl font-bold tracking-[0.3em] ' +
                  (expired ? 'text-text-tertiary line-through' : 'text-text-primary')
                }
                data-testid="layout-editor-tile-pair-code-value"
              >
                {issued.code}
              </p>
              <p
                className="text-xs text-text-tertiary"
                data-testid="layout-editor-tile-pair-code-expiry"
                role="timer"
              >
                {expired
                  ? t('expired')
                  : t('expiresIn', { time: formatCountdown(remaining ?? 0) })}
              </p>
            </>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => void issue()}
            disabled={loading}
            data-testid="layout-editor-tile-pair-code-regenerate"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                {t('regenerating')}
              </>
            ) : (
              t('regenerate')
            )}
          </Button>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {tCommon('done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Seconds → `m:ss` for the pairing-code countdown. */
function formatCountdown(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
