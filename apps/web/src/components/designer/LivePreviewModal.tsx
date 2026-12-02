'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Cast, Circle, Loader2, Square, X } from 'lucide-react';
import { notify } from '@/lib/notify';
import {
  OrgRole,
  ScreenStatus,
  type Screen,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { Alert } from '@/components/shared/alert';
import { listScreens } from '@/lib/screens-api';
import { useLivePreview } from '@/hooks/useLivePreview';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import type { LivePreviewState } from '@/lib/live-preview-client';
import {
  PreviewRecorder,
  type RecorderState,
} from '@/lib/preview-recorder';
import {
  createPendingRecording,
  failRecording,
  finalizeRecording,
  uploadRecordingBlob,
} from '@/lib/recordings-api';
import { uploadRecordingChunked } from '@/lib/recording-uploader';
import { assertApiAuthContext, type ApiAuthContext } from '@/lib/api-client';
import { useScreensList, useScreensStore } from '@/stores/screensStore';
import { useAuthStore } from '@/stores/authStore';
import { formatErrorMessage } from '@/lib/utils';
import { cn } from '@/lib/utils';

interface LivePreviewModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The HTML canvas element backing the designer Fabric instance. Required
   * to start a session; if null, the start button is disabled with a tooltip.
   */
  getCanvas: () => HTMLCanvasElement | null;
}

const ALLOWED_ROLES: ReadonlyArray<OrgRole> = [
  OrgRole.OWNER,
  OrgRole.ADMIN,
  OrgRole.EDITOR,
];

/**
 * The `designer.livePreview` translator. `useTranslations` returns a
 * callable indexed by message key; we alias its type so the module-level
 * helper functions can accept it without depending on `any`.
 */
type LivePreviewT = ReturnType<typeof useTranslations<'designer.livePreview'>>;

function statusLabel(status: ScreenStatus, t: LivePreviewT): string {
  switch (status) {
    case ScreenStatus.ONLINE:
      return t('status.online');
    case ScreenStatus.OFFLINE:
      return t('status.offline');
    case ScreenStatus.PAIRING:
      return t('status.pairing');
    case ScreenStatus.ERROR:
      return t('status.error');
    default:
      return t('status.unknown');
  }
}

function statusPillClass(status: ScreenStatus): string {
  switch (status) {
    case ScreenStatus.ONLINE:
      return 'bg-[color-mix(in_oklch,var(--success-500)_14%,transparent)] text-[var(--success-300)] border-[color-mix(in_oklch,var(--success-500)_30%,transparent)]';
    case ScreenStatus.PAIRING:
      return 'bg-[color-mix(in_oklch,var(--warning-500)_14%,transparent)] text-[var(--warning-300)] border-[color-mix(in_oklch,var(--warning-500)_30%,transparent)]';
    case ScreenStatus.ERROR:
      return 'bg-[color-mix(in_oklch,var(--error-500)_14%,transparent)] text-[var(--error-300)] border-[color-mix(in_oklch,var(--error-500)_30%,transparent)]';
    case ScreenStatus.OFFLINE:
    default:
      return 'bg-[color-mix(in_oklch,var(--neutral-500)_14%,transparent)] text-[var(--text-3)] border-[var(--border-2)]';
  }
}

/**
 * Per-screen status indicator (small dot). Driven by the live-preview
 * client's per-screen lifecycle state. Returns `null` when the screen
 * isn't currently a broadcast target so the row stays uncluttered.
 */
function PerScreenStatusDot({
  screenId,
  state,
  t,
}: {
  screenId: string;
  state: LivePreviewState | undefined;
  t: LivePreviewT;
}): JSX.Element | null {
  if (!state || state === 'idle') return null;
  let className: string;
  let label: string;
  switch (state) {
    case 'live':
      className = 'bg-[var(--success-500)]';
      label = t('perScreen.live');
      break;
    case 'connecting':
      className = 'bg-[var(--warning-500)] animate-pulse';
      label = t('perScreen.connecting');
      break;
    case 'reconnecting':
      className = 'bg-[var(--warning-500)] animate-pulse';
      label = t('perScreen.reconnecting');
      break;
    case 'disconnected':
      className = 'bg-[var(--error-500)]';
      label = t('perScreen.disconnected');
      break;
    case 'error':
    default:
      className = 'bg-[var(--error-500)]';
      label = t('perScreen.error');
      break;
  }
  return (
    <span
      data-testid={'live-preview-screen-' + screenId + '-status'}
      data-state={state}
      title={label}
      aria-label={label}
      className={cn('inline-block h-2.5 w-2.5 rounded-full', className)}
    />
  );
}

/**
 * "Send to screens" modal: lists every screen in the active org. Users
 * tick a checkbox next to each screen they want to broadcast to and hit
 * "Send to N screens". The modal stays mounted while the preview is
 * live so the user can stop targets explicitly.
 *
 * Closing the modal does NOT stop in-flight previews — the user must
 * hit "Stop"/"Stop all" explicitly.
 */
export function LivePreviewModal({
  open,
  onOpenChange,
  getCanvas,
}: LivePreviewModalProps): JSX.Element | null {
  const screens = useScreensList();
  const setScreens = useScreensStore((s) => s.setScreens);
  const { formatDateTime } = useDateFormatter();
  const t = useTranslations('designer.livePreview');

  const accessToken = useAuthStore((s) => s.accessToken);
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const orgs = useAuthStore((s) => s.organizations);

  const currentRole = useMemo<OrgRole | null>(() => {
    if (!activeOrgId) return null;
    return orgs.find((o) => o.id === activeOrgId)?.role ?? null;
  }, [orgs, activeOrgId]);
  const hasPermission =
    currentRole !== null && ALLOWED_ROLES.includes(currentRole);

  const {
    start,
    stop,
    state,
    perScreenState,
    targetScreenIds,
    getCapturedStream,
    lastError,
  } = useLivePreview();

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Track A 7.2 — local recording state. The recorder instance lives in
  // a ref so re-renders don't trigger reconstruction; the UI mirrors
  // its state via `recorderState` and re-reads `getElapsedMs()` on a
  // 500ms interval while `'recording'`.
  const recorderRef = useRef<PreviewRecorder | null>(null);
  const [recorderState, setRecorderState] = useState<RecorderState>('idle');
  const [recordingElapsedMs, setRecordingElapsedMs] = useState(0);

  // Track A 7.4 — server-side upload bookkeeping. `pendingRecordingId`
  // tracks the row id created by `POST /v1/preview-recordings` so we
  // can finalize / fail it after the PUT settles. `uploadProgress`
  // mirrors the XHR progress event for the inline progress bar.
  // `lastBlobRef` retains the local capture while upload runs. Finalize
  // derives authoritative byte usage from object storage, not the client.
  const [pendingRecordingId, setPendingRecordingId] = useState<string | null>(
    null,
  );
  const [uploadProgress, setUploadProgress] = useState<{
    loaded: number;
    total: number;
  } | null>(null);
  const lastBlobRef = useRef<Blob | null>(null);
  const recordingUploadInFlight = useRef(false);

  // Local checkbox selection — survives only while modal is open. We
  // store a Set rather than an array so toggle is O(1) and equality
  // checks against `targetScreenIds` are cheap.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  // Lazy-load the screens list on first open if the store is empty.
  useEffect(() => {
    if (!open) return;
    if (screens.length > 0) return;
    if (!accessToken || !activeOrgId) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    listScreens()
      .then((data) => {
        if (cancelled) return;
        setScreens(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(formatErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, screens.length, accessToken, activeOrgId, setScreens]);

  // Reset selection when the modal closes.
  useEffect(() => {
    if (!open) {
      setSelected(new Set());
      setActionError(null);
    }
  }, [open]);

  const targetScreens: Screen[] = useMemo(() => {
    if (targetScreenIds.length === 0) return [];
    const byId = new Map(screens.map((s) => [s.id, s]));
    const out: Screen[] = [];
    for (const id of targetScreenIds) {
      const found = byId.get(id);
      if (found) out.push(found);
    }
    return out;
  }, [screens, targetScreenIds]);

  const isBroadcasting = state !== 'idle';
  const selectedCount = selected.size;

  // Count per-state breakdown for status banner.
  const stateCounts = useMemo(() => {
    let live = 0;
    let connecting = 0;
    let reconnecting = 0;
    let errored = 0;
    let disconnected = 0;
    for (const s of perScreenState.values()) {
      if (s === 'live') live += 1;
      else if (s === 'connecting') connecting += 1;
      else if (s === 'reconnecting') reconnecting += 1;
      else if (s === 'error') errored += 1;
      else if (s === 'disconnected') disconnected += 1;
    }
    return { live, connecting, reconnecting, errored, disconnected };
  }, [perScreenState]);

  const toggleSelected = (screen: Screen, next: boolean): void => {
    if (screen.status !== ScreenStatus.ONLINE) return;
    if (isBroadcasting) return;
    setSelected((prev) => {
      const updated = new Set(prev);
      if (next) updated.add(screen.id);
      else updated.delete(screen.id);
      return updated;
    });
  };

  const handleSend = async (): Promise<void> => {
    if (isBroadcasting) {
      notify.error(t('toasts.alreadyRunning'));
      return;
    }
    if (selectedCount === 0) return;
    const canvas = getCanvas();
    if (!canvas) {
      notify.error(t('toasts.canvasNotReady'));
      return;
    }
    const ids = Array.from(selected);
    setActionError(null);
    setPending(true);
    try {
      await start(ids, canvas);
      notify.success(t('toasts.sending', { count: ids.length }));
    } catch (err: unknown) {
      const message = formatErrorMessage(err);
      setActionError(message);
      notify.error(t('toasts.failedStart', { message }));
    } finally {
      setPending(false);
    }
  };

  const handleStopAll = async (): Promise<void> => {
    setActionError(null);
    try {
      await stop();
      notify.info(t('toasts.stopped'));
    } catch (err: unknown) {
      const message = formatErrorMessage(err);
      setActionError(message);
      notify.error(t('toasts.failedStop', { message }));
    }
  };

  // Track A 7.2 — assemble the webm blob into a download. Triggered
  // from the recorder's `onStop` callback once the final chunk has
  // been flushed. The 1s `revokeObjectURL` delay matches the guidance
  // in the spec: revoking immediately can cancel an in-flight
  // download in some browsers.
  //
  // Track A 7.4 — also stash the blob in `lastBlobRef` so the
  // `uploadTo.onUploaded` callback can stamp `sizeBytes` on
  // `finalizeRecording`. The local download path stays unchanged so
  // an upload failure still leaves the user with the webm.
  const handleRecordingBlob = useCallback(
    (blob: Blob): void => {
      lastBlobRef.current = blob;
      if (blob.size === 0) {
        notify.warning(t('toasts.recordingNoData'));
        return;
      }
      let url: string;
      try {
        url = URL.createObjectURL(blob);
      } catch (error: unknown) {
        notify.error(
          t('toasts.failedPrepareRecording', {
            message: formatErrorMessage(error),
          }),
        );
        return;
      }
      const filename =
        'vewport-preview-' +
        new Date().toISOString().replace(/[:.]/g, '-') +
        '.webm';
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1_000);
      notify.success(t('toasts.recordingDownloaded'));
    },
    [t],
  );

  /**
   * Session 8.1 Track B — threshold above which we switch from the
   * single-PUT presigned upload to the chunked / resumable multipart
   * flow. Blobs below this stay on the simple path; blobs at or above
   * are uploaded in 8 MiB parts so a network blip can resume rather
   * than start over from byte 0.
   */
  const CHUNKED_UPLOAD_THRESHOLD_BYTES = 200 * 1024 * 1024;

  /**
   * Session 8.1 Track B — chunked-upload runner. Used when the
   * assembled blob is ≥ `CHUNKED_UPLOAD_THRESHOLD_BYTES`. Streams 8 MiB
   * parts to per-part presigned URLs with bounded parallelism + retry,
   * then transitions the row to `processing` server-side. Cleans the
   * progress UI on success / abort.
   *
   * Errors are surfaced via toast — the local-download path already
   * fired in `handleRecordingBlob`, so the user retains a working
   * webm even if the chunked upload fails after retries.
   */
  const runChunkedUpload = useCallback(
    async (blob: Blob, expectedAuthContext: ApiAuthContext): Promise<void> => {
      const mimeType =
        recorderRef.current?.getMimeType() ??
        (blob.type.length > 0 ? blob.type : 'video/webm');
      setUploadProgress({ loaded: 0, total: blob.size });
      try {
        const result = await uploadRecordingChunked({
          recordingBlob: blob,
          mimeType,
          expectedAuthContext,
          onProgress: (loaded, total) => {
            setUploadProgress({ loaded, total });
          },
        });
        setPendingRecordingId(result.recordingId);
        notify.success(t('toasts.recordingUploaded'));
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') {
          notify.info(t('toasts.uploadCancelled'));
        } else {
          notify.error(
            t('toasts.chunkedUploadFailed', {
              message: formatErrorMessage(err),
            }),
          );
        }
      } finally {
        setUploadProgress(null);
        setPendingRecordingId(null);
        lastBlobRef.current = null;
      }
    },
    [t],
  );

  /** Capture locally first; authorize the exact assembled Blob before upload. */
  const handleStartRecording = useCallback(async (): Promise<void> => {
    if (recordingUploadInFlight.current || recorderRef.current) return;
    if (!userId || !activeOrgId) return;
    const expectedAuthContext = { userId, organizationId: activeOrgId };
    const stream = getCapturedStream();
    if (!stream) {
      notify.error(t('toasts.recordingUnsupported'));
      return;
    }
    const name = t('recordingName', { date: formatDateTime(new Date()) });
    const capturedScreenIds = targetScreenIds.slice();
    let startedAtMs = Date.now();
    let durationAtStopMs = 0;
    lastBlobRef.current = null;

    const dispatchUpload = async (blob: Blob, durationMs: number, mimeType: string): Promise<void> => {
      recordingUploadInFlight.current = true;
      if (blob.size >= CHUNKED_UPLOAD_THRESHOLD_BYTES) {
        try { await runChunkedUpload(blob, expectedAuthContext); }
        finally { recordingUploadInFlight.current = false; }
        return;
      }
      setUploadProgress({ loaded: 0, total: blob.size });
      let pendingId: string | null = null;
      try {
        assertApiAuthContext(expectedAuthContext);
        const pending = await createPendingRecording({
          name, targetScreenIds: capturedScreenIds,
          startedAt: new Date(startedAtMs).toISOString(), sizeBytes: blob.size,
        }, { expectedAuthContext });
        pendingId = pending.id;
        assertApiAuthContext(expectedAuthContext);
        setPendingRecordingId(pending.id);
        await uploadRecordingBlob(pending.presignedUploadUrl, blob, (loaded, total) => {
          setUploadProgress({ loaded, total });
        });
        await finalizeRecording(pending.id, { sizeBytes: blob.size, durationMs, mimeType }, { expectedAuthContext });
        notify.success(t('toasts.recordingUploaded'));
      } catch {
        if (pendingId) {
          try { await failRecording(pendingId, { reason: 'Recording upload or finalization failed' }, { expectedAuthContext }); }
          catch {
            notify.error(t('toasts.uploadFailedLocal'));
            return;
          }
        }
        notify.error(t('toasts.uploadFailedLocal'));
      } finally {
        recordingUploadInFlight.current = false;
        setPendingRecordingId(null);
        setUploadProgress(null);
        lastBlobRef.current = null;
      }
    };

    const recorder = new PreviewRecorder({
      stream,
      onStop: (blob) => {
        const mimeType = recorder.getMimeType() ?? (blob.type || 'video/webm');
        const durationMs = durationAtStopMs || Math.max(0, Date.now() - startedAtMs);
        recorderRef.current = null;
        handleRecordingBlob(blob);
        if (blob.size === 0) {
          lastBlobRef.current = null;
          return;
        }
        void dispatchUpload(blob, durationMs, mimeType);
      },
      onStateChange: (next) => {
        if (next === 'recording') startedAtMs = Date.now();
        if (next === 'stopping') durationAtStopMs = Math.max(0, Date.now() - startedAtMs);
        setRecorderState(next);
        if (next === 'recording' || next === 'idle') setRecordingElapsedMs(0);
      },
    });
    recorderRef.current = recorder;
    recorder.start();
    if (recorder.getState() !== 'recording') {
      recorderRef.current = null;
      notify.error(t('toasts.recorderFailedToStart'));
    }
  }, [getCapturedStream, handleRecordingBlob, targetScreenIds, t, runChunkedUpload, userId, activeOrgId]);

  const handleStopRecording = useCallback((): void => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (recorder.getState() !== 'recording') return;
    recorder.stop();
  }, []);

  // Tick the recording elapsed timer at 500ms while recording. The
  // recorder owns the authoritative timestamp; we just re-read it.
  useEffect(() => {
    if (recorderState !== 'recording') return;
    const handle = setInterval(() => {
      const recorder = recorderRef.current;
      if (!recorder) return;
      setRecordingElapsedMs(recorder.getElapsedMs());
    }, 500);
    return () => {
      clearInterval(handle);
    };
  }, [recorderState]);

  // Auto-stop the recorder if the live preview ends mid-recording so
  // the user doesn't lose the partial blob. Triggers when the
  // aggregate state flips out of `'live'` / `'reconnecting'` /
  // `'connecting'` while a recording is active.
  useEffect(() => {
    if (recorderState !== 'recording') return;
    const previewActive =
      state === 'live' ||
      state === 'reconnecting' ||
      state === 'connecting';
    if (previewActive) return;
    const recorder = recorderRef.current;
    if (!recorder) return;
    recorder.stop();
  }, [state, recorderState]);

  // Auto-stop on unmount — the recorder's onStop callback delivers
  // the partial blob to the user. We don't await; the recorder is
  // synchronous up to the final dataavailable flush.
  useEffect(() => {
    return () => {
      const recorder = recorderRef.current;
      if (!recorder) return;
      if (recorder.getState() === 'recording') {
        recorder.stop();
      }
    };
  }, []);

  // Permission gate — placed AFTER all hooks so the hook order stays
  // stable across renders (rules-of-hooks). When the viewer lacks
  // permission, we render nothing; the hooks above are inert in that
  // state because nothing in the JSX ever triggers them.
  if (!hasPermission) {
    return null;
  }

  const banner = renderBanner(
    state,
    targetScreens,
    stateCounts,
    actionError,
    lastError,
    t,
  );

  // "Stop" vs "Stop all" — the latter when more than one screen is live.
  const stopLabel =
    targetScreenIds.length > 1 ? t('stopAll') : t('stop');

  // Send button: disabled when nothing checked, the broadcast is in
  // flight, OR a connecting/live/reconnecting state is already on the
  // wire.
  const sendDisabled =
    selectedCount === 0 ||
    pending ||
    state === 'connecting' ||
    state === 'live' ||
    state === 'reconnecting';

  const sendLabel =
    selectedCount === 0 ? t('send') : t('sendTo', { count: selectedCount });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg"
        data-testid="live-preview-modal"
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="max-h-80 overflow-y-auto rounded-md border border-border bg-bg-secondary">
          {loading ? (
            <div className="flex items-center justify-center p-6">
              <LoadingSpinner />
            </div>
          ) : loadError ? (
            <div className="p-4">
              <Alert variant="error">{loadError}</Alert>
            </div>
          ) : screens.length === 0 ? (
            <div className="p-6 text-center text-sm text-text-secondary">
              {t('emptyScreens')}
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {screens.map((screen) => {
                const online = screen.status === ScreenStatus.ONLINE;
                const isChecked = selected.has(screen.id);
                const isLiveTarget = targetScreenIds.includes(screen.id);
                const perScreen = perScreenState.get(screen.id);
                const checkboxDisabled = !online || isBroadcasting;
                return (
                  <li key={screen.id}>
                    <label
                      htmlFor={'live-preview-row-' + screen.id}
                      className={cn(
                        'flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors',
                        checkboxDisabled
                          ? 'cursor-not-allowed opacity-60'
                          : 'hover:bg-bg-tertiary',
                        isLiveTarget && 'bg-bg-tertiary',
                      )}
                      title={
                        online
                          ? t('rowTitleSend', { name: screen.name })
                          : t('rowTitleOffline')
                      }
                      data-testid={'live-preview-screen-' + screen.id}
                    >
                      <input
                        id={'live-preview-row-' + screen.id}
                        type="checkbox"
                        checked={isChecked}
                        disabled={checkboxDisabled}
                        onChange={(e) =>
                          toggleSelected(screen, e.target.checked)
                        }
                        data-testid={
                          'live-preview-screen-' + screen.id + '-checkbox'
                        }
                        className="h-4 w-4 shrink-0 cursor-pointer rounded border-border bg-bg-secondary text-accent-primary focus:ring-2 focus:ring-accent-primary/40 disabled:cursor-not-allowed"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-text-primary">
                          {screen.name}
                        </div>
                        <div className="truncate text-xs text-text-secondary">
                          {screen.slug}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <PerScreenStatusDot
                          screenId={screen.id}
                          state={perScreen}
                          t={t}
                        />
                        <span
                          className={cn(
                            'rounded-full border px-2.5 py-0.5 text-xs font-medium',
                            statusPillClass(screen.status),
                          )}
                        >
                          {statusLabel(screen.status, t)}
                        </span>
                      </div>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {banner}

        {uploadProgress !== null ? (
          <div
            data-testid="live-preview-upload-progress"
            data-recording-id={pendingRecordingId ?? undefined}
            className="space-y-1 rounded-md border border-border bg-bg-secondary px-3 py-2"
          >
            <div className="text-xs text-text-secondary">
              {t('uploading', {
                percent:
                  uploadProgress.total > 0
                    ? Math.round(
                        (uploadProgress.loaded / uploadProgress.total) * 100,
                      )
                    : 0,
              })}
            </div>
            <div className="h-1 rounded bg-bg-tertiary">
              <div
                className="h-full rounded bg-accent-primary transition-[width] duration-150"
                style={{
                  width:
                    (uploadProgress.total > 0
                      ? (uploadProgress.loaded / uploadProgress.total) * 100
                      : 0) + '%',
                }}
              />
            </div>
          </div>
        ) : null}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
          >
            {t('close')}
          </Button>
          {state === 'live' || recorderState !== 'idle' ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                if (recorderState === 'recording') {
                  handleStopRecording();
                } else if (recorderState === 'idle') {
                  void handleStartRecording();
                }
              }}
              disabled={recorderState === 'stopping' || uploadProgress !== null}
              data-testid={
                recorderState === 'recording'
                  ? 'live-preview-record-stop'
                  : 'live-preview-record-start'
              }
              title={
                recorderState === 'recording'
                  ? t('recordStopTitle')
                  : t('recordStartTitle')
              }
            >
              {recorderState === 'recording' ? (
                <>
                  <Square
                    className="h-3.5 w-3.5 fill-[var(--error-500)] text-[var(--error-500)]"
                  />
                  {t('recordingElapsed', {
                    time: formatElapsed(recordingElapsedMs),
                  })}
                </>
              ) : recorderState === 'stopping' ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('saving')}
                </>
              ) : (
                <>
                  <Circle
                    className="h-3.5 w-3.5 fill-[var(--error-500)] text-[var(--error-500)]"
                  />
                  {t('record')}
                </>
              )}
            </Button>
          ) : null}
          {isBroadcasting ? (
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                void handleStopAll();
              }}
              data-testid="live-preview-stop"
            >
              <X className="h-4 w-4" /> {stopLabel}
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                void handleSend();
              }}
              disabled={sendDisabled}
              data-testid="live-preview-send"
            >
              {pending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Cast className="h-4 w-4" />
              )}
              {sendLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Format a duration in milliseconds as `MM:SS`. Wraps to `99:59` after
 * 99 minutes — long-running designer recordings are unusual but the
 * cap keeps the button width stable.
 */
function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.min(99, Math.floor(totalSeconds / 60));
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return mm + ':' + ss;
}

interface StateCounts {
  live: number;
  connecting: number;
  reconnecting: number;
  errored: number;
  disconnected: number;
}

function renderBanner(
  state: LivePreviewState,
  targetScreens: ReadonlyArray<Screen>,
  counts: StateCounts,
  actionError: string | null,
  lastError: { code: string; busyDesigner?: { name: string } } | null,
  t: LivePreviewT,
): JSX.Element | null {
  if (state === 'idle' && !actionError && !lastError) return null;

  // Session 7.2 Track C — cross-designer collision. Render the busy
  // designer's name verbatim so the user knows exactly who to ask.
  if (
    lastError &&
    lastError.code === 'PREVIEW_BUSY' &&
    lastError.busyDesigner
  ) {
    return (
      <div data-testid="live-preview-banner">
        <Alert variant="error">
          {t('banner.alreadyLiveBy', { name: lastError.busyDesigner.name })}
        </Alert>
      </div>
    );
  }

  if (actionError) {
    return (
      <div data-testid="live-preview-banner">
        <Alert variant="error">
          {t('banner.actionError', { message: actionError })}
        </Alert>
      </div>
    );
  }

  if (state === 'error') {
    const n = Math.max(counts.errored, 1);
    return (
      <div data-testid="live-preview-banner">
        <Alert variant="error">{t('banner.errorOnScreens', { count: n })}</Alert>
      </div>
    );
  }

  if (state === 'connecting') {
    return (
      <div data-testid="live-preview-banner">
        <Alert variant="info">
          <Loader2 className="h-3.5 w-3.5 mr-2 inline animate-spin" />
          {t('banner.connecting')}
        </Alert>
      </div>
    );
  }

  if (state === 'reconnecting') {
    const n = Math.max(counts.reconnecting, 1);
    return (
      <div data-testid="live-preview-banner">
        <Alert variant="warning">
          <Loader2 className="h-3.5 w-3.5 mr-2 inline animate-spin" />
          {t('banner.reconnectingOnScreens', { count: n })}
        </Alert>
      </div>
    );
  }

  if (state === 'live') {
    const liveN = counts.live > 0 ? counts.live : targetScreens.length;
    const errN = counts.errored + counts.disconnected;
    let text: string;
    if (errN > 0) {
      text = t('banner.liveWithErrors', { count: liveN, errors: errN });
    } else if (liveN === 1 && targetScreens[0]) {
      text = t('banner.liveOnName', { name: targetScreens[0].name });
    } else {
      text = t('banner.liveOnScreens', { count: liveN });
    }
    return (
      <div data-testid="live-preview-banner">
        <Alert variant="success">
          <Cast className="h-3.5 w-3.5 mr-2 inline" />
          {text}
        </Alert>
      </div>
    );
  }

  if (state === 'disconnected') {
    return (
      <div data-testid="live-preview-banner">
        <Alert variant="warning">{t('banner.disconnected')}</Alert>
      </div>
    );
  }
  return null;
}
