'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import {
  renderCompositionToDOM,
  runTransition,
  type CompositionRenderHandle,
} from '@vewport/renderer';
import type { ResolvedPlaylist } from '@vewport/shared-types';
import { usePreviewWidgetOptions } from '@/hooks/usePreviewWidgetOptions';

interface Props {
  playlist: ResolvedPlaylist | null;
  playing: boolean;
  /**
   * Playhead position in seconds from the start of the playlist. The
   * preview is *controlled* by this value: it always shows whichever
   * item the playhead currently sits inside. The parent owns the clock
   * (a rAF loop while `playing`, or a scrub position while paused), so
   * the timeline playhead and this preview can never drift apart.
   */
  currentTime: number;
}

/**
 * Resolve a playlist-clock time to the index of the item under it.
 * Unbounded items (`durationSeconds` null/≤0) fall back to the
 * playlist's default item duration — the exact value the timeline
 * strip uses for clip widths — so the playhead and preview agree.
 */
function indexAtTime(playlist: ResolvedPlaylist, time: number): number {
  const fallback = playlist.defaults.itemDurationSeconds;
  let acc = 0;
  for (let i = 0; i < playlist.items.length; i += 1) {
    const secs = playlist.items[i]!.durationSeconds;
    const span = secs !== null && secs > 0 ? secs : fallback;
    if (time < acc + span) return i;
    acc += span;
  }
  return playlist.items.length - 1;
}

/**
 * In-portal preview of a playlist. Mounts two sibling layers inside its
 * 16:9 box and crossfades between items via WAAPI (the same primitives the
 * player uses). It now renders the FULL composition for each item — design,
 * media (image/video), embed, livestream, and stream — via the shared
 * `renderCompositionToDOM`, so a media/video/embed item is no longer a black
 * frame (the old preview rendered only a composition's primary design).
 *
 * The preview holds no clock of its own. The editor page advances a shared
 * `currentTime` (rAF while playing, scrub position while paused); this
 * component renders the item that `currentTime` falls inside and crossfades
 * whenever that index changes. One clock → preview + timeline never drift.
 *
 * Each item's composition is letterboxed (contained) into the 16:9 box: an
 * inner element sized to the composition's aspect is centered inside the
 * transition layer, so a portrait or square composition is shown whole rather
 * than stretched. Audio is NOT mounted — editing a playlist must stay silent.
 */
export function PlaylistPreview({ playlist, playing, currentTime }: Props): JSX.Element {
  const t = useTranslations('playlists.preview');
  const previewOptions = usePreviewWidgetOptions();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<CompositionRenderHandle | null>(null);
  const layerRef = useRef<HTMLElement | null>(null);
  const disposedRef = useRef(false);
  // Index currently mounted on screen; -1 = nothing mounted yet.
  const mountedIndexRef = useRef(-1);
  // Index a mount() run is currently bringing on screen; -1 = none in
  // flight. Set BEFORE the first await, so a re-entrant effect run (the
  // resolved playlist's object identity changes on every TanStack refetch
  // after an edit) can never start a second mount for the same index while
  // a transition is still running.
  const pendingIndexRef = useRef(-1);
  // Latest index the playhead wants on screen — refreshed on every effect
  // run so a mount that finishes late can chase the playhead (rapid scrub
  // back to an already-mounted index) instead of pinning a stale item.
  const desiredIndexRef = useRef(-1);
  // Guards against overlapping mount() runs racing each other.
  const mountSeqRef = useRef(0);

  // Reset mount bookkeeping whenever the playlist identity changes, so a
  // fresh playlist always remounts from its first frame.
  useEffect(() => {
    mountedIndexRef.current = -1;
    pendingIndexRef.current = -1;
  }, [playlist?.id, previewOptions]);

  // The item under the playhead, computed during render (indexAtTime is
  // pure and cheap). The mount effect below keys on THIS value — never on
  // `currentTime` — so it fires once per item change, not once per rAF
  // frame. Keying on `currentTime` was the "constant sliding / old image
  // stays" bug: while a 400ms transition ran, every frame re-fired the
  // effect before `mountedIndexRef` was assigned (it is only written after
  // `await runTransition`), so each frame spawned another superseding
  // mount — 6-8 concurrent WAAPI animations at all times, spiking to 34
  // stacked layers with a stale bottom layer left pinned at opacity 1.
  const targetIndex =
    playlist && playlist.items.length > 0
      ? indexAtTime(playlist, Math.max(0, currentTime))
      : -1;

  useEffect(() => {
    desiredIndexRef.current = targetIndex;
    const host = hostRef.current;
    if (!host || !playlist || targetIndex < 0) return;

    disposedRef.current = false;

    const startMount = (index: number): void => {
      const item = playlist.items[index];
      if (!item) return;

      // Claim the index BEFORE any await — the re-entry guard below reads it.
      pendingIndexRef.current = index;
      const seq = mountSeqRef.current + 1;
      mountSeqRef.current = seq;

      const mount = async (): Promise<void> => {
        if (disposedRef.current) return;

        const outgoing = layerRef.current;

        // Transition layer fills the box; an inner element letterboxes the
        // composition to its own aspect so a non-16:9 composition is contained,
        // not stretched. runTransition animates the OUTER layer; the inner
        // element holds the scaled composition.
        const layer = document.createElement('div');
        layer.style.position = 'absolute';
        layer.style.inset = '0';
        layer.style.display = 'flex';
        layer.style.alignItems = 'center';
        layer.style.justifyContent = 'center';
        layer.style.opacity = '0';

        const boxW = host.clientWidth || 384;
        const boxH = host.clientHeight || Math.round((boxW * 9) / 16);
        const canvasW = item.composition.canvasW > 0 ? item.composition.canvasW : 16;
        const canvasH = item.composition.canvasH > 0 ? item.composition.canvasH : 9;
        const scale = Math.min(boxW / canvasW, boxH / canvasH);
        const fitW = Math.max(1, Math.round(canvasW * scale));
        const fitH = Math.max(1, Math.round(canvasH * scale));

        const inner = document.createElement('div');
        inner.style.position = 'relative';
        inner.style.width = fitW + 'px';
        inner.style.height = fitH + 'px';
        inner.style.overflow = 'hidden';
        layer.appendChild(inner);
        host.appendChild(layer);

        const handle = renderCompositionToDOM(
          item.composition,
          inner,
          { width: fitW, height: fitH },
          {
            mountAudio: false,
            getDesignRenderOptions: () => previewOptions,
          },
        );

        // A first mount has no outgoing layer — snap it visible without a
        // transition; an index change crossfades like the player does.
        try {
          if (outgoing) {
            await runTransition(outgoing, layer, item.transition);
          } else {
            layer.style.opacity = '1';
          }
        } catch {
          layer.style.opacity = '1';
        }

        // A newer mount superseded us mid-transition — discard this layer.
        // (Genuine rapid scrubbing: the newer run owns pendingIndexRef.)
        if (disposedRef.current || mountSeqRef.current !== seq) {
          try {
            handle.dispose();
          } catch {
            // ignore
          }
          if (layer.parentElement === host) host.removeChild(layer);
          return;
        }

        if (outgoing && outgoing !== layer) {
          if (handleRef.current) {
            try {
              handleRef.current.dispose();
            } catch {
              // ignore
            }
          }
          if (outgoing.parentElement === host) host.removeChild(outgoing);
        }
        handleRef.current = handle;
        layerRef.current = layer;
        mountedIndexRef.current = index;
        pendingIndexRef.current = -1;

        // The playhead may have moved on while our transition ran (rapid
        // scrubbing back to an index that was still marked as mounted when
        // the effect last fired). Chase it once so the on-screen item always
        // converges to the playhead instead of pinning the stale one.
        const desired = desiredIndexRef.current;
        if (desired >= 0 && desired !== index) startMount(desired);
      };

      void mount();
    };

    // Fire once per index change: bail when the target is already on screen
    // or already being mounted. The pending guard is what makes a playlist
    // object-identity change (background refetch after an edit) re-entering
    // this effect mid-transition a no-op instead of a double mount.
    if (targetIndex === mountedIndexRef.current) return;
    if (targetIndex === pendingIndexRef.current) return;
    startMount(targetIndex);
  }, [playlist, targetIndex, previewOptions]);

  // Full teardown when the component unmounts or the playlist swaps.
  useEffect(() => {
    // Captured on setup, not read in the cleanup: React may already have
    // detached the ref by the time an unmount cleanup runs, and a null `host`
    // silently skips both the removeChild and the replaceChildren below —
    // leaking the renderer's layer between playlist swaps. The host div is
    // rendered unconditionally, so this is the same element either way.
    const host = hostRef.current;
    return (): void => {
      disposedRef.current = true;
      if (handleRef.current) {
        try {
          handleRef.current.dispose();
        } catch {
          // ignore
        }
        handleRef.current = null;
      }
      if (layerRef.current && host && layerRef.current.parentElement === host) {
        host.removeChild(layerRef.current);
      }
      layerRef.current = null;
      if (host) host.replaceChildren();
    };
  }, [playlist?.id, previewOptions]);

  const isEmpty = !playlist || playlist.items.length === 0;

  return (
    <div
      className="relative overflow-hidden rounded-md border border-border bg-black"
      style={{ aspectRatio: '16 / 9' }}
      data-testid="playlist-preview"
      data-preview-playing={playing ? 'true' : 'false'}
    >
      <div
        ref={hostRef}
        className="absolute inset-0"
        style={{ position: 'absolute' }}
      />
      {isEmpty && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-text-tertiary">
          {t('empty')}
        </div>
      )}
    </div>
  );
}
