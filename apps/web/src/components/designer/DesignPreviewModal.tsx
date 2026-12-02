'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import { renderDesignToDOM, type RenderHandle } from '@vewport/renderer';
import {
  AnimationCategory,
  playDesignAnimations,
  playEmphasisLoop,
} from '@vewport/animation-engine';
import type { DesignData } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { usePreviewWidgetOptions } from '@/hooks/usePreviewWidgetOptions';

interface DesignPreviewModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Serializes the *current* editor state on demand. Returns null when
   * the engine isn't ready. Held in a ref so the render lifecycle never
   * depends on this inline prop's identity.
   */
  getDesignData: () => DesignData | null;
  /** Optional review gate after loaded fonts, entrance animation and painted frames. */
  onReady?: () => void;
}

async function waitForPreviewPaint(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve, reject) => {
    const cancel = () => resolve();
    signal.addEventListener('abort', cancel, { once: true });
    void document.fonts.ready.then(() => { signal.removeEventListener('abort', cancel); resolve(); }, (error: unknown) => {
      signal.removeEventListener('abort', cancel); reject(error);
    });
  });
  if (signal.aborted) return;
  await new Promise<void>(resolve => {
    let first = 0, second = 0;
    const finish = () => { cancelAnimationFrame(first); cancelAnimationFrame(second); signal.removeEventListener('abort', finish); resolve(); };
    signal.addEventListener('abort', finish, { once: true });
    first = requestAnimationFrame(() => { second = requestAnimationFrame(finish); });
  });
}

/**
 * In-app "Preview design" window. Renders a faithful snapshot of the
 * current editor state with the real player renderer + animation
 * engine — no Fabric selection chrome, grid, or pasteboard — so the
 * user sees exactly what a screen would show. Replaces the old
 * "Send to screen" toolbar action as the primary preview affordance.
 *
 * Wiring notes (both were necessary to get a non-blank preview):
 *  - A *callback ref*, not useRef+useEffect: Radix mounts the dialog
 *    content portal *after* a parent `[open]` effect fires, so an
 *    effect reads a null host and never re-runs. A callback ref runs
 *    exactly when the host node attaches.
 *  - The renderer draws into an *imperatively created child* (`layer`),
 *    never the React-managed node. `renderDesignToDOM` does
 *    `container.innerHTML = ''`; pointing it at a reconciled node
 *    fights React. Same pattern as PlaylistPreview.
 *  - `renderKey` (open + Replay) is folded into the callback identity
 *    so React detaches+reattaches on demand even when the underlying
 *    node is unchanged.
 */
export function DesignPreviewModal({
  open,
  onOpenChange,
  getDesignData,
  onReady,
}: DesignPreviewModalProps): JSX.Element {
  const getterRef = useRef(getDesignData);
  const readyRef = useRef(onReady);
  const previewOptions = usePreviewWidgetOptions();
  const teardownRef = useRef<(() => void) | null>(null);
  const [replayKey, setReplayKey] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    getterRef.current = getDesignData;
    readyRef.current = onReady;
  });

  const renderKey = open ? 'open:' + replayKey : 'closed';

  const hostRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (teardownRef.current) {
        teardownRef.current();
        teardownRef.current = null;
      }
      if (!node || !open) return;

      setStatus('loading');
      setErrorMsg(null);

      let data: DesignData | null = null;
      try {
        data = getterRef.current();
      } catch (err: unknown) {
        setStatus('error');
        setErrorMsg(
          err instanceof Error ? err.message : 'Failed to read the design.',
        );
        return;
      }
      if (!data) {
        setStatus('error');
        setErrorMsg('The designer canvas is not ready yet.');
        return;
      }
      setDims({ w: data.width, h: data.height });

      // Renderer owns this detached child; React only ever sees the
      // host node, which has no JSX children, so it never touches this
      // subtree.
      const layer = document.createElement('div');
      layer.style.position = 'absolute';
      layer.style.inset = '0';
      node.replaceChildren(layer);

      const handle: RenderHandle = renderDesignToDOM(data, layer, {
        ...previewOptions,
        fitMode: 'contain',
      });
      setStatus('ready');

      const abort = new AbortController();
      let stopEmphasis: (() => void) | null = null;
      void (async () => {
        try {
          await playDesignAnimations(
            handle.stage,
            data.animations,
            AnimationCategory.ENTRANCE,
          );
        } catch {
          // An entrance failure must not blank the preview — the
          // static render is still meaningful.
        }
        if (abort.signal.aborted) return;
        if (readyRef.current) {
          try {
            await waitForPreviewPaint(abort.signal);
            if (abort.signal.aborted || !layer.isConnected) return;
            readyRef.current?.();
          } catch (error: unknown) {
            if (!abort.signal.aborted) { setStatus('error'); setErrorMsg(error instanceof Error ? error.message : 'Preview readiness failed.'); }
            return;
          }
        }
        stopEmphasis = playEmphasisLoop(
          handle.stage,
          data.animations,
          abort.signal,
        );
      })();

      teardownRef.current = () => {
        abort.abort();
        if (stopEmphasis) stopEmphasis();
        try {
          handle.dispose();
        } catch {
          // ignore — node is cleared below regardless
        }
        if (layer.parentElement === node) node.removeChild(layer);
      };
    },
    // renderKey is the intended trigger; getter/auth read from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [renderKey, previewOptions],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl" data-testid="design-preview-modal">
        <DialogHeader>
          <DialogTitle>Preview design</DialogTitle>
          <DialogDescription>
            A live render of the current design — animations play just like
            on a screen.
          </DialogDescription>
        </DialogHeader>

        <div className="relative h-[60vh] w-full overflow-hidden rounded-md border border-border bg-black">
          <div ref={hostRef} className="absolute inset-0" />
          {status !== 'ready' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-text-secondary">
              {status === 'error' ? (
                errorMsg
              ) : (
                <span className="inline-flex items-center">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Preparing
                  preview…
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-text-tertiary">
            {dims ? dims.w + ' × ' + dims.h : ''}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={status === 'loading'}
            onClick={() => setReplayKey((key) => key + 1)}
            data-testid="design-preview-replay"
          >
            <RotateCcw className="h-4 w-4" /> Replay
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
