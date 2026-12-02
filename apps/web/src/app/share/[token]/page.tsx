'use client';

/**
 * Session 8.0 Track B — public `/share/[token]` viewing page.
 *
 * Lives OUTSIDE the `(dashboard)` route group so it doesn't inherit the
 * sidebar / header chrome. The page mounts as a client component for
 * three reasons:
 *   1. The fetch helper (`resolvePublicShare`) calls `fetch` from the
 *      browser — there's no server-side cookie / JWT context to pass.
 *   2. The `<video>` element needs `controls` plus a stable `src` that
 *      survives a token-resolve refetch on focus.
 *   3. Next 15's dynamic-segment hand-off uses `useParams<{token}>()` —
 *      the same pattern the `(dashboard)/recordings/[id]` page picks
 *      because React 18.3 doesn't ship a stable `use()` hook.
 *
 * Error handling: the api returns 404 for every invalid case (missing /
 * revoked / expired / recording-not-ready) so we never reveal which one
 * triggered. The page renders a single friendly "invalid or expired"
 * state regardless.
 */

import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { Loader2, Video } from 'lucide-react';
import type { PublicSharedRecording } from '@vewport/shared-types';
import { resolvePublicShare } from '@/lib/recordings-api';

interface SharePageProps {
  /**
   * Next 15 hands the dynamic segment in as a Promise; we accept it for
   * forward-compat with React 19's `use()` hook but rely on the
   * `useParams` client hook for the actual value.
   */
  params: Promise<{ token: string }>;
}

const SHARE_QUERY_KEY = 'public-shared-recording';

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
  if (bytes < 1024 * 1024 * 1024) {
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

export default function PublicSharePage(_props: SharePageProps): JSX.Element {
  const routeParams = useParams<{ token: string }>();
  const token = routeParams?.token ?? '';

  const query = useQuery<PublicSharedRecording>({
    queryKey: [SHARE_QUERY_KEY, token],
    queryFn: () => resolvePublicShare(token),
    enabled: token.length > 0,
    // Refetching is unnecessary; the presigned URL has its own TTL and
    // the page is a one-shot view.
    staleTime: Infinity,
    retry: false,
  });

  if (token.length === 0 || query.isLoading) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-bg-primary text-sm text-text-tertiary"
        data-testid="public-share-loading"
      >
        <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden />
        Loading share link…
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-bg-primary p-6"
        data-testid="public-share-error"
      >
        <div className="max-w-md space-y-4 text-center">
          <Video
            aria-hidden
            className="h-12 w-12 mx-auto text-text-tertiary"
          />
          <h1 className="font-display text-2xl font-bold text-text-primary">
            Share link unavailable
          </h1>
          <p className="text-sm text-text-secondary">
            This share link is invalid or expired. Ask the person who sent it
            to mint a new one.
          </p>
        </div>
      </div>
    );
  }

  const { recording, playbackUrl } = query.data;

  return (
    <main
      className="min-h-screen bg-bg-primary px-4 py-10 text-text-primary"
      data-testid="public-share-page"
    >
      <div className="mx-auto flex max-w-4xl flex-col gap-6">
        <header className="flex flex-col gap-1 border-b border-border pb-4">
          <span className="text-xs uppercase tracking-wide text-text-tertiary">
            Shared recording
          </span>
          <h1
            className="font-display text-2xl font-bold"
            data-testid="public-share-name"
          >
            {recording.name}
          </h1>
        </header>

        <video
          key={playbackUrl.url}
          data-testid="public-share-video"
          src={playbackUrl.url}
          controls
          preload="metadata"
          className="aspect-video w-full rounded-lg border border-border bg-black"
        >
          Your browser does not support HTML5 video playback.
        </video>

        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-text-tertiary">Duration</dt>
            <dd className="font-mono text-text-primary">
              {formatDurationMs(recording.durationMs)}
            </dd>
          </div>
          <div>
            <dt className="text-text-tertiary">Size</dt>
            <dd className="font-mono text-text-primary">
              {formatBytes(recording.sizeBytes)}
            </dd>
          </div>
          <div>
            <dt className="text-text-tertiary">Format</dt>
            <dd className="font-mono text-text-primary">
              {recording.mimeType ?? '—'}
            </dd>
          </div>
        </dl>

        <footer className="border-t border-border pt-4 text-xs text-text-tertiary">
          Powered by Vewport
        </footer>
      </div>
    </main>
  );
}
