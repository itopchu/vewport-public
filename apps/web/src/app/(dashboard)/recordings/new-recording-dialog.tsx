'use client';

/**
 * Recordings entry picker (owner #13). The `/recordings` page's only real
 * record trigger used to be a bare link to `/screens`; this dialog replaces
 * it with a proper "what do you want to record?" flow.
 *
 * Step 1 (`choose`) offers the three record surfaces the platform actually
 * has — WITHIN the recorder freeze (no new recorder capability is added here):
 *   - a SCREEN → step 2 picks the screen + a duration and calls the existing
 *     `POST /v1/screens/:id/recordings` server capture (records what the
 *     screen is RESOLVING now — an emergency override or a schedule can
 *     outrank the assigned content).
 *   - a DESIGN → deep-links the designer, whose LivePreviewModal already
 *     self-records the live preview client-side. This is a link, not a new
 *     server path.
 *   - a COMPOSITION / PLAYLIST / VIDEO WALL → an explainer only: assign it to
 *     a screen, then record that screen. No new recorder target is wired.
 *
 * The screen arm reuses RecordScreenButton's duration choices and its 403
 * (over storage quota) / 404 (screen vanished) handling.
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import { Layers, Loader2, MonitorPlay, Palette, Video } from 'lucide-react';
import { Button } from '@/components/shared/button';
import { Select } from '@/components/shared/select';
import { Label } from '@/components/shared/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { listAllScreens, recordScreen } from '@/lib/screens-api';
import {
  DEFAULT_DURATION_SEC,
  DURATION_OPTIONS_SEC,
} from '@/components/screens/RecordScreenButton';
import { ApiError } from '@/lib/api-client';
import { formatErrorMessage } from '@/lib/utils';

type Step = 'choose' | 'screen';

interface NewRecordingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function NewRecordingDialog({
  open,
  onOpenChange,
}: NewRecordingDialogProps): JSX.Element {
  const t = useTranslations('recordings.newRecording');
  // Duration labels + capture toasts are shared with the screen-detail Record
  // action, so reuse its namespace rather than duplicating the strings.
  const tr = useTranslations('screens.detail.record');
  const tCommon = useTranslations('common');
  const router = useRouter();

  const [step, setStep] = useState<Step>('choose');
  const [screenId, setScreenId] = useState<string>('');
  const [durationSeconds, setDurationSeconds] =
    useState<number>(DEFAULT_DURATION_SEC);
  const [submitting, setSubmitting] = useState(false);

  // Reset to the first step whenever the dialog (re)opens.
  useEffect(() => {
    if (open) {
      setStep('choose');
      setScreenId('');
      setDurationSeconds(DEFAULT_DURATION_SEC);
      setSubmitting(false);
    }
  }, [open]);

  // Only fetch the screen list once the operator has chosen the screen arm.
  // Walk ALL pages (listAllScreens) so an org with >100 screens can still pick
  // any of them — the picker is a flat dropdown, not the paged list view.
  const screensQuery = useQuery({
    queryKey: ['new-recording-screens'],
    queryFn: () => listAllScreens(),
    enabled: open && step === 'screen',
    staleTime: 30_000,
  });
  const screens = screensQuery.data ?? [];

  const close = (): void => onOpenChange(false);

  const handleStart = async (): Promise<void> => {
    if (submitting || !screenId) return;
    setSubmitting(true);
    try {
      await recordScreen(screenId, durationSeconds);
      close();
      notify.success(tr('toast.started'), {
        description: tr('toast.startedHint'),
        action: {
          label: tr('toast.viewRecordings'),
          onClick: () => router.push('/recordings'),
        },
      });
    } catch (err: unknown) {
      // 403 = over storage quota; 404 = screen vanished mid-flow. Everything
      // else falls back to the normalized error message.
      if (err instanceof ApiError && err.status === 403) {
        notify.error(tr('toast.quotaExceeded'));
      } else if (err instanceof ApiError && err.status === 404) {
        notify.error(tr('toast.notFound'));
      } else {
        notify.error(tr('toast.failed', { reason: formatErrorMessage(err) }));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent className="max-w-lg" data-testid="new-recording-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>
            {step === 'choose' ? t('description') : t('pickScreen')}
          </DialogDescription>
        </DialogHeader>

        {step === 'choose' ? (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setStep('screen')}
              data-testid="new-recording-option-screen"
              className="flex w-full items-start gap-3 rounded-lg border border-border bg-bg-tertiary p-3 text-left transition-colors hover:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
            >
              <MonitorPlay
                className="mt-0.5 h-5 w-5 shrink-0 text-accent-primary"
                aria-hidden
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-text-primary">
                  {t('screenOption')}
                </span>
                <span className="block text-xs text-text-secondary">
                  {t('screenOptionDesc')}
                </span>
              </span>
            </button>

            <Link
              href="/designs"
              onClick={close}
              data-testid="new-recording-option-design"
              className="flex w-full items-start gap-3 rounded-lg border border-border bg-bg-tertiary p-3 text-left transition-colors hover:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
            >
              <Palette
                className="mt-0.5 h-5 w-5 shrink-0 text-accent-primary"
                aria-hidden
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-text-primary">
                  {t('designOption')}
                </span>
                <span className="block text-xs text-text-secondary">
                  {t('designOptionDesc')}
                </span>
              </span>
            </Link>

            <div
              data-testid="new-recording-option-other"
              className="flex w-full items-start gap-3 rounded-lg border border-dashed border-border bg-bg-secondary/40 p-3 text-left"
            >
              <Layers
                className="mt-0.5 h-5 w-5 shrink-0 text-text-tertiary"
                aria-hidden
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-text-secondary">
                  {t('otherOption')}
                </span>
                <span className="block text-xs text-text-tertiary">
                  {t('otherOptionDesc')}
                </span>
              </span>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="new-recording-screen">{t('screenLabel')}</Label>
              {screensQuery.isLoading ? (
                <p className="text-sm text-text-tertiary">
                  {t('loadingScreens')}
                </p>
              ) : screens.length === 0 ? (
                <p className="text-sm text-text-secondary" data-testid="new-recording-no-screens">
                  {t('noScreens')}
                </p>
              ) : (
                <Select
                  id="new-recording-screen"
                  value={screenId}
                  disabled={submitting}
                  onChange={(e) => setScreenId(e.target.value)}
                  data-testid="new-recording-screen-select"
                >
                  <option value="" disabled>
                    {t('screenPlaceholder')}
                  </option>
                  {screens.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="new-recording-duration">
                {tr('durationLabel')}
              </Label>
              <Select
                id="new-recording-duration"
                value={String(durationSeconds)}
                disabled={submitting || screens.length === 0}
                onChange={(e) => setDurationSeconds(Number(e.target.value))}
                data-testid="new-recording-duration"
              >
                {DURATION_OPTIONS_SEC.map((sec) => (
                  <option key={sec} value={sec}>
                    {sec < 60
                      ? tr('durationSeconds', { count: sec })
                      : tr('durationMinutes', { count: sec / 60 })}
                  </option>
                ))}
              </Select>
            </div>

            <p className="text-xs text-text-tertiary">{t('nowShowingNote')}</p>
          </div>
        )}

        <DialogFooter>
          {step === 'screen' ? (
            <>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setStep('choose')}
                disabled={submitting}
              >
                {t('back')}
              </Button>
              <Button
                type="button"
                onClick={() => void handleStart()}
                disabled={submitting || !screenId || screens.length === 0}
                data-testid="new-recording-start"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    {tr('starting')}
                  </>
                ) : (
                  <>
                    <Video className="h-4 w-4" aria-hidden />
                    {t('start')}
                  </>
                )}
              </Button>
            </>
          ) : (
            <Button type="button" variant="secondary" onClick={close}>
              {tCommon('cancel')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
