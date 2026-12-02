'use client';

/**
 * Screen-capture (SA-16 / ST-11) — the Record action on the screen-detail
 * page. Opens a small dialog to pick a duration, then triggers a server-side
 * headless recording of whatever this deployed screen is currently showing.
 *
 * The endpoint (`POST /v1/screens/:id/recordings`, via {@link recordScreen})
 * enqueues a worker that renders the screen's resolved player content for the
 * chosen window, records it, and lands a playable file in the recordings
 * library — reusing the existing thumbnail / HLS / retention pipeline. We get
 * back a pending row immediately; the toast links to `/recordings` where the
 * operator watches it transition pending → ready.
 *
 * The server caps the duration to plan limits and refuses with 403 when the
 * org is over its storage quota, so the picker offers the standard windows and
 * surfaces a targeted message on quota refusal rather than guessing the cap
 * client-side.
 */

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { notify } from '@/lib/notify';
import { Loader2, Video } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Screen } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Select } from '@/components/shared/select';
import { FormField } from '@/components/shared/form-field';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { recordScreen } from '@/lib/screens-api';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';

/**
 * Selectable recording windows, in seconds. The server independently clamps
 * to the org's plan ceiling, so an option the plan doesn't allow comes back
 * shortened rather than rejected — the picker stays simple.
 */
export const DURATION_OPTIONS_SEC = [15, 30, 60, 300] as const;
export const DEFAULT_DURATION_SEC = 30;

export function RecordScreenButton({ screen }: { screen: Screen }): JSX.Element {
  const t = useTranslations('screens.detail.record');
  const tCommon = useTranslations('common');
  const getErrorMessage = useErrorMessage();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState<number>(
    DEFAULT_DURATION_SEC,
  );
  const [submitting, setSubmitting] = useState(false);

  const handleStart = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await recordScreen(screen.id, durationSeconds);
      setOpen(false);
      notify.success(t('toast.started'), {
        description: t('toast.startedHint'),
        action: {
          label: t('toast.viewRecordings'),
          // Soft client-side nav so the dashboard shell isn't reloaded.
          onClick: () => router.push('/recordings'),
        },
      });
    } catch (err: unknown) {
      // 403 = over storage quota; 404 = screen vanished mid-flow. Everything
      // else falls back to the normalized error message.
      if (err instanceof ApiError && err.status === 403) {
        notify.error(t('toast.quotaExceeded'));
      } else if (err instanceof ApiError && err.status === 404) {
        notify.error(t('toast.notFound'));
      } else {
        notify.error(t('toast.failed', { reason: getErrorMessage(err) }));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => setOpen(true)}
        data-testid="screen-record-button"
      >
        <Video className="h-4 w-4" aria-hidden />
        {t('action')}
      </Button>

      <Dialog open={open} onOpenChange={(next) => !submitting && setOpen(next)}>
        <DialogContent className="max-w-md" data-testid="screen-record-dialog">
          <DialogHeader>
            <DialogTitle>{t('dialogTitle')}</DialogTitle>
            <DialogDescription>{t('dialogDescription')}</DialogDescription>
          </DialogHeader>

          <FormField label={t('durationLabel')} hint={t('durationHint')}>
            {(p) => (
              <Select
                {...p}
                className="w-full"
                value={String(durationSeconds)}
                disabled={submitting}
                onChange={(e) => setDurationSeconds(Number(e.target.value))}
                data-testid="screen-record-duration"
              >
                {DURATION_OPTIONS_SEC.map((sec) => (
                  <option key={sec} value={sec}>
                    {sec < 60
                      ? t('durationSeconds', { count: sec })
                      : t('durationMinutes', { count: sec / 60 })}
                  </option>
                ))}
              </Select>
            )}
          </FormField>

          <p className="text-xs text-text-tertiary">
            {t.rich('appearsIn', {
              link: (chunks) => (
                <Link
                  href="/recordings"
                  className="font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
                >
                  {chunks}
                </Link>
              ),
            })}
          </p>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setOpen(false)}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button
              type="button"
              onClick={() => void handleStart()}
              disabled={submitting}
              data-testid="screen-record-submit"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {t('starting')}
                </>
              ) : (
                <>
                  <Video className="h-4 w-4" aria-hidden />
                  {t('startSubmit')}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
