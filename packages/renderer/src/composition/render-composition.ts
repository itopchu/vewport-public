import type {
  ResolvedAudioTrack,
  ResolvedComposition,
  ResolvedPlacement,
  ResolvedPlacementContent,
} from '@vewport/shared-types';
import { isWidgetKind } from '@vewport/shared-types';
import { renderDesignToDOM } from '../render';
import { renderEmbedToDOM, type EmbedRenderHandle } from '../elements/embed';
import {
  renderLivestreamToDOM,
  type LivestreamRenderHandle,
} from '../elements/livestream';
import { renderStreamToDOM, type StreamRenderHandle } from '../elements/stream';
import {
  disposeWidgetElement,
  renderWidgetElement,
} from '../elements/widget';
import type { FabricObjectBase, RenderHandle, RenderOptions } from '../types';
import { MediaPlacementRenderer } from './media-placement';
import {
  noopLogger,
  type CompositionRenderHandle,
  type CompositionRenderOptions,
  type CompositionScreenResolution,
  type RendererLogger,
} from './types';

/**
 * DOM renderer for one {@link ResolvedComposition} (the "page" layer of the
 * content hierarchy). Builds a `position: relative; overflow: hidden` root
 * sized to the screen and lays each placement out as an absolutely-positioned,
 * scaled `<div>` carrying a per-kind child renderer.
 *
 * Geometry: a placement at composition-canvas coords `(x, y, w, h)` maps to
 * screen coords scaled by `scaleX = screen.width / composition.canvasW` and
 * `scaleY = screen.height / composition.canvasH`, computed separately so a
 * composition whose aspect differs from the screen fills it exactly. The
 * placement's `transform.rotation` (degrees clockwise about its centre) and
 * `opacity` are applied as CSS. Placements paint in ascending `zIndex`.
 *
 * Failure isolation: a placement whose content is unresolvable renders a
 * neutral "missing content" frame — it NEVER throws, so a single broken
 * reference can't tear down its siblings on a 24/7 screen.
 *
 * This was extracted verbatim from the player's CompositionRenderer so the
 * player and the dashboard preview share ONE implementation. The only
 * difference from the player version: the leveled logger and the per-design
 * widget/auth render options are INJECTED (see {@link CompositionRenderOptions})
 * rather than imported from the player's env/storage/logger — so the package
 * stays framework- and app-agnostic.
 */

/** A child renderer/handle owned by one placement, plus its host element. */
interface PlacementEntry {
  placementId: string;
  element: HTMLDivElement;
  designHandle: RenderHandle | null;
  livestreamHandle: LivestreamRenderHandle | null;
  embedHandle: EmbedRenderHandle | null;
  streamHandle: StreamRenderHandle | null;
  mediaRenderer: MediaPlacementRenderer | null;
  /** Standalone-widget host (a bare widget placement). Disposed to stop any
   * per-second timers the widget registered (clock/countdown/bell). */
  widgetEl: HTMLElement | null;
}

class CompositionDomRenderer implements CompositionRenderHandle {
  private readonly mount: HTMLElement;
  private readonly getDesignRenderOptions: () => Partial<RenderOptions>;
  private readonly log: RendererLogger;
  private readonly forceNoLoop: boolean;
  private readonly onItemMediaEnded: (() => void) | null;
  private readonly onAssetError:
    | ((placementId: string, error: unknown) => void)
    | null;
  private readonly mountAudioEnabled: boolean;
  /**
   * Guards `onItemMediaEnded` to FIRST fire only — a single-video item fires
   * once; a multi-video item advances on the first `ended` and ignores the
   * rest. Reset on each `apply()` (a re-mount is a fresh item).
   */
  private mediaEndedFired = false;
  private root: HTMLDivElement | null = null;
  private placements: PlacementEntry[] = [];
  /**
   * The composition's background-audio `<audio>` (hidden, looped) when the
   * resolved composition carries a track. Owned + torn down by this renderer
   * alongside the placements; null when the composition is silent or audio is
   * disabled (e.g. the dashboard preview).
   */
  private audioEl: HTMLAudioElement | null = null;
  private disposed = false;
  /**
   * Bumped on every `apply()` and on `dispose()`. Lets a re-apply / dispose
   * invalidate an in-flight build.
   */
  private generation = 0;

  constructor(mount: HTMLElement, options: CompositionRenderOptions = {}) {
    this.mount = mount;
    this.getDesignRenderOptions =
      options.getDesignRenderOptions ?? ((): Partial<RenderOptions> => ({}));
    this.log = options.log ?? noopLogger;
    this.forceNoLoop = options.forceNoLoop === true;
    this.onItemMediaEnded = options.onItemMediaEnded ?? null;
    this.onAssetError = options.onAssetError ?? null;
    this.mountAudioEnabled = options.mountAudio !== false;
  }

  /**
   * Route a placement asset failure to the optional listener. Defensive: a
   * throwing listener must never break the render path, and an absent one
   * (dashboard preview / recorder) is a pure no-op.
   */
  private emitAssetError(placementId: string, error: unknown): void {
    if (!this.onAssetError) return;
    try {
      this.onAssetError(placementId, error);
    } catch (listenerError: unknown) {
      const err =
        listenerError instanceof Error
          ? listenerError
          : new Error(String(listenerError));
      this.log.warn(
        '[sc-renderer] CompositionRenderer: asset-error listener threw: ' +
          err.message,
      );
    }
  }

  /**
   * Fire `onItemMediaEnded` at most once per `apply()`. Wired to every media
   * placement's `onEnded`; the first end wins, the rest are ignored until the
   * next item re-applies.
   */
  private handleMediaEnded(): void {
    if (this.mediaEndedFired) return;
    this.mediaEndedFired = true;
    if (this.onItemMediaEnded) {
      this.onItemMediaEnded();
    }
  }

  /**
   * Mount (or fully re-mount) the given resolved composition, scaled to the
   * screen resolution. Each `apply` rebuilds the placement DOM from scratch —
   * a composition swap is a program cut, and the per-placement renderers own
   * their own media continuity, so a clean rebuild is simpler than reconciling
   * placement rects.
   */
  apply(
    composition: ResolvedComposition,
    screenResolution: CompositionScreenResolution,
  ): void {
    if (this.disposed) return;
    const gen = ++this.generation;
    // A re-mount is a fresh item: re-arm the one-shot media-ended signal.
    this.mediaEndedFired = false;

    // Tear down any previous render so placements never leak across applies.
    this.teardownPlacements();

    const root = this.root ?? this.buildRoot();
    this.root = root;
    root.innerHTML = '';
    root.style.backgroundColor = composition.backgroundColor ?? 'transparent';

    if (!(composition.canvasW > 0) || !(composition.canvasH > 0)) {
      this.log.warn(
        '[sc-renderer] CompositionRenderer: composition ' +
          composition.id +
          ' has a degenerate canvas (' +
          String(composition.canvasW) +
          'x' +
          String(composition.canvasH) +
          ') — nothing to render',
      );
      return;
    }

    const scaleX = screenResolution.width / composition.canvasW;
    const scaleY = screenResolution.height / composition.canvasH;

    // Paint in ascending zIndex so DOM order matches stacking order even
    // before CSS z-index resolves (and so equal-zIndex placements keep a
    // stable, deterministic order).
    const ordered = [...composition.placements].sort(
      (a, b) => a.transform.zIndex - b.transform.zIndex,
    );

    for (const placement of ordered) {
      const entry = this.buildPlacement(placement, scaleX, scaleY, gen);
      if (this.disposed || gen !== this.generation) {
        // A dispose()/re-apply() raced this build — drop what we just made.
        this.disposePlacement(entry);
        return;
      }
      root.appendChild(entry.element);
      this.placements.push(entry);
    }

    // Mount the composition's background audio bed (if any + enabled). A null
    // track, a track with no resolved url, or audio disabled ⇒ silent.
    this.mountAudioTrack(composition.audioTrack, root);
  }

  /**
   * Mount the resolved background audio track as a hidden, looped `<audio>`
   * under the composition root. No-op for a null track, a null url, or when
   * audio is disabled by the consumer (the dashboard preview). Best-effort
   * autoplay: unmuted audio autoplay is commonly blocked without a user
   * gesture, so a rejection is logged rather than surfaced.
   */
  private mountAudioTrack(
    track: ResolvedAudioTrack | null,
    root: HTMLDivElement,
  ): void {
    if (!this.mountAudioEnabled) return;
    if (!track || !track.url) return;
    const audio = document.createElement('audio');
    audio.dataset['scRole'] = 'composition-audio';
    audio.src = track.url;
    audio.loop = track.loop;
    audio.autoplay = true;
    audio.controls = false;
    // Background bed is audible by design — not muted. Volume from the track.
    audio.volume = Math.max(0, Math.min(1, track.volume));
    audio.style.display = 'none';
    root.appendChild(audio);
    this.audioEl = audio;

    const playResult = audio.play();
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.log.warn(
          '[sc-renderer] CompositionRenderer: background audio autoplay rejected: ' +
            err.message,
        );
      });
    }
  }

  /** Tear down the background-audio element (pause + clear + detach). Idempotent. */
  private disposeAudioTrack(): void {
    const audio = this.audioEl;
    if (!audio) return;
    this.audioEl = null;
    try {
      audio.pause();
    } catch {
      // ignore — element may already be detached
    }
    audio.removeAttribute('src');
    try {
      audio.load();
    } catch {
      // jsdom / headless: load() may be absent.
    }
    if (audio.parentNode) {
      audio.parentNode.removeChild(audio);
    }
  }

  /** Tear down every per-placement renderer and remove the renderer DOM. */
  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.teardownPlacements();
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
    this.root = null;
  }

  /** Number of mounted placements. */
  getPlacementCount(): number {
    return this.placements.length;
  }

  /**
   * PLAYLIST ADVANCE CONDITIONS: restart every VIDEO placement for another
   * end-to-end pass (used by the runner's `replays` / `maxTimeOrReplays`
   * modes between `ended` events). Re-arms the one-shot `onItemMediaEnded`
   * signal so the NEXT pass's `ended` fires the runner again. No-op for a
   * composition with no video placements.
   */
  replayMedia(): void {
    if (this.disposed) return;
    // Re-arm so the next end-to-end pass's `ended` reaches the runner.
    this.mediaEndedFired = false;
    for (const entry of this.placements) {
      if (entry.mediaRenderer) {
        entry.mediaRenderer.replayVideo();
      }
    }
  }

  /** Build the `position: relative` clipping root that hosts the placements. */
  private buildRoot(): HTMLDivElement {
    const root = document.createElement('div');
    root.dataset['scRole'] = 'composition-root';
    root.style.position = 'relative';
    root.style.overflow = 'hidden';
    root.style.width = '100%';
    root.style.height = '100%';
    this.mount.appendChild(root);
    return root;
  }

  /**
   * Build one placement: an absolutely-positioned, scaled div placed at the
   * placement's screen-space rectangle (rotation + opacity applied), with a
   * per-kind child mounted into it. Never throws — an unresolvable content
   * reference yields a neutral "missing content" frame so siblings keep
   * playing.
   */
  private buildPlacement(
    placement: ResolvedPlacement,
    scaleX: number,
    scaleY: number,
    gen: number,
  ): PlacementEntry {
    const { transform } = placement;
    const el = document.createElement('div');
    el.dataset['scRole'] = 'composition-placement';
    el.dataset['scPlacementId'] = placement.id;
    el.style.position = 'absolute';
    el.style.left = transform.x * scaleX + 'px';
    el.style.top = transform.y * scaleY + 'px';
    el.style.width = transform.w * scaleX + 'px';
    el.style.height = transform.h * scaleY + 'px';
    el.style.overflow = 'hidden';
    el.style.zIndex = String(transform.zIndex);
    el.style.opacity = String(placement.opacity ?? 1);
    if (transform.rotation && transform.rotation !== 0) {
      el.style.transform = 'rotate(' + transform.rotation + 'deg)';
      el.style.transformOrigin = 'center center';
    }

    const entry: PlacementEntry = {
      placementId: placement.id,
      element: el,
      designHandle: null,
      livestreamHandle: null,
      embedHandle: null,
      streamHandle: null,
      mediaRenderer: null,
      widgetEl: null,
    };

    try {
      this.mountContent(entry, el, placement.content, placement, scaleX, scaleY);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.log.error(
        '[sc-renderer] CompositionRenderer: placement ' +
          placement.id +
          ' failed to mount (' +
          placement.content.kind +
          '): ' +
          err.message,
      );
      // Failure isolation: replace whatever partially mounted with a neutral
      // frame so the placement is visibly blank but its siblings survive.
      this.disposePlacement(entry, false);
      entry.designHandle = null;
      entry.livestreamHandle = null;
      entry.embedHandle = null;
      entry.streamHandle = null;
      entry.mediaRenderer = null;
      el.innerHTML = '';
      el.appendChild(this.buildMissingFrame());
    }

    // Suppress unused-param lint for the generation guard hook (kept for
    // symmetry with the async-mounting renderers; design mounting is sync).
    void gen;
    return entry;
  }

  /** Mount the per-kind child into the placement host element. */
  private mountContent(
    entry: PlacementEntry,
    el: HTMLDivElement,
    content: ResolvedPlacementContent,
    placement: ResolvedPlacement,
    scaleX: number,
    scaleY: number,
  ): void {
    switch (content.kind) {
      case 'design': {
        if (content.design === null) {
          el.appendChild(this.buildMissingFrame('Design unavailable'));
          return;
        }
        entry.designHandle = renderDesignToDOM(content.design, el, {
          fitMode: 'contain',
          onAssetError: (elementId, err): void => {
            const message = err instanceof Error ? err.message : String(err);
            this.log.warn(
              '[sc-renderer] CompositionRenderer: placement ' +
                placement.id +
                ' asset error element=' +
                elementId +
                ' error=' +
                message,
            );
            this.emitAssetError(placement.id, err);
          },
          ...this.getDesignRenderOptions(),
        });
        return;
      }
      case 'media': {
        const mediaRenderer = new MediaPlacementRenderer({
          mount: el,
          log: this.log,
          // PLAYLIST ADVANCE CONDITIONS: forward the FIRST `ended` from any
          // video placement up to the runner. Only fires when forceNoLoop is
          // on (a looping video never ends), so an item NOT in an end-based
          // mode never triggers this — preserving today's behaviour.
          onEnded: this.onItemMediaEnded
            ? (): void => this.handleMediaEnded()
            : undefined,
          // The media element's own `error` event (dead image / undecodable
          // video). MediaPlacementRenderer already logged it; forwarding lets
          // the player skip an invisible slot instead of holding it for the
          // item's full dwell. Absent listener ⇒ previous behaviour.
          onFailure: (error: unknown): void =>
            this.emitAssetError(placement.id, error),
        });
        mediaRenderer.apply({
          url: content.url,
          mediaType: content.mediaType,
          mimeType: content.mimeType,
          fitMode: placement.fitMode,
          opacity: 1,
          // VIDEO-only poster (signed thumbnail) — shown until the first
          // frame decodes so the placement never opens as a black box.
          poster: content.posterUrl,
          // VIDEO-only adaptive stream: present once the asset's transcode
          // ladder succeeded — the placement then streams via hls.js at the
          // panel's size instead of decoding the raw upload. Absent ⇒
          // progressive playback of `url`, exactly as before.
          hlsUrl: content.hlsManifestUrl,
          // Forward the resolved video sound. Both omitted ⇒ muted (signage
          // default) + full volume, preserving today's behaviour.
          muted: content.muted,
          volume: content.volume,
          // Force the video to play once end-to-end when the item uses an
          // end-based advance mode; otherwise it loops as before.
          forceNoLoop: this.forceNoLoop,
          // Preview-tier program W2a — IMAGE-only pre-signed webp/avif
          // variant manifest; absent for video/SVG/animated/legacy assets
          // ⇒ today's single-`url` behaviour, byte-identical.
          optimizedVariants: content.optimizedVariants,
          // Screen-space CSS px width of this placement's box (composition
          // coords × scaleX) — a 71×40 playlist chip and a 4K kiosk
          // placement referencing the SAME MediaAsset then pick different
          // tiers instead of both fetching the full-resolution original.
          boxWidthPx: placement.transform.w * scaleX,
        });
        entry.mediaRenderer = mediaRenderer;
        return;
      }
      case 'livestream': {
        entry.livestreamHandle = renderLivestreamToDOM(content.url, el);
        return;
      }
      case 'embed': {
        // External embed (YouTube / Vimeo / generic webpage / Slides / Power BI)
        // framed as a sandboxed iframe. The resolver already chose the URL; the
        // renderer applies the shared watch→embed transform internally. A
        // `refreshMs` (from the EMBED asset's embedRefreshSeconds) reloads the
        // iframe on cadence so a published deck / dashboard picks up edits.
        entry.embedHandle = renderEmbedToDOM(content.url, el, {
          refreshMs: content.refreshMs,
        });
        return;
      }
      case 'stream': {
        // External video stream played in a real <video> (HLS via hls.js, or
        // a progressive file). The API resolved the URL (already signed) +
        // protocol + auth server-side. A null url (missing asset) renders a
        // neutral frame instead of a broken player.
        if (!content.url) {
          el.appendChild(this.buildMissingFrame('Stream unavailable'));
          return;
        }
        entry.streamHandle = renderStreamToDOM(
          {
            url: content.url,
            // Only browser-native protocols reach the player (the API rejects
            // the rest at write time); narrow to the renderer's lite union.
            protocol: content.protocol === 'file' ? 'file' : 'hls',
            auth: content.auth,
          },
          el,
        );
        return;
      }
      case 'widget': {
        // Standalone widget placement — a bare widget dropped directly onto the
        // composition (the signature queue / menu / room / bell boards an
        // operator drops straight onto a screen). Mount the SAME per-element
        // widget renderer the design canvas uses, synthesizing a full-bleed
        // object sized to the placement's SCREEN rectangle so the widget's
        // internal layout scales correctly. An unknown kind still renders a
        // neutral frame rather than a broken mount.
        if (!isWidgetKind(content.widgetType)) {
          el.appendChild(this.buildMissingFrame('Widget unavailable'));
          return;
        }
        const widgetObj: FabricObjectBase = {
          type: 'rect',
          left: 0,
          top: 0,
          width: placement.transform.w * scaleX,
          height: placement.transform.h * scaleY,
          data: {
            id: placement.id,
            elementType: content.widgetType,
            config: content.config,
          },
        };
        // RenderOptions are all-optional; the injected design render options
        // carry the auth headers + widgets API base URL the data-fetching
        // widgets (table/chart/queue/menu/room) need on a live screen.
        const widgetEl = renderWidgetElement(widgetObj, {
          ...this.getDesignRenderOptions(),
        });
        el.appendChild(widgetEl);
        entry.widgetEl = widgetEl;
        return;
      }
      default: {
        // Exhaustiveness guard: a future content kind lands here visibly
        // rather than silently mounting nothing.
        const exhaustive: never = content;
        void exhaustive;
        el.appendChild(this.buildMissingFrame());
      }
    }
  }

  /** Neutral "missing content" frame for an unresolvable placement. */
  private buildMissingFrame(label = 'Content unavailable'): HTMLElement {
    const frame = document.createElement('div');
    frame.dataset['scRole'] = 'placement-missing';
    frame.style.width = '100%';
    frame.style.height = '100%';
    frame.style.display = 'flex';
    frame.style.alignItems = 'center';
    frame.style.justifyContent = 'center';
    frame.style.background = '#18181b';
    frame.style.color = '#71717a';
    frame.style.fontSize = '0.875rem';
    frame.style.fontFamily = 'system-ui, sans-serif';
    frame.textContent = label;
    return frame;
  }

  /**
   * Dispose every per-placement child renderer + the background-audio
   * element, and drop the DOM. Idempotent. Called on both re-apply (so a
   * program cut stops the previous composition's audio) and dispose().
   */
  private teardownPlacements(): void {
    for (const entry of this.placements) {
      this.disposePlacement(entry);
    }
    this.placements = [];
    this.disposeAudioTrack();
  }

  /**
   * Dispose a single placement's child renderer/handle. When `detach` is
   * true (the default) it also removes the host element from the DOM; the
   * failure path passes `false` so the element survives to host the
   * fallback frame.
   */
  private disposePlacement(entry: PlacementEntry, detach = true): void {
    if (entry.designHandle) {
      try {
        entry.designHandle.dispose();
      } catch {
        // best-effort teardown
      }
      entry.designHandle = null;
    }
    if (entry.livestreamHandle) {
      try {
        entry.livestreamHandle.dispose();
      } catch {
        // best-effort teardown
      }
      entry.livestreamHandle = null;
    }
    if (entry.embedHandle) {
      try {
        entry.embedHandle.dispose();
      } catch {
        // best-effort teardown
      }
      entry.embedHandle = null;
    }
    if (entry.streamHandle) {
      try {
        entry.streamHandle.dispose();
      } catch {
        // best-effort teardown
      }
      entry.streamHandle = null;
    }
    if (entry.mediaRenderer) {
      try {
        entry.mediaRenderer.dispose();
      } catch {
        // best-effort teardown
      }
      entry.mediaRenderer = null;
    }
    if (entry.widgetEl) {
      try {
        // Runs the widget's registered cleanups (clock/countdown/bell timers,
        // data-source pollers) before the node is dropped — critical on a 24/7
        // screen where a program cut would otherwise leak a timer per re-apply.
        disposeWidgetElement(entry.widgetEl);
      } catch {
        // best-effort teardown
      }
      entry.widgetEl = null;
    }
    if (detach && entry.element.parentNode) {
      entry.element.parentNode.removeChild(entry.element);
    }
  }
}

/**
 * Mount a {@link ResolvedComposition} into `mount`, scaled to `screen`, and
 * return a live {@link CompositionRenderHandle}. The single composition-render
 * entry point shared by the player (live screens) and the dashboard preview.
 */
export function renderCompositionToDOM(
  composition: ResolvedComposition,
  mount: HTMLElement,
  screen: CompositionScreenResolution,
  options: CompositionRenderOptions = {},
): CompositionRenderHandle {
  const renderer = new CompositionDomRenderer(mount, options);
  renderer.apply(composition, screen);
  return renderer;
}
