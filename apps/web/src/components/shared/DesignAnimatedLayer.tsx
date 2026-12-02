'use client';

import { useEffect, useRef } from 'react';
import { renderDesignToDOM, type RenderHandle, type RenderOptions } from '@vewport/renderer';
import {
  AnimationCategory,
  playDesignAnimations,
  playEmphasisLoop,
} from '@vewport/animation-engine';
import type { DesignData } from '@vewport/shared-types';
import { usePreviewWidgetOptions } from '@/hooks/usePreviewWidgetOptions';
import {
  classifyAnimations,
  loadRenderData,
  type AnimationProfile,
} from '@/lib/design-animation-preview';

interface DesignAnimatedLayerProps {
  /** Stable cache key (`<kind>:<id>@<updatedAt>`) — de-dupes the load. */
  cacheKey: string;
  /** Lazily fetches the design's render data. Invoked at most once per key. */
  load: () => Promise<DesignData | null>;
}

/**
 * Re-reveal cadence for entrance-only designs. Designs that also carry
 * emphasis loop on their own, so they mount once and are left alone.
 */
const REPLAY_INTERVAL_MS = 4000;

/**
 * Mount a live, scaled-down copy of `data` inside `host` and play its
 * animations. Returns a teardown that disposes everything.
 *
 * The renderer owns a *detached* child node — `renderDesignToDOM` does
 * `container.innerHTML = ''`, so it must never be pointed at a
 * React-reconciled node. Same pattern as `DesignPreviewModal` /
 * `PlaylistPreview`.
 */
function mountPreview(
  host: HTMLElement,
  data: DesignData,
  profile: AnimationProfile,
  previewOptions: RenderOptions,
): () => void {
  const layer = document.createElement('div');
  layer.style.position = 'absolute';
  layer.style.inset = '0';
  layer.style.opacity = '0';
  layer.style.transition = 'opacity 220ms ease-out';
  host.replaceChildren(layer);

  let disposed = false;
  let handle: RenderHandle | null = null;
  let stopEmphasis: (() => void) | null = null;
  let abort: AbortController | null = null;
  let replayTimer: number | null = null;

  const renderCycle = (): void => {
    if (disposed) return;
    // Entrance-only designs re-mount each cycle to replay the reveal;
    // dispose the previous handle first so nothing leaks.
    abort?.abort();
    if (stopEmphasis) {
      stopEmphasis();
      stopEmphasis = null;
    }
    if (handle) {
      try {
        handle.dispose();
      } catch {
        /* host is replaced below regardless */
      }
      handle = null;
    }

    abort = new AbortController();
    const signal = abort.signal;
    try {
      handle = renderDesignToDOM(data, layer, {
        ...previewOptions,
        fitMode: 'contain',
      });
    } catch {
      // A render failure leaves the layer transparent — the static
      // thumbnail underneath stays visible.
      return;
    }
    layer.style.opacity = '1';

    const stage = handle.stage;
    void (async (): Promise<void> => {
      try {
        await playDesignAnimations(
          stage,
          data.animations,
          AnimationCategory.ENTRANCE,
        );
      } catch {
        // A failed entrance must not blank the preview — the static
        // render is still meaningful.
      }
      if (disposed || signal.aborted) return;
      if (profile.hasEmphasis) {
        stopEmphasis = playEmphasisLoop(stage, data.animations, signal);
      }
    })();
  };

  renderCycle();

  // Emphasis loops forever on its own; only entrance-only designs need a
  // timer to keep looping. Re-mounting just the handful of on-screen
  // entrance-only cards every 4s is cheap and keeps every animated card
  // visibly alive.
  if (profile.hasEntrance && !profile.hasEmphasis) {
    replayTimer = window.setInterval(renderCycle, REPLAY_INTERVAL_MS);
  }

  return (): void => {
    disposed = true;
    if (replayTimer !== null) window.clearInterval(replayTimer);
    abort?.abort();
    if (stopEmphasis) {
      try {
        stopEmphasis();
      } catch {
        /* ignore */
      }
    }
    if (handle) {
      try {
        handle.dispose();
      } catch {
        /* ignore */
      }
    }
    if (layer.parentElement === host) host.removeChild(layer);
  };
}

/**
 * Live animated overlay for a gallery card.
 *
 * When the card is on screen — the design has authored animations, the
 * tab is visible, and the viewer has not asked for reduced motion — this
 * renders a scaled-down live copy of the design with
 * `@vewport/renderer` and plays its entrance + emphasis presets via
 * `@vewport/animation-engine`. It is the same render + animation
 * path the player uses, so the preview matches what a screen shows.
 *
 * Purely decorative: the static `DesignPreview` thumbnail beneath it
 * carries the accessible name, so this layer is `aria-hidden` and
 * `pointer-events-none` (the card itself is a link). It mounts only
 * while visible and tears down when scrolled away or when the tab is
 * hidden, so a long gallery never animates more than the few cards
 * actually on screen.
 */
export function DesignAnimatedLayer({
  cacheKey,
  load,
}: DesignAnimatedLayerProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const previewOptions = usePreviewWidgetOptions();
  // The loader identity is read through a ref so an inline `load` prop
  // never re-runs the effect — only `cacheKey` does.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    );

    let cancelled = false;
    let onScreen = false;
    let active = false;
    let loading = false;
    // `undefined` = not loaded yet, `null` = loaded but nothing to animate.
    let resolved: DesignData | null | undefined;
    let teardown: (() => void) | null = null;

    const unmount = (): void => {
      if (teardown) {
        teardown();
        teardown = null;
      }
      active = false;
    };

    const canShow = (): boolean =>
      onScreen &&
      !reducedMotion.matches &&
      document.visibilityState === 'visible';

    const evaluate = (): void => {
      if (cancelled) return;
      if (!canShow()) {
        unmount();
        return;
      }
      if (resolved === undefined) {
        if (loading) return;
        loading = true;
        void loadRenderData(cacheKey, () => loadRef.current())
          .then((data) => {
            resolved = data ?? null;
          })
          .catch(() => {
            resolved = null;
          })
          .finally(() => {
            loading = false;
            evaluate();
          });
        return;
      }
      if (resolved === null || active) return;
      const profile = classifyAnimations(resolved);
      if (!profile.hasEntrance && !profile.hasEmphasis) return;
      active = true;
      teardown = mountPreview(host, resolved, profile, previewOptions);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        onScreen = entry?.isIntersecting ?? false;
        evaluate();
      },
      { threshold: 0.25 },
    );
    observer.observe(host);

    const onVisibilityChange = (): void => evaluate();
    const onReducedMotionChange = (): void => evaluate();
    document.addEventListener('visibilitychange', onVisibilityChange);
    reducedMotion.addEventListener('change', onReducedMotionChange);

    return (): void => {
      cancelled = true;
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      reducedMotion.removeEventListener('change', onReducedMotionChange);
      unmount();
    };
  }, [cacheKey, previewOptions]);

  return (
    <div
      ref={hostRef}
      data-testid="design-animated-preview"
      aria-hidden
      className="pointer-events-none absolute inset-0"
    />
  );
}
