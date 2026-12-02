'use client';

import { useEffect, useRef } from 'react';
import { Video } from 'lucide-react';
import type { PreviewRecordingStatus } from '@vewport/shared-types';

interface AdminRecordingViewerBodyProps {
  status: PreviewRecordingStatus;
  /**
   * Freshly-signed playback URL — non-null ONLY when `status === 'ready'`.
   * May be an HLS manifest (`.m3u8`) or a progressive webm/mp4; the player
   * resolves both (mirrors the dashboard recordings player + the signage
   * renderer's `mountVideoSource`).
   */
  playbackUrl: string | null;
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
 * Attaches `src` to `video`, choosing HLS (native or hls.js) vs a raw source by
 * the URL extension — the same resolution order the dashboard recordings player
 * uses. Returns a cleanup the caller MUST invoke on source change / unmount.
 */
async function mountSource(
  video: HTMLVideoElement,
  src: string,
): Promise<() => void> {
  const isHls = /\.m3u8(\?|$)/i.test(src);
  if (!isHls) {
    video.src = src;
    return (): void => {
      /* no-op */
    };
  }
  // Safari (desktop + iOS) ships native HLS; using hls.js there regresses.
  if (video.canPlayType('application/vnd.apple.mpegurl') !== '') {
    video.src = src;
    return (): void => {
      /* no-op */
    };
  }
  try {
    const mod = (await import('hls.js')) as HlsModule;
    const Hls = mod.default;
    if (Hls.isSupported()) {
      const hls = new Hls();
      hls.loadSource(src);
      hls.attachMedia(video);
      return (): void => {
        try {
          hls.destroy();
        } catch {
          // ignore double-free
        }
      };
    }
  } catch {
    // dynamic import failed — fall through to a raw <video src>
  }
  video.src = src;
  return (): void => {
    /* no-op */
  };
}

/**
 * Read-only recording playback for the admin viewer. When the recording is
 * `ready` and carries a signed `playbackUrl`, it mounts an HLS-aware
 * `<video>`; otherwise it shows the not-yet-playable status. No edit / delete /
 * share controls — the platform console is read-only.
 */
export function AdminRecordingViewerBody({
  status,
  playbackUrl,
}: AdminRecordingViewerBodyProps): JSX.Element {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || playbackUrl === null) return undefined;
    let cleanup: (() => void) | null = null;
    let cancelled = false;
    void mountSource(video, playbackUrl).then((fn) => {
      if (cancelled) fn();
      else cleanup = fn;
    });
    return (): void => {
      cancelled = true;
      if (cleanup) {
        cleanup();
        cleanup = null;
      }
    };
  }, [playbackUrl]);

  if (status !== 'ready' || playbackUrl === null) {
    return (
      <div
        className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-md border border-dashed border-border bg-bg-secondary p-6 text-center"
        data-testid="admin-recording-not-ready"
      >
        <Video className="h-8 w-8 text-text-tertiary" aria-hidden />
        <p className="text-sm text-text-secondary">
          Recording is {status}. Playback isn&apos;t available yet.
        </p>
      </div>
    );
  }

  return (
    <video
      ref={videoRef}
      key={playbackUrl}
      data-testid="admin-recording-video"
      controls
      preload="metadata"
      playsInline
      className="aspect-video w-full rounded-md border border-border bg-black"
    >
      Your browser does not support HTML5 video playback.
    </video>
  );
}
