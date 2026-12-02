'use client';

/**
 * Session 7.4 Track B — `/recordings/[id]` detail + playback page.
 *
 * The detail page mounts as a client component because it owns three
 * interactive surfaces (the `<video>` element, the Delete mutation, and
 * the playback-URL refresh on expiry). Next 15 hands the dynamic
 * segment in two ways for client components:
 *   - server-passed `params: Promise<{ id: string }>` (the new pattern)
 *   - client-side `useParams()` hook (the existing pattern across
 *     `(dashboard)/screens/[id]`, `(dashboard)/playlists/[id]`, etc.)
 *
 * This file mirrors the existing pattern (`useParams`) because React
 * 18.3 — the version pinned by this project — doesn't ship a stable
 * `use()` hook. The `params` prop is still accepted (Next still passes
 * it) but never read; tests construct the page via the same route
 * shape so the contract stays compatible with future React 19 upgrades.
 *
 * Two queries run in parallel:
 *   - `getRecording(id)`             — entity row + status.
 *   - `getRecordingPlaybackUrl(id)`  — short-TTL presigned playback URL.
 *
 * The playback-URL query is only enabled when the recording is `ready`
 * — `pending` / `uploading` / `failed` rows have nothing to stream and
 * the api would return 4xx anyway.
 */

import { useEffect, useMemo, useRef } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { formatDistanceToNow } from 'date-fns';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import {
  ArrowLeft,
  Download,
  Link2,
  Loader2,
  Trash2,
  Video,
} from 'lucide-react';
import { notify } from '@/lib/notify';
import {
  OrgRole,
  type PreviewRecording,
  type PreviewRecordingStatus,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { useAuthStore } from '@/stores/authStore';
import {
  createShareToken,
  deleteRecording,
  getRecording,
  getRecordingManifestUrl,
  getRecordingPlaybackUrl,
  getRecordingThumbnailUrl,
} from '@/lib/recordings-api';
import { useBreadcrumbLabel } from '@/hooks/useBreadcrumbLabel';
import { cn, formatErrorMessage } from '@/lib/utils';
import { RecordingExpiry } from '../recording-expiry';

interface RecordingDetailPageProps {
  /**
   * Next 15 hands the dynamic segment in as a Promise; we accept it for
   * forward-compat with React 19's `use()` hook but rely on the
   * `useParams` client hook for the actual value (React 18.3 doesn't
   * ship `use()` as a stable export).
   */
  params: Promise<{ id: string }>;
}

const RECORDING_QUERY_KEY = 'preview-recording';
const RECORDING_PLAYBACK_QUERY_KEY = 'preview-recording-playback';
const RECORDING_THUMBNAIL_QUERY_KEY = 'recording-thumb';
const RECORDING_MANIFEST_QUERY_KEY = 'recording-manifest';
const RECORDINGS_LIST_QUERY_KEY = 'preview-recordings';
const RECORDING_THUMBNAIL_STALE_TIME_MS = 60 * 60 * 1000; // 1h, matches api TTL.
const RECORDING_MANIFEST_STALE_TIME_MS = 50 * 60 * 1000; // 50m — refresh just before the 1h presign expires.

interface StatusPillProps {
  status: PreviewRecordingStatus;
}

function StatusPill({ status }: StatusPillProps): JSX.Element {
  const label =
    status === 'ready'
      ? 'Ready'
      : status === 'failed'
        ? 'Failed'
        : status === 'uploading'
          ? 'Uploading'
          : 'Pending';
  const tone =
    status === 'ready'
      ? 'bg-status-success/10 text-status-success ring-1 ring-inset ring-status-success/30'
      : status === 'failed'
        ? 'bg-status-error/10 text-status-error ring-1 ring-inset ring-status-error/30'
        : 'bg-status-warning/10 text-status-warning ring-1 ring-inset ring-status-warning/30';
  return (
    <span
      data-testid={'recording-detail-status-' + status}
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium',
        tone,
      )}
    >
      {label}
    </span>
  );
}

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return (
    String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0')
  );
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatRelative(iso: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return formatDistanceToNow(parsed, { addSuffix: true });
}

function safeFileName(recording: PreviewRecording): string {
  const cleaned = recording.name
    .trim()
    .replace(/[^\w.\-\s]/g, '')
    .replace(/\s+/g, '-')
    .toLowerCase();
  const base = cleaned.length > 0 ? cleaned : 'recording-' + recording.id;
  // Default extension: webm. If the mime says otherwise we honour it.
  const ext = recording.mimeType?.includes('mp4') ? 'mp4' : 'webm';
  return base + '.' + ext;
}

export default function RecordingDetailPage(
  _props: RecordingDetailPageProps,
): JSX.Element {
  const routeParams = useParams<{ id: string }>();
  const id = routeParams?.id ?? '';
  const router = useRouter();
  const { confirm, confirmElement } = useConfirm();
  const { formatDate } = useDateFormatter();

  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const orgs = useAuthStore((s) => s.organizations);
  const currentRole = useMemo<OrgRole | null>(() => {
    if (!activeOrgId) return null;
    return orgs.find((o) => o.id === activeOrgId)?.role ?? null;
  }, [orgs, activeOrgId]);
  const canDelete =
    currentRole === OrgRole.OWNER || currentRole === OrgRole.ADMIN;
  const canShare =
    currentRole === OrgRole.OWNER ||
    currentRole === OrgRole.ADMIN ||
    currentRole === OrgRole.EDITOR;

  const queryClient = useQueryClient();

  const recordingQuery = useQuery({
    queryKey: [RECORDING_QUERY_KEY, id],
    queryFn: () => getRecording(id),
    staleTime: 30_000,
    enabled: id.length > 0,
  });

  const recording = recordingQuery.data;
  const isReady = recording?.status === 'ready';
  useBreadcrumbLabel(recording?.name);

  const playbackQuery = useQuery({
    queryKey: [RECORDING_PLAYBACK_QUERY_KEY, id],
    queryFn: () => getRecordingPlaybackUrl(id),
    enabled: isReady === true && id.length > 0,
    staleTime: 60_000,
  });

  // Session 8.0 Track A — fetch the first-frame thumbnail to use as the
  // `<video poster>` until the user hits play. The query is gated on
  // `ready` for the same reason as playback — non-ready rows can never
  // have a thumbnail and the api would short-circuit to null anyway.
  const thumbnailQuery = useQuery({
    queryKey: [RECORDING_THUMBNAIL_QUERY_KEY, id],
    queryFn: () => getRecordingThumbnailUrl(id),
    enabled: isReady === true && id.length > 0,
    staleTime: RECORDING_THUMBNAIL_STALE_TIME_MS,
    gcTime: RECORDING_THUMBNAIL_STALE_TIME_MS,
  });

  // Session 8.1 Track A — fetch the HLS master.m3u8 URL when the
  // background transcode has succeeded. We branch on the row's
  // `transcodeStatus` rather than swallowing a 409, so a "still
  // processing" recording falls back cleanly to the raw webm
  // playback URL without a wasted round-trip to the api.
  const transcodeReady =
    isReady === true && recording?.transcodeStatus === 'succeeded';
  const manifestQuery = useQuery({
    queryKey: [RECORDING_MANIFEST_QUERY_KEY, id],
    queryFn: () => getRecordingManifestUrl(id),
    enabled: transcodeReady === true && id.length > 0,
    staleTime: RECORDING_MANIFEST_STALE_TIME_MS,
    gcTime: RECORDING_MANIFEST_STALE_TIME_MS,
    // Don't retry — a 409 mid-fetch (transcode flipped to failed
    // between row read + manifest GET) is a final state.
    retry: false,
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteRecording(id),
    onSuccess: async () => {
      notify.success('Recording deleted');
      await queryClient.invalidateQueries({
        queryKey: [RECORDINGS_LIST_QUERY_KEY],
      });
      queryClient.removeQueries({ queryKey: [RECORDING_QUERY_KEY, id] });
      queryClient.removeQueries({
        queryKey: [RECORDING_PLAYBACK_QUERY_KEY, id],
      });
      router.push('/recordings');
    },
    onError: (err: unknown) => {
      notify.error('Failed to delete: ' + formatErrorMessage(err));
    },
  });

  /**
   * Session 8.0 Track B — mint a public share token for the recording
   * and copy the resulting `<APP_URL>/share/<token>` link to the
   * clipboard. Default TTL (7 days) is enforced server-side; the EDITOR
   * gets a Sonner toast with the absolute expiry date.
   */
  const shareMut = useMutation({
    mutationFn: () => createShareToken(id, {}),
    onSuccess: async (response) => {
      try {
        if (
          typeof navigator !== 'undefined' &&
          navigator.clipboard !== undefined
        ) {
          await navigator.clipboard.writeText(response.url);
        }
      } catch (err: unknown) {
        notify.error(
          'Could not copy to clipboard: ' + formatErrorMessage(err),
        );
        return;
      }
      const expiry = new Date(response.expiresAt);
      const expiryLabel = Number.isNaN(expiry.getTime())
        ? 'soon'
        : formatDate(expiry);
      notify.success('Share link copied (expires ' + expiryLabel + ')');
    },
    onError: (err: unknown) => {
      notify.error('Failed to mint share link: ' + formatErrorMessage(err));
    },
  });

  const handleDelete = async (): Promise<void> => {
    if (!recording || deleteMut.isPending) return;
    const ok = await confirm({
      title: 'Delete recording',
      body: `Delete recording "${recording.name}"? This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMut.mutate();
  };

  if (recordingQuery.isLoading) {
    return (
      <div
        className="flex min-h-[12.5rem] items-center justify-center text-sm text-text-tertiary"
        data-testid="recording-detail-loading"
      >
        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
        Loading recording…
      </div>
    );
  }

  if (recordingQuery.isError || !recording) {
    return (
      <div className="space-y-4">
        <BackLink />
        <QueryError
          testId="recording-detail-error"
          error={recordingQuery.isError ? recordingQuery.error : undefined}
          message={recordingQuery.isError ? undefined : 'Recording not found.'}
          onRetry={() => void recordingQuery.refetch()}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <BackLink />

      <header className="flex flex-col gap-3 border-b border-border pb-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <h1
            className="font-display text-2xl font-bold text-text-primary break-words"
            data-testid="recording-detail-name"
          >
            {recording.name}
          </h1>
          <StatusPill status={recording.status} />
        </div>
        <RecordingExpiry
          expiresAt={recording.expiresAt}
          retentionDays={recording.retentionDays}
          variant="block"
          testId="recording-detail-expiry"
        />
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {isReady ? (
            playbackQuery.isLoading ? (
              <div
                className="flex aspect-video items-center justify-center rounded-lg border border-border bg-bg-secondary text-sm text-text-tertiary"
                data-testid="recording-detail-playback-loading"
              >
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Preparing playback…
              </div>
            ) : playbackQuery.isError || !playbackQuery.data ? (
              <QueryError
                testId="recording-detail-playback-error"
                error={playbackQuery.isError ? playbackQuery.error : undefined}
                message={playbackQuery.isError ? undefined : 'Could not load playback URL.'}
                onRetry={() => void playbackQuery.refetch()}
              />
            ) : (
              <RecordingVideoPlayer
                hlsManifestUrl={
                  manifestQuery.data && !manifestQuery.isError
                    ? manifestQuery.data
                    : undefined
                }
                rawSrc={playbackQuery.data.url}
                posterUrl={thumbnailQuery.data?.url ?? undefined}
              />
            )
          ) : (
            <div
              data-testid="recording-not-ready"
              className="flex aspect-video flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-bg-secondary p-6 text-center"
            >
              <Video
                aria-hidden
                className="h-9 w-9 text-text-tertiary"
              />
              <p className="text-sm text-text-secondary">
                Recording is {recording.status}. Playback isn&apos;t available
                yet.
              </p>
            </div>
          )}
        </div>

        <aside className="space-y-3">
          <Card className="space-y-3 p-4">
            <h2 className="font-display text-sm font-semibold uppercase tracking-wide text-text-tertiary">
              Details
            </h2>
            <dl className="space-y-2 text-sm">
              <MetaRow
                label="Designer"
                value={recording.designerUserId}
                mono
              />
              <MetaRow
                label="Started"
                value={formatRelative(recording.startedAt)}
                title={recording.startedAt}
              />
              <MetaRow
                label="Ended"
                value={formatRelative(recording.endedAt)}
                title={recording.endedAt ?? undefined}
              />
              <MetaRow
                label="Duration"
                value={formatDurationMs(recording.durationMs)}
              />
              <MetaRow
                label="Size"
                value={formatBytes(recording.sizeBytes)}
              />
              <MetaRow
                label="Target screens"
                value={String(recording.targetScreenIds.length)}
              />
              <MetaRow label="MIME" value={recording.mimeType ?? '—'} mono />
            </dl>
          </Card>

          <div className="flex flex-col gap-2">
            {isReady && playbackQuery.data ? (
              <Button
                variant="secondary"
                asChild
                data-testid="recording-detail-download"
              >
                <a
                  href={playbackQuery.data.url}
                  download={safeFileName(recording)}
                  rel="noopener noreferrer"
                >
                  <Download className="h-4 w-4" aria-hidden />
                  Download
                </a>
              </Button>
            ) : null}

            {canShare && isReady ? (
              <Button
                variant="secondary"
                onClick={() => {
                  if (!shareMut.isPending) shareMut.mutate();
                }}
                disabled={shareMut.isPending}
                data-testid="recording-detail-share"
              >
                {shareMut.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Link2 className="h-4 w-4" aria-hidden />
                )}
                Copy share link
              </Button>
            ) : null}

            {canDelete ? (
              <Button
                variant="danger"
                onClick={handleDelete}
                disabled={deleteMut.isPending}
                data-testid="recording-detail-delete"
              >
                {deleteMut.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" aria-hidden />
                )}
                Delete recording
              </Button>
            ) : null}
          </div>
        </aside>
      </div>
      {confirmElement}
    </div>
  );
}

function BackLink(): JSX.Element {
  return (
    <Link
      href="/recordings"
      className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
      data-testid="recording-detail-back"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden />
      Back to recordings
    </Link>
  );
}

interface MetaRowProps {
  label: string;
  value: string;
  mono?: boolean;
  title?: string;
}

function MetaRow({ label, value, mono, title }: MetaRowProps): JSX.Element {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="text-text-tertiary">{label}</dt>
      <dd
        className={cn(
          'truncate text-right text-text-primary',
          mono && 'font-mono text-xs',
        )}
        title={title ?? value}
      >
        {value}
      </dd>
    </div>
  );
}

interface RecordingVideoPlayerProps {
  hlsManifestUrl: string | undefined;
  rawSrc: string;
  posterUrl?: string;
}

/**
 * Session 8.1 Track A — HLS-aware playback element.
 *
 * Resolution order mirrors `packages/renderer/src/elements/video.ts`'s
 * `mountVideoSource()` so signage screens + the dashboard agree on a
 * single playback contract:
 *
 *   1. No `hlsManifestUrl` → set `video.src = rawSrc` (raw webm).
 *   2. `hlsManifestUrl` + Safari-native HLS support → direct `src`,
 *      no hls.js (Safari 14+ + every iOS WebKit ships an HLS stack).
 *   3. `hlsManifestUrl` + hls.js supported → dynamic `import('hls.js')`,
 *      `loadSource` + `attachMedia`. Lazy-loaded so the recordings
 *      list-page bundle stays small (hls.js is ~200 KB gzipped).
 *   4. Fallback → raw webm. The user still sees *something*.
 *
 * The cleanup function returned from `mountHlsSource` MUST be called
 * before re-mounting (source changed) or unmount (component dispose);
 * the `useEffect` cleanup arm wires that up automatically.
 */
function RecordingVideoPlayer({
  hlsManifestUrl,
  rawSrc,
  posterUrl,
}: RecordingVideoPlayerProps): JSX.Element {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    let cleanup: (() => void) | null = null;
    let cancelled = false;

    void mountHlsSource(video, hlsManifestUrl, rawSrc).then((cleanupFn) => {
      if (cancelled) {
        cleanupFn();
      } else {
        cleanup = cleanupFn;
      }
    });

    return (): void => {
      cancelled = true;
      if (cleanup) {
        cleanup();
        cleanup = null;
      }
    };
  }, [hlsManifestUrl, rawSrc]);

  return (
    <video
      ref={videoRef}
      // Keying on the URL pair forces a remount when the source flips
      // between HLS and raw — the same trick `media`'s player uses.
      key={(hlsManifestUrl ?? '') + '|' + rawSrc}
      data-testid="recording-detail-video"
      data-source-kind={
        hlsManifestUrl ? 'hls' : 'raw'
      }
      data-source-url={hlsManifestUrl ?? rawSrc}
      poster={posterUrl}
      controls
      preload="metadata"
      playsInline
      className="aspect-video w-full rounded-lg border border-border bg-black"
    >
      Your browser does not support HTML5 video playback.
    </video>
  );
}

interface HlsModule {
  default: {
    new (): {
      loadSource: (url: string) => void;
      attachMedia: (el: HTMLVideoElement) => void;
      destroy: () => void;
    };
    isSupported: () => boolean;
  };
}

/**
 * Attaches a source to `video`. Returns a cleanup function that the
 * caller MUST invoke when the source changes or the element unmounts.
 *
 * Mirrors `packages/renderer/src/elements/video.ts#mountVideoSource()`
 * so the dashboard + signage renderer stay aligned on the playback
 * resolution chain.
 */
async function mountHlsSource(
  video: HTMLVideoElement,
  hlsManifestUrl: string | undefined,
  rawSrc: string,
): Promise<() => void> {
  if (!hlsManifestUrl) {
    video.src = rawSrc;
    return (): void => {
      /* no-op */
    };
  }
  // Safari (desktop + iOS) ships HLS natively; using hls.js here
  // would actively regress playback since AVFoundation outperforms
  // MSE on those platforms.
  const canPlayNativeHls =
    video.canPlayType('application/vnd.apple.mpegurl') !== '';
  if (canPlayNativeHls) {
    video.src = hlsManifestUrl;
    return (): void => {
      /* no-op */
    };
  }
  try {
    // The web app does not list hls.js as a direct dependency — the
    // renderer pulls it into the workspace root; Next/Webpack
    // hoists the shared chunk at production build, and vitest
    // resolves it via a config-level alias to a local stub (see
    // `apps/web/vitest.config.ts` + `src/types/hls.test-stub.ts`).
    const mod = (await import('hls.js')) as HlsModule;
    const Hls = mod.default;
    if (Hls.isSupported()) {
      const hls = new Hls();
      hls.loadSource(hlsManifestUrl);
      hls.attachMedia(video);
      return (): void => {
        try {
          hls.destroy();
        } catch {
          // ignore — destroy() only throws on double-free, which is harmless.
        }
      };
    }
  } catch {
    // Dynamic import failed (e.g. offline build) — fall through to raw.
  }
  video.src = rawSrc;
  return (): void => {
    /* no-op */
  };
}
