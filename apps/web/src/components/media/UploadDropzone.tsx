'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDropzone, type FileRejection } from 'react-dropzone';
import { type MediaAsset, type StorageUsage } from '@vewport/shared-types';
import {
  UploadCloud,
  X,
  CheckCircle2,
  AlertCircle,
  Ban,
  Loader2,
  ChevronDown,
  ChevronUp,
  RotateCw,
  RotateCcw,
} from 'lucide-react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { ApiError, assertApiAuthContext, type ApiAuthContext } from '@/lib/api-client';
import { controlledIntentFromError, type ControlledUploadIntent } from '@/lib/controlled-upload';
import { env } from '@/lib/env';
import {
  PRESIGNED_UPLOAD_THRESHOLD_BYTES,
  uploadMedia,
  recoverUploadedMedia,
  repairUploadedMediaTags,
  type UploadProgress,
} from '@/lib/media-api';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';
import { useAuthStore } from '@/stores/authStore';
import { remainingBytes, useFormatBytes } from './format';

// Mirrors the server's IMAGE/VIDEO/AUDIO allowlists in
// apps/api/src/modules/media/media.service.ts. The `.ext` arrays let
// react-dropzone accept a file whose browser-reported MIME is a bare
// application/octet-stream (common for audio) by matching the extension —
// the API applies the same trusted-extension fallback.
const ACCEPTED_MIME = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/gif': ['.gif'],
  'image/webp': ['.webp'],
  'image/svg+xml': ['.svg'],
  'video/mp4': ['.mp4'],
  'video/webm': ['.webm'],
  'video/quicktime': ['.mov'],
  'audio/mpeg': ['.mp3'],
  'audio/mp3': ['.mp3'],
  'audio/wav': ['.wav'],
  'audio/x-wav': ['.wav'],
  'audio/ogg': ['.ogg', '.oga'],
  'audio/aac': ['.aac'],
  'audio/mp4': ['.m4a'],
  'audio/x-m4a': ['.m4a'],
  'audio/webm': ['.weba'],
};

const MAX_CONCURRENT = 3;

/**
 * Hard cap for a single file — 5 GB matches the API's `PresignedUploadDto`
 * `size` ceiling. Files at or above `PRESIGNED_UPLOAD_THRESHOLD_BYTES`
 * use the presigned S3 direct-upload flow automatically.
 */
const MAX_FILE_BYTES = 5 * 1024 * 1024 * 1024;

/**
 * SA-2 — a large drag-and-drop batch can trip the API's global throttler and
 * come back 429. Rather than fail those jobs we re-queue them with an
 * exponential back-off (honouring a server `Retry-After` when present) up to
 * this many attempts before giving up. The base/cap bound the back-off window.
 */
const MAX_RETRY_ATTEMPTS = 5;
const RETRY_BASE_MS = 1_000;
const RETRY_CAP_MS = 30_000;

/**
 * Back-off delay for the Nth retry (1-indexed), honouring a server-supplied
 * `Retry-After` (seconds) when it is larger than our computed window. Falls
 * back to capped exponential `RETRY_BASE_MS * 2^(attempt-1)`.
 */
function retryDelayMs(attempt: number, retryAfterSeconds: number | null): number {
  const exponential = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (attempt - 1));
  const serverMs =
    retryAfterSeconds !== null && retryAfterSeconds >= 0
      ? retryAfterSeconds * 1_000
      : 0;
  return Math.max(exponential, serverMs);
}

type UploadJobStatus =
  | 'queued'
  | 'uploading'
  | 'retrying'
  | 'success'
  | 'error'
  | 'cancelled';

interface UploadJob {
  id: string;
  file: File;
  status: UploadJobStatus;
  progress: number;
  /** Number of 429-triggered re-queues so far; bounds the back-off. */
  retries: number;
  context: ApiAuthContext;
  scopeGeneration: number;
  tags?: string[];
  controlledIntent?: ControlledUploadIntent;
  recovery?: { stage: 'finalize' | 'tags'; mediaId: string } | { stage: 'blocked' | 'controlled' };
  error?: string;
  asset?: MediaAsset;
}

function matchesUploadContext(context: ApiAuthContext): boolean {
  const state = useAuthStore.getState();
  return Boolean(state.accessToken) && state.user?.id === context.userId && state.activeOrgId === context.organizationId;
}

function recoveryFromError(error: unknown): UploadJob['recovery'] {
  if (controlledIntentFromError(error)) return { stage: 'controlled' };
  if (!(error instanceof ApiError) || !['INVALID_UPLOAD_CONTRACT', 'UPLOAD_TRANSPORT_UNCONFIRMED', 'UPLOAD_FINALIZATION_UNCONFIRMED', 'UPLOAD_FINALIZATION_FAILED', 'UPLOAD_METADATA_FAILED'].includes(error.code)) return undefined;
  if (error.code === 'INVALID_UPLOAD_CONTRACT') return { stage: 'blocked' };
  const details = error.details;
  if (typeof details !== 'object' || details === null || !('mediaId' in details) || typeof details.mediaId !== 'string'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(details.mediaId)) return { stage: 'blocked' };
  return { stage: error.code === 'UPLOAD_METADATA_FAILED' ? 'tags' : 'finalize', mediaId: details.mediaId };
}

interface UploadDropzoneProps {
  onUploaded?: (asset: MediaAsset, duplicate: boolean) => void;
  onError?: (error: unknown, file: File) => void;
  defaultTags?: string[];
  className?: string;
  compact?: boolean;
  /**
   * Storage-usage snapshot for a client-side quota precheck (Phase 5, ADR
   * 192) — the total size of a newly dropped batch (plus whatever is still
   * queued/uploading/retrying) is compared against the remaining quota
   * BEFORE any bytes leave the browser, so an oversized batch fails fast
   * with one clear message instead of streaming to the server and only
   * then hitting `STORAGE_QUOTA_EXCEEDED`. Omit (or pass `null`/an
   * unlimited plan) to skip the precheck — some embeddings of this
   * component (e.g. the compact designer picker) don't fetch usage
   * themselves, and the server still enforces the real limit either way.
   */
  usage?: StorageUsage | null;
}

export function UploadDropzone({
  onUploaded,
  onError,
  defaultTags,
  className,
  compact = false,
  usage = null,
}: UploadDropzoneProps): JSX.Element {
  const tUpload = useTranslations('media.upload');
  const fmtBytes = useFormatBytes();
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  // `jobsRef.current` is the SYNCHRONOUS source of truth for job state — every
  // writer (`updateJob`, the drop handler, `clearDone`) mutates it directly
  // and passes that exact array to `setJobs`, rather than letting this ref
  // trail behind React's render cycle. It deliberately does NOT re-sync from
  // the `jobs` state variable on render (no `jobsRef.current = jobs` here):
  // a same-tick pump→runUpload→catch→pump chain (e.g. an immediately-
  // rejecting upload, no macrotask boundary to let React catch up — real XHR
  // failures always have one, a synchronously-rejecting mock does not) could
  // otherwise re-read a stale pre-render snapshot mid-chain and re-dispatch
  // the SAME already-failed job forever. `jobs` (the state variable) still
  // drives rendering as normal; `jobsRef.current` is only for out-of-render
  // reads (`pump`, `cancelJob`, the quota precheck).
  const jobsRef = useRef<UploadJob[]>([]);
  const mountedRef = useRef(true);
  const scopeGenerationRef = useRef(0);
  const runUploadRef = useRef<((job: UploadJob) => Promise<void>) | null>(null);
  // SA-2 fix — a DETERMINISTIC in-flight counter, mutated synchronously the
  // instant a job is dispatched (not derived from a render-synced ref). The
  // old code counted `status === 'uploading'` rows in `jobsRef.current`, which
  // lags the setState that starts a job, so interleaved pumps mis-counted free
  // slots and could leave 'queued' jobs stuck at 0 %. This counter is the
  // single source of truth for how many uploads are actually running.
  const inFlightRef = useRef(0);
  const pumpScheduled = useRef(false);
  // setTimeout handles for jobs waiting out a 429 back-off, keyed by job id
  // so a Cancel on a 'retrying' job can find and clear its own timer without
  // resurrecting it later. Cleared on unmount.
  const retryTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // Live AbortController per in-flight job, keyed by job id — lets Cancel
  // reach the actual XHR/fetch for a job that is currently 'uploading'.
  // Populated at the top of `runUpload`, cleared in its `finally`.
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  // Job ids a Cancel click aborted, so `runUpload`'s catch can tell "the user
  // cancelled this" apart from a genuine network/server failure — the two
  // transports (multipart XHR vs. presigned S3 fetch+XHR) don't reject with
  // a consistent error shape on abort, so this explicit marker is the only
  // reliable signal.
  const cancelledRef = useRef<Set<string>>(new Set());
  // Per-file failure toasts are coalesced into one summary toast: a failed
  // job pushes {name, message} here instead of calling `notify.error`
  // directly, and a short timer flushes the batch once concurrent failures
  // (up to MAX_CONCURRENT) have had a chance to land together.
  const pendingFailuresRef = useRef<Array<{ name: string; message: string; context: ApiAuthContext }>>([]);
  const failureToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tray open/closed. Auto-collapses to a one-line summary once every job has
  // settled (nothing queued/uploading) so a big batch doesn't leave dozens of
  // rows pushing the page; re-opens automatically when new work arrives.
  const [trayCollapsed, setTrayCollapsed] = useState<boolean>(false);

  const maxSizeLabel = useMemo(() => fmtBytes(MAX_FILE_BYTES), [fmtBytes]);

  // Remaining quota under the active plan's cap, or `null` when unlimited /
  // no usage snapshot was supplied (precheck is skipped in that case — the
  // server remains the source of truth regardless).
  const remainingQuotaBytes = useMemo(
    () => (usage ? remainingBytes(usage.usedBytes, usage.limitBytes) : null),
    [usage],
  );

  /** Map a react-dropzone rejection code to a localized message. */
  const errorMessageForCode = useCallback(
    (code: string): string => {
      switch (code) {
        case 'file-too-large':
          return tUpload('errorFileTooLarge', { maxSize: maxSizeLabel });
        case 'file-invalid-type':
          return tUpload('errorFileType');
        default:
          return tUpload('errorGeneric');
      }
    },
    [tUpload, maxSizeLabel],
  );

  const updateJob = useCallback((id: string, patch: Partial<UploadJob>): void => {
    if (!mountedRef.current) return;
    const next = jobsRef.current.map((j) => (j.id === id ? { ...j, ...patch } : j));
    jobsRef.current = next;
    setJobs(next);
  }, []);

  /** Emits ONE toast for everything queued since the last flush — a single
   *  failure keeps its own per-file message, a batch collapses to a count so
   *  a big drop doesn't fire a toast storm. */
  const flushFailureToasts = useCallback((): void => {
    failureToastTimer.current = null;
    const failures = pendingFailuresRef.current.filter(item => mountedRef.current && matchesUploadContext(item.context));
    pendingFailuresRef.current = [];
    if (failures.length === 0) return;
    if (failures.length === 1) {
      const only = failures[0]!;
      notify.error(tUpload('toastFileError', { name: only.name, message: only.message }));
    } else {
      notify.error(tUpload('toastBatchFileError', { count: failures.length }));
    }
  }, [tUpload]);

  /** Queues a failed file for the next batched toast, scheduling exactly one
   *  flush timer per batch (a 400ms window lets concurrent failures from the
   *  same drop land together instead of firing a toast each). */
  const queueFailureToast = useCallback(
    (name: string, message: string, context: ApiAuthContext): void => {
      if (!mountedRef.current || !matchesUploadContext(context)) return;
      pendingFailuresRef.current.push({ name, message, context });
      if (failureToastTimer.current === null) {
        failureToastTimer.current = setTimeout(flushFailureToasts, 400);
      }
    },
    [flushFailureToasts],
  );

  // Pump on a microtask so every synchronous caller (the drop handler, a
  // settling upload, a re-queued retry) coalesces into ONE scheduling pass
  // that reads the just-committed `jobsRef.current` and the live
  // `inFlightRef` counter. Slot accounting is `MAX_CONCURRENT - inFlightRef`
  // — never derived from lagging render state — and `inFlightRef` is bumped
  // synchronously the moment a job is dispatched so a second pass in the same
  // tick can't double-book a slot.
  const pump = useCallback((): void => {
    if (!mountedRef.current) return;
    if (pumpScheduled.current) return;
    pumpScheduled.current = true;
    queueMicrotask(() => {
      pumpScheduled.current = false;
      if (!mountedRef.current) return;
      const runner = runUploadRef.current;
      if (!runner) return;
      const slots = MAX_CONCURRENT - inFlightRef.current;
      if (slots <= 0) return;
      const queued = jobsRef.current
        .filter((j) => j.status === 'queued')
        .slice(0, slots);
      for (const job of queued) {
        inFlightRef.current += 1;
        updateJob(job.id, { status: 'uploading', progress: 0 });
        void runner(job);
      }
    });
  }, [updateJob]);

  const runUpload = useCallback(
    async (job: UploadJob): Promise<void> => {
      let requeued = false;
      const controller = new AbortController();
      controllersRef.current.set(job.id, controller);
      const stillCurrent = (): boolean => mountedRef.current && job.scopeGeneration === scopeGenerationRef.current && matchesUploadContext(job.context);
      try {
        if (!stillCurrent()) return;
        assertApiAuthContext(job.context);
        if (!mountedRef.current) return;
        const options = {
          controlledIntent: job.controlledIntent,
          onControlledIntent: (intent: ControlledUploadIntent) => {
            if (stillCurrent() && !controller.signal.aborted) updateJob(job.id, { controlledIntent: intent });
          },
          tags: job.tags,
          expectedAuthContext: job.context,
          signal: controller.signal,
          onProgress: (p: UploadProgress) => {
            if (!stillCurrent() || controller.signal.aborted) return;
            updateJob(job.id, { progress: p.percent });
          },
        };
        if (job.recovery?.stage === 'blocked') throw new ApiError(409, 'UPLOAD_RECOVERY_UNAVAILABLE', 'The original upload identity is unavailable. Check the media library before starting another upload.', null);
        const result = job.recovery?.stage === 'tags'
          ? { asset: await repairUploadedMediaTags(job.recovery.mediaId, job.tags ?? [], options), duplicate: false }
          : job.recovery?.stage === 'finalize'
            ? await recoverUploadedMedia(job.recovery.mediaId, options)
            : await uploadMedia(job.file, options);
        if (!stillCurrent()) return;
        if (controller.signal.aborted) throw new ApiError(0, 'UPLOAD_ABORTED', 'Upload was aborted.', null);
        updateJob(job.id, { status: 'success', progress: 100, asset: result.asset, recovery: undefined });
        // Phase 4 #8 (ADR 191): bump the workflow stepper's generation so
        // "has any media" stops reading stale for up to 60s. This is the
        // upload flow's only success path — it lives outside useMedia.ts
        // (a direct `uploadMedia` API call + this component's own job
        // state), so the bump has to happen here rather than in a mutation
        // hook's onSuccess.
        useWorkflowProgressStore.getState().bumpGeneration();
        if (stillCurrent()) onUploaded?.(result.asset, result.duplicate);
      } catch (err: unknown) {
        if (!stillCurrent()) return;
        // A Cancel click aborted this job's controller — not a failure. The
        // two transports don't reject with a consistent shape on abort, so
        // `cancelledRef` (set by `cancelJob`, before it calls `.abort()`) is
        // the only reliable signal; check it before anything error-shaped.
        const controlledIntent = controlledIntentFromError(err);
        if ((cancelledRef.current.has(job.id) && !controlledIntent)
          || (err instanceof ApiError && err.code === 'UPLOAD_ABORTED' && job.controlledIntent?.cancelRequested)) {
          cancelledRef.current.delete(job.id);
          updateJob(job.id, { status: 'cancelled', error: undefined });
          return;
        }
        cancelledRef.current.delete(job.id);
        // SA-2 — a 429 means the batch out-ran the throttler, not that this
        // file is bad. Re-queue with back-off (honouring Retry-After) instead
        // of failing it, up to MAX_RETRY_ATTEMPTS.
        const recovery = recoveryFromError(err) ?? job.recovery;
        if (
          err instanceof ApiError &&
          err.status === 429 &&
          !recovery &&
          job.retries < MAX_RETRY_ATTEMPTS
        ) {
          requeued = true;
          const nextRetries = job.retries + 1;
          const delay = retryDelayMs(nextRetries, err.retryAfterSeconds);
          updateJob(job.id, { status: 'retrying', progress: 0, error: undefined });
          const timer = setTimeout(() => {
            retryTimers.current.delete(job.id);
            updateJob(job.id, { status: 'queued', retries: nextRetries });
            pump();
          }, delay);
          retryTimers.current.set(job.id, timer);
          return;
        }
        const message =
          err instanceof ApiError
            ? err.code === 'STORAGE_QUOTA_EXCEEDED'
              ? tUpload('errorQuotaExceeded')
              : err.message
            : err instanceof Error
              ? err.message
              : tUpload('errorGeneric');
        updateJob(job.id, { status: 'error', error: message, recovery, ...(controlledIntent ? { controlledIntent } : {}) });
        onError?.(err, job.file);
        if (stillCurrent()) queueFailureToast(job.file.name, message, job.context);
      } finally {
        controllersRef.current.delete(job.id);
        // This dispatch is done occupying a slot — whether it succeeded,
        // failed, or is waiting out a back-off (it will re-increment when the
        // timer re-queues it and the pump dispatches it again).
        inFlightRef.current = Math.max(0, inFlightRef.current - 1);
        // Don't re-pump on the requeue path; the back-off timer owns that.
        if (!requeued) pump();
      }
    },
    [onUploaded, onError, pump, updateJob, tUpload, queueFailureToast],
  );
  // Commit the current callbacks before a newly rendered workspace can dispatch
  // work. The stable pump must not retain the first render's runner.
  useLayoutEffect(() => { runUploadRef.current = runUpload; }, [runUpload]);

  /** Cancel a job that is still queued, uploading, or waiting out a 429
   *  back-off. A running upload's `AbortController` is aborted (its catch
   *  block finishes the transition to 'cancelled'); a merely-queued or
   *  retrying job has no in-flight request to abort, so the transition
   *  happens directly here. A settled job (success/error/cancelled) is a
   *  no-op — Cancel only ever renders for the three in-flight statuses. */
  const cancelJob = useCallback(
    (id: string): void => {
      const job = jobsRef.current.find((j) => j.id === id);
      if (!job) return;
      if (job.status === 'uploading') {
        cancelledRef.current.add(id);
        controllersRef.current.get(id)?.abort();
        return;
      }
      if (job.status === 'retrying') {
        const timer = retryTimers.current.get(id);
        if (timer) {
          clearTimeout(timer);
          retryTimers.current.delete(id);
        }
        updateJob(id, { status: 'cancelled' });
        return;
      }
      if (job.status === 'queued') {
        if (job.controlledIntent?.reservationAttempted || job.controlledIntent?.grantId) {
          updateJob(id, { controlledIntent: { ...job.controlledIntent, cancelRequested: true }, recovery: { stage: 'controlled' } });
          pump();
          return;
        }
        updateJob(id, { status: 'cancelled' });
      }
    },
    [updateJob, pump],
  );

  /** Retry the original intent. Known IDs retain their recovery action, never a new file upload. */
  const retryJob = useCallback(
    (id: string): void => {
      const job = jobsRef.current.find(item => item.id === id);
      if (!job || !matchesUploadContext(job.context)) return;
      updateJob(id, { status: 'queued', progress: 0, retries: 0, error: undefined });
      pump();
    },
    [updateJob, pump],
  );

  useEffect(() => {
    pump();
  }, [jobs, pump]);

  // Clear any pending 429 back-off timers and the batched-failure-toast timer
  // if the component unmounts (e.g. the picker dialog closes) so they don't
  // fire a setState — or a toast for a gone component — after the fact.
  useEffect(() => {
    mountedRef.current = true;
    const timers = retryTimers.current;
    const discard = (): void => {
      scopeGenerationRef.current += 1;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      for (const controller of controllersRef.current.values()) controller.abort();
      cancelledRef.current.clear();
      pendingFailuresRef.current = [];
      if (failureToastTimer.current !== null) {
        clearTimeout(failureToastTimer.current);
        failureToastTimer.current = null;
      }
      jobsRef.current = [];
      if (mountedRef.current) setJobs([]);
    };
    const unsubscribe = useAuthStore.subscribe((state, previous) => {
      if (state.user?.id !== previous.user?.id || state.activeOrgId !== previous.activeOrgId || (!state.accessToken && Boolean(previous.accessToken))) discard();
    });
    return () => {
      mountedRef.current = false;
      unsubscribe();
      discard();
    };
  }, []);

  const onDrop = useCallback(
    (accepted: File[], rejected: FileRejection[]) => {
      for (const rej of rejected) {
        const msg = rej.errors.map((e) => errorMessageForCode(e.code)).join(', ');
        notify.error(tUpload('toastFileError', { name: rej.file.name, message: msg }));
      }
      if (accepted.length === 0) return;
      const state = useAuthStore.getState();
      if (!state.accessToken || !state.user?.id || !state.activeOrgId) {
        notify.error(tUpload('errorGeneric'));
        return;
      }
      const context = { userId: state.user.id, organizationId: state.activeOrgId };

      // Quota precheck (Phase 5, ADR 192): fail the WHOLE batch fast, before
      // a single byte leaves the browser, instead of letting the server
      // reject each file with STORAGE_QUOTA_EXCEEDED only after it has
      // already streamed. Accounts for bytes already committed to this
      // batch's own still-in-flight jobs, not just the new drop, so two
      // drops in quick succession can't together bust a cap that one alone
      // wouldn't have.
      if (remainingQuotaBytes !== null) {
        const pendingBytes = jobsRef.current
          .filter((j) => j.status === 'queued' || j.status === 'uploading' || j.status === 'retrying')
          .reduce((sum, j) => sum + j.file.size, 0);
        const batchBytes = accepted.reduce((sum, f) => sum + f.size, 0);
        const availableForBatch = Math.max(0, remainingQuotaBytes - pendingBytes);
        if (batchBytes > availableForBatch) {
          notify.error(
            tUpload('errorQuotaPrecheck', {
              needed: fmtBytes(batchBytes),
              available: fmtBytes(availableForBatch),
            }),
          );
          return;
        }
      }

      const next = [
        ...jobsRef.current,
        ...accepted.map((file) => ({
          id: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          status: 'queued' as const,
          progress: 0,
          retries: 0,
          context,
          scopeGeneration: scopeGenerationRef.current,
          ...(env.controlledUploadsEnabled ? { controlledIntent: { clientNonce: crypto.randomUUID() } } : {}),
          ...(defaultTags ? { tags: [...defaultTags] } : {}),
        })),
      ];
      jobsRef.current = next;
      setJobs(next);
    },
    [errorMessageForCode, tUpload, remainingQuotaBytes, fmtBytes, defaultTags],
  );

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDrop,
    accept: ACCEPTED_MIME,
    maxSize: MAX_FILE_BYTES,
    noClick: compact,
    // react-dropzone otherwise puts `tabIndex={0}` on a `role="presentation"`
    // root (dist/es/index.js:942-945) — a focusable element with no role is a
    // presentation-role conflict, and any `aria-label` on it is discarded.
    // The always-visible "Choose files" button below is the keyboard-operable
    // file picker instead, so the drop surface does not need to be a tab stop.
    noKeyboard: true,
    // `DropzoneOptions` types `multiple`/`onDragEnter`/`onDragOver`/
    // `onDragLeave` via `Pick<React.HTMLProps<HTMLElement>, ...>` — under
    // this repo's @types/react version that Pick loses its `?` modifiers,
    // so TS reports the object literal as missing them even though the
    // library treats every one as optional at runtime. Spelling out the
    // library defaults (multiple uploads allowed; no extra drag handlers)
    // satisfies the type with no behavioral change.
    multiple: true,
    onDragEnter: undefined,
    onDragOver: undefined,
    onDragLeave: undefined,
  });

  const clearDone = (): void => {
    const next = jobsRef.current.filter(
      (j) => j.status === 'uploading' || j.status === 'queued' || j.status === 'retrying',
    );
    jobsRef.current = next;
    setJobs(next);
  };

  const counts = useMemo(() => {
    let done = 0;
    let failed = 0;
    let uploading = 0;
    let cancelled = 0;
    for (const j of jobs) {
      if (j.status === 'success') done += 1;
      else if (j.status === 'error') failed += 1;
      else if (j.status === 'cancelled') cancelled += 1;
      else uploading += 1; // queued + uploading + retrying all count as in-flight
    }
    return { done, failed, uploading, cancelled };
  }, [jobs]);

  const hasDone = counts.done > 0 || counts.failed > 0 || counts.cancelled > 0;
  // While any job is still in flight, force the tray open; a failure PINS it
  // open too (never auto-collapse a batch the operator still needs to act
  // on) — once everything has settled clean, collapse it once. Tracking the
  // in-flight count means a brand-new batch (which raises `uploading` above
  // 0) re-opens the tray automatically.
  const active = counts.uploading;
  const failed = counts.failed;
  useEffect(() => {
    if (active > 0 || failed > 0) setTrayCollapsed(false);
    else if (jobsRef.current.length > 0) setTrayCollapsed(true);
  }, [active, failed]);

  return (
    <div className={cn('space-y-3', className)}>
      {/* `role="group"` replaces react-dropzone's default `presentation`, so
          the zone keeps an accessible name that assistive tech actually
          exposes (a name on `presentation` is dropped). */}
      <div
        {...getRootProps({ role: 'group' })}
        data-testid="media-upload-dropzone"
        aria-label={tUpload('dropzoneAriaLabel')}
        className={cn(
          'flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed transition-colors',
          compact ? 'p-6' : 'p-10',
          isDragActive
            ? 'border-accent-primary bg-accent-primary-muted/20'
            : 'border-border bg-bg-tertiary/30 hover:border-[color:var(--border-2)]',
        )}
      >
        <input {...getInputProps()} data-testid="media-upload-input" />
        <UploadCloud size={compact ? 24 : 32} aria-hidden className="text-text-tertiary" />
        <div className="text-center">
          {/* MOBILE.md §3b rule 5: "Drag & drop" is a lie on a phone — there
              is nothing to drag from. The zone is tap-to-open via
              `getRootProps()` either way; only the copy has to tell the
              truth per input model. */}
          <p className="text-sm font-medium text-text-primary">
            {isDragActive ? (
              tUpload('dropHere')
            ) : (
              <>
                <span className="lg:hidden">{tUpload('chooseFiles')}</span>
                <span className="hidden lg:inline">
                  {tUpload('dragDropPrompt')}
                </span>
              </>
            )}
          </p>
          <p className="text-xs text-text-tertiary">
            {tUpload('acceptedFormatsHint', { maxSize: maxSizeLabel })}
          </p>
        </div>
        {/* Always rendered, not just in `compact`: with the drop surface no
            longer a tab stop this button IS the file picker for keyboard
            users, and desktop pointer users previously had no visible picker
            at all. `stopPropagation` keeps the non-compact root's own
            click-to-open from firing a second dialog. */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            open();
          }}
          className="mt-1 inline-flex items-center text-xs font-medium text-accent-text min-h-[var(--touch-target-min)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary lg:min-h-0"
          data-testid="media-upload-choose-files"
        >
          {tUpload('chooseFiles')}
        </button>
      </div>

      {jobs.length > 0 && (
        <div className="space-y-2 rounded-xl border border-border bg-bg-secondary p-3">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setTrayCollapsed((c) => !c)}
              aria-expanded={!trayCollapsed}
              data-testid="media-upload-tray-toggle"
              className="group flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-text-secondary transition-colors hover:text-text-primary"
            >
              {trayCollapsed ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-tertiary group-hover:text-text-primary" aria-hidden />
              ) : (
                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-text-tertiary group-hover:text-text-primary" aria-hidden />
              )}
              <span className="truncate">{tUpload('uploadsHeading')}</span>
              {trayCollapsed && (
                <span className="truncate text-text-tertiary" data-testid="media-upload-tray-summary">
                  {' · '}
                  {tUpload('traySummary', {
                    done: counts.done,
                    failed: counts.failed,
                    cancelled: counts.cancelled,
                    uploading: counts.uploading,
                  })}
                </span>
              )}
            </button>
            {hasDone && (
              <button
                type="button"
                onClick={clearDone}
                className="shrink-0 text-xs text-text-tertiary hover:text-text-primary"
              >
                {tUpload('clearFinished')}
              </button>
            )}
          </div>
          {!trayCollapsed && (
            <ul className="max-h-72 space-y-2 overflow-y-auto">
              {jobs.map((job) => (
                <UploadJobRow key={job.id} job={job} onCancel={cancelJob} onRetry={retryJob} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

interface UploadJobRowProps {
  job: UploadJob;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
}

/** Statuses a Cancel button applies to — anything not yet settled. */
const CANCELLABLE_STATUSES: ReadonlySet<UploadJobStatus> = new Set([
  'queued',
  'uploading',
  'retrying',
]);

function UploadJobRow({ job, onCancel, onRetry }: UploadJobRowProps): JSX.Element {
  const tUpload = useTranslations('media.upload');
  const fmtBytes = useFormatBytes();
  const canCancel = CANCELLABLE_STATUSES.has(job.status);
  const canRetry = job.status === 'error';
  return (
    <li
      data-testid="media-upload-progress"
      data-upload-status={job.status}
      className="flex items-center gap-3"
    >
      <span className="flex-shrink-0">
        {job.status === 'success' ? (
          <CheckCircle2 className="h-4 w-4 text-status-success" aria-hidden />
        ) : job.status === 'error' ? (
          <AlertCircle className="h-4 w-4 text-status-error" aria-hidden />
        ) : job.status === 'cancelled' ? (
          <Ban className="h-4 w-4 text-text-tertiary" aria-hidden />
        ) : job.status === 'retrying' ? (
          <RotateCw className="h-4 w-4 animate-spin text-text-tertiary" aria-hidden />
        ) : job.status === 'uploading' ? (
          <Loader2 className="h-4 w-4 animate-spin text-accent-primary" aria-hidden />
        ) : (
          <X className="h-4 w-4 text-text-tertiary" aria-hidden />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="block truncate text-text-primary" title={job.file.name}>
            {job.file.name}
          </span>
          <span className="flex-shrink-0 font-mono text-text-tertiary">
            {job.status === 'error'
              ? tUpload('rowFailed')
              : job.status === 'cancelled'
                ? tUpload('rowCancelled')
                : job.status === 'retrying'
                  ? tUpload('rowRetrying')
                  : tUpload('rowProgressPercent', { percent: job.progress })}
          </span>
        </div>
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-bg-tertiary">
          <div
            className={cn(
              'h-full transition-all',
              job.status === 'error'
                ? 'bg-status-error'
                : job.status === 'success'
                  ? 'bg-status-success'
                  : job.status === 'cancelled'
                    ? 'bg-border'
                    : 'bg-accent-primary',
            )}
            style={{ width: `${job.status === 'error' ? 100 : job.progress}%` }}
          />
        </div>
        <div className="mt-0.5 flex items-center justify-between text-3xs text-text-tertiary">
          <span className="flex items-center gap-2">
            <span>{fmtBytes(job.file.size)}</span>
            {job.file.size >= PRESIGNED_UPLOAD_THRESHOLD_BYTES && (
              <span
                data-testid="media-upload-direct-hint"
                className="text-text-tertiary"
                title={tUpload('rowDirectS3Title')}
              >
                {tUpload('rowDirectS3Hint')}
              </span>
            )}
          </span>
          {job.error && <span className="text-status-error">{job.error}</span>}
        </div>
      </div>
      {/* Touch-safe hit area (44px) below `lg`, dense 28px box on pointer —
          matches the RowAction pattern used by MediaTable. */}
      {canCancel && (
        <button
          type="button"
          onClick={() => onCancel(job.id)}
          aria-label={tUpload('rowCancelAria', { name: job.file.name })}
          title={tUpload('rowCancel')}
          data-testid="media-upload-cancel"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary max-lg:min-h-11 max-lg:min-w-11"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
      {canRetry && (
        <button
          type="button"
          onClick={() => onRetry(job.id)}
          aria-label={tUpload('rowRetryAria', { name: job.file.name })}
          title={tUpload('rowRetry')}
          data-testid="media-upload-retry"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary max-lg:min-h-11 max-lg:min-w-11"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </li>
  );
}
