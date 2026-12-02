'use client';

import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import {
  renderCompositionToDOM,
  type CompositionRenderHandle,
} from '@vewport/renderer';
import type { ResolvedComposition } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { env } from '@/lib/env';
import { cn } from '@/lib/utils';

interface PlaylistItemThumbProps {
  /** The item's resolved composition, or null while the resolved payload loads. */
  composition: ResolvedComposition | null;
  /** True for a blank "gap" item — renders a hatched tile, no composition. */
  isGap: boolean;
  /** Outer chip sizing/shape. Defaults to a 16:9 ~2.5rem-tall chip. */
  className?: string;
}

/**
 * Small fixed-aspect preview tile of a playlist item's composition, shown at
 * the head of each editor row. Renders the FULL composition (design / image /
 * video / embed) through the shared `renderCompositionToDOM` — the exact same
 * renderer the in-portal preview and the player use, so the chip never
 * disagrees with the big preview and a media item is never a black frame.
 * Media URLs are presigned by the server in the /resolved payload; widget auth
 * (for widgets inside a placed design) comes from the active session.
 *
 * Purely presentational + silent (no audio). A gap renders a hatched tile; an
 * unresolved composition renders a quiet spinner until its payload arrives.
 */
export function PlaylistItemThumb({
  composition,
  isGap,
  className,
}: PlaylistItemThumbProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<CompositionRenderHandle | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || isGap || !composition) return;
    let disposed = false;

    // Chips have a fixed CSS size, so measuring once on mount is enough.
    const w = host.clientWidth || 71;
    const h = host.clientHeight || 40;
    const token = useAuthStore.getState().accessToken;
    const orgId = useAuthStore.getState().activeOrgId;

    let handle: CompositionRenderHandle | null = null;
    try {
      handle = renderCompositionToDOM(composition, host, { width: w, height: h }, {
        mountAudio: false,
        getDesignRenderOptions: () => ({
          widgetsApiBaseUrl: env.apiBaseUrl,
          getAuthHeaders: (): Record<string, string> => {
            const headers: Record<string, string> = {};
            if (token) headers.Authorization = 'Bearer ' + token;
            if (orgId) headers['X-Org-Id'] = orgId;
            return headers;
          },
        }),
      });
    } catch {
      // A render failure leaves the black chip — acceptable for a thumbnail.
      handle = null;
    }
    if (disposed && handle) {
      handle.dispose();
      return;
    }
    handleRef.current = handle;

    return (): void => {
      disposed = true;
      if (handleRef.current) {
        try {
          handleRef.current.dispose();
        } catch {
          // ignore
        }
        handleRef.current = null;
      }
      host.replaceChildren();
    };
    // composition.id keys the remount: a new/edited composition re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composition?.id, isGap]);

  if (isGap) {
    return (
      <div
        aria-hidden
        data-testid="playlist-item-thumb-gap"
        className={cn(
          'flex-none overflow-hidden rounded-[0.25rem] border border-border bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,var(--border-1)_3px,var(--border-1)_6px)]',
          className,
        )}
      />
    );
  }

  return (
    <div
      data-testid="playlist-item-thumb"
      className={cn(
        'relative flex-none overflow-hidden rounded-[0.25rem] border border-border bg-black',
        className,
      )}
    >
      <div ref={hostRef} className="absolute inset-0" />
      {!composition && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-text-tertiary" aria-hidden />
        </div>
      )}
    </div>
  );
}
