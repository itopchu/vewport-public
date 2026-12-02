import type {
  PlayerPlaybackLock,
  PlayEventEndedReason,
  Screen,
  ScreenContentPayload,
  VideoWallTick,
} from '@vewport/shared-types';
import { playlistPositionAt } from '@vewport/shared-types';
import { IDENTIFY_OVERLAY_MS } from '../utils/constants';
import { AnimationRunner } from './AnimationRunner';
import { DesignRenderer } from './DesignRenderer';
import { VideoWallRenderer } from './VideoWallRenderer';
import {
  PlaylistRunner,
  type PlaylistPlayheadSnapshot,
} from './PlaylistRunner';
import {
  renderLivestreamToDOM,
  type LivestreamRenderHandle,
} from '@vewport/renderer';
import { normalizeUrlForSignature } from './content-signature';
import {
  buildPlaceholderCard,
  PLACEHOLDER_UNAVAILABLE,
  type PlaceholderCardHandle,
} from './placeholder-card';
import { logger } from '../utils/logger';

/**
 * Snapshot of the content that just ended — passed to the analytics hook so
 * the reporter can emit one `PlayEvent` per transition without reaching into
 * the renderer's internals.
 */
export interface ContentTransitionSnapshot {
  screenId: string;
  designId: string | null;
  playlistId: string | null;
  playlistItemId: string | null;
  startedAtMs: number;
}

export type ContentTransitionListener = (
  prev: ContentTransitionSnapshot | null,
  next: { kind: 'design' | 'playlist' | 'livestream' | 'videowall' | 'sleep' } | null,
  reason: PlayEventEndedReason,
) => void;

/**
 * DOM-based renderer for the player. Phase 3 will replace the placeholder
 * body with a real scene graph driven by the renderer package, but the
 * overlay/offline-badge machinery lives here permanently.
 *
 * The renderer owns exactly two regions inside its mount:
 *   - a `contentRoot` that Phase 3 will hydrate with real content
 *   - an `overlayRoot` for offline badges, identify overlays, etc.
 */
/**
 * Notified when content rendering hits a recoverable failure. `kind`
 * routes the failure into the diagnostics pipeline:
 *   - `asset`    — a media asset failed to load/decode.
 *   - `renderer` — a render pass threw (design mount/swap, livestream init).
 */
export type ContentFailureListener = (
  kind: 'asset' | 'renderer',
  error: unknown,
) => void;

export interface ContentRendererOptions {
  mount: HTMLElement;
  /**
   * Optional screen-context binding. Required for analytics-event emission —
   * without it the renderer still runs but emits no transition events.
   */
  screenId?: string;
  /** Invoked on every `setContent` transition that swaps live content. */
  onContentChanged?: ContentTransitionListener;
  /** Invoked on asset-load / render-pass failures. Optional. */
  onFailure?: ContentFailureListener;
  /**
   * Returns the current estimated server-clock offset in ms (serverTime −
   * localTime). Forwarded to the VideoWallRenderer for camera-model clock
   * sync. Defaults to 0 (no offset known).
   */
  getClockOffsetMs?: () => number;
}

export class ContentRenderer {
  private readonly mount: HTMLElement;
  private readonly animations: AnimationRunner;
  private readonly contentRoot: HTMLDivElement;
  private readonly overlayRoot: HTMLDivElement;
  /**
   * Socket-lifecycle offline state, mirrored from `setOffline` (which the
   * PlayerEngine drives on connect/disconnect). Read by the PlaylistRunner's
   * next-item media prefetcher so a disconnected screen never spends its
   * link warming upcoming media.
   *
   * There is deliberately NO offline badge element here: the served screen's
   * offline indicator is the React `StatusPill` (fixed top-right, z-1000).
   * This renderer used to paint a second, absolutely-positioned OFFLINE badge
   * in the SAME corner from the SAME event, so an offline screen showed two
   * overlapping indicators. The badge was deleted; only this flag remains.
   */
  private offline = false;
  private identifyOverlay: HTMLDivElement | null = null;
  private identifyTimeout: number | null = null;
  private watermark: HTMLDivElement | null = null;
  private holdingScreen: HTMLDivElement | null = null;
  private placeholderCard: PlaceholderCardHandle | null = null;
  /**
   * Backdrop painted BEHIND the playlist's item layers while the runner
   * reports that the on-screen slot's primary asset is dead (a 404'd image, a
   * video that will not decode). The item layer paints nothing in that case,
   * so without this the screen shows a hole; with it the gap reads as a known,
   * designed state. Null whenever no gap is being reported.
   */
  private contentGapEl: HTMLDivElement | null = null;
  private contentGapCard: PlaceholderCardHandle | null = null;
  private lastContent: ScreenContentPayload | null = null;
  private lastScreen: Screen | null = null;
  private designRenderer: DesignRenderer | null = null;
  private playlistRunner: PlaylistRunner | null = null;
  private videoWallRenderer: VideoWallRenderer | null = null;
  private livestreamHandle: LivestreamRenderHandle | null = null;
  /**
   * The URL the mounted livestream handle was last given (mount or in-place
   * update), kept VERBATIM: a byte-identical re-apply is a pure skip, and a
   * re-apply whose NORMALIZED form matches (only rotated presign/capability
   * params differ) patches in place via `handle.update()`. Null whenever no
   * livestream is mounted.
   */
  private livestreamUrl: string | null = null;
  /** The `withSound` flag the mounted livestream was created with — a change
   *  needs a full re-mount (the flag shapes the `<video>` construction). */
  private livestreamWithSound = false;
  private readonly screenId: string | null;
  private readonly onContentChanged: ContentTransitionListener | null;
  private readonly onFailure: ContentFailureListener | null;
  private readonly getClockOffsetMs: () => number;
  private currentSnapshot: ContentTransitionSnapshot | null = null;

  constructor(options: ContentRendererOptions) {
    this.mount = options.mount;
    this.animations = new AnimationRunner();
    this.screenId = options.screenId ?? null;
    this.onContentChanged = options.onContentChanged ?? null;
    this.onFailure = options.onFailure ?? null;
    this.getClockOffsetMs = options.getClockOffsetMs ?? ((): number => 0);

    // Reset the mount so the renderer has predictable ownership.
    //
    // Chrome styling (the mount fill, overlays, badges, no-content
    // placeholder) reads from the player's `--player-chrome-*` design
    // tokens and sizes in rem so it scales with the kiosk root font-size on
    // large walls. This styles ONLY the chrome layer — authored design
    // content is painted by the renderer in its own design-space pixels and
    // is unaffected by these declarations.
    this.mount.innerHTML = '';
    this.mount.style.position = this.mount.style.position || 'relative';
    this.mount.style.overflow = 'hidden';
    this.mount.style.width = '100%';
    this.mount.style.height = '100%';
    this.mount.style.background = 'var(--player-chrome-bg, #09090b)';
    this.mount.style.color = 'var(--player-chrome-fg, #fafafa)';
    this.mount.style.fontFamily =
      'var(--player-chrome-font-sans, Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif)';

    this.contentRoot = document.createElement('div');
    this.contentRoot.dataset['scRole'] = 'content-root';
    this.contentRoot.style.position = 'absolute';
    this.contentRoot.style.inset = '0';
    this.contentRoot.style.display = 'flex';
    this.contentRoot.style.alignItems = 'center';
    this.contentRoot.style.justifyContent = 'center';
    // An explicit z-index (not `auto`) makes the content root its own STACKING
    // CONTEXT, so the layer order INSIDE it — the asset-gap backdrop at 0, the
    // playlist item layers at 1 — stays private to the content layer. Without
    // it an item layer at z-index 1 would out-rank the overlay root and paint
    // over the identify overlay, the FREE watermark and the holding card.
    this.contentRoot.style.zIndex = '0';

    this.overlayRoot = document.createElement('div');
    this.overlayRoot.dataset['scRole'] = 'overlay-root';
    this.overlayRoot.style.position = 'absolute';
    this.overlayRoot.style.inset = '0';
    this.overlayRoot.style.pointerEvents = 'none';
    // Always above the whole content layer, whatever it stacks internally.
    this.overlayRoot.style.zIndex = '1';

    this.mount.appendChild(this.contentRoot);
    this.mount.appendChild(this.overlayRoot);
  }

  /**
   * Render the centered placeholder card ({@link buildPlaceholderCard}) — a
   * live clock, the date, this screen's name and one plain-English line. Shown
   * whenever no design / playlist / livestream is assigned to the screen, and
   * (via `opts.subline`) whenever the player has to STOP trying to paint
   * something: the clock makes the screen read as intentionally on rather than
   * frozen or broken.
   *
   * `opts` lets a caller state WHICH non-playing state this is without
   * inventing a second visual — the playback watchdog's disarm path passes
   * "Content unavailable" so a wedged program reads as a known state.
   */
  renderPlaceholder(
    screen: Screen,
    opts: { subline?: string; detail?: string } = {},
  ): void {
    this.lastScreen = screen;
    this.clearPlaceholderClock();

    // Tear down any live design / playlist / layout renderer so the
    // placeholder wins the mount.
    if (this.designRenderer) {
      this.designRenderer.dispose();
      this.designRenderer = null;
    }
    if (this.playlistRunner) {
      this.playlistRunner.dispose();
      this.playlistRunner = null;
    }
    this.disposeVideoWall();
    // The livestream must be torn down here like every other renderer: the
    // innerHTML wipe below detaches its wrapper, and if livestreamHandle /
    // livestreamUrl stayed set, a later re-apply of the same (or rotated)
    // stream URL would take the in-place reconcile gate and skip/update()
    // into that detached DOM — 'Waiting for content…' on screen forever
    // while hls.js streams into the void.
    this.disposeLivestream();

    // Chrome layer: the shared placeholder card owns its own rem sizing,
    // `--player-chrome-*` colors and 1s clock interval. None of it is in
    // design-space coordinates.
    this.wipeContentRoot();
    const card = buildPlaceholderCard({
      screenName: screen.name,
      subline: opts.subline,
      detail: opts.detail,
    });
    this.placeholderCard = card;
    this.contentRoot.appendChild(card.el);
  }

  /** Stop the no-content placeholder clock interval. Idempotent. */
  private clearPlaceholderClock(): void {
    if (this.placeholderCard !== null) {
      this.placeholderCard.dispose();
      this.placeholderCard = null;
    }
  }

  /**
   * Clear the content root, taking the placeholder / gap card's clock
   * intervals down with it. EVERY `contentRoot.innerHTML = ''` goes through
   * here: wiping the root detaches those cards, and a detached card whose
   * handle we still held would leave a 1s interval running forever on a 24/7
   * screen (the `isConnected` self-cancel is the net, not the plan).
   */
  private wipeContentRoot(): void {
    this.clearContentGap();
    this.contentRoot.innerHTML = '';
  }

  /**
   * Mirror the socket-lifecycle offline state for the prefetch gate.
   *
   * Paints NOTHING: the served screen's offline indicator is the React
   * `StatusPill`. This used to also mount an absolutely-positioned OFFLINE
   * badge in the top-right of `overlayRoot` — the exact corner the StatusPill
   * occupies, driven by the exact same `offline` event — so an offline screen
   * carried two overlapping indicators. Only the flag survives; it gates the
   * PlaylistRunner / VideoWallRenderer next-item media prefetch so a
   * disconnected screen never burns its link warming upcoming media.
   */
  setOffline(isOffline: boolean): void {
    this.offline = isOffline;
  }

  /**
   * Show / hide the "this slot's asset is dead" backdrop (modes 18/19). The
   * PlaylistRunner calls this when the CURRENT item's primary asset fails to
   * load: the item layer paints nothing, so without a backdrop the screen
   * shows a hole for the rest of the item's dwell. The backdrop is the same
   * designed placeholder card the idle screen uses, at `z-index: 0` — every
   * playlist item layer sits at `z-index: 1`, so healthy content always covers
   * it completely and it is only ever seen through the hole.
   *
   * Idempotent: re-asserting the current state is a no-op, so a multi-
   * placement item reporting several failures never rebuilds the card.
   */
  setContentGap(active: boolean): void {
    if (!active) {
      this.clearContentGap();
      return;
    }
    if (this.contentGapEl) return;

    const host = document.createElement('div');
    host.dataset['scRole'] = 'content-gap';
    host.style.position = 'absolute';
    host.style.inset = '0';
    host.style.display = 'flex';
    host.style.alignItems = 'center';
    host.style.justifyContent = 'center';
    host.style.zIndex = '0';
    host.style.pointerEvents = 'none';
    host.style.background = 'var(--player-chrome-bg)';

    const card = buildPlaceholderCard({
      screenName: this.lastScreen?.name ?? '',
      subline: PLACEHOLDER_UNAVAILABLE,
    });
    host.appendChild(card.el);
    // Behind everything already mounted, so a live layer is never displaced.
    this.contentRoot.insertBefore(host, this.contentRoot.firstChild);
    this.contentGapEl = host;
    this.contentGapCard = card;
  }

  /** Tear down the asset-gap backdrop + its clock interval. Idempotent. */
  private clearContentGap(): void {
    if (this.contentGapCard) {
      this.contentGapCard.dispose();
      this.contentGapCard = null;
    }
    if (this.contentGapEl) {
      this.contentGapEl.parentNode?.removeChild(this.contentGapEl);
      this.contentGapEl = null;
    }
  }

  /**
   * Show a fullscreen overlay with the screen's name and id. Fades out after
   * `durationMs` (defaults to `IDENTIFY_OVERLAY_MS`). Calling while an overlay
   * is already visible resets the timer and refreshes the content.
   */
  showIdentifyOverlay(screen: Screen, durationMs: number = IDENTIFY_OVERLAY_MS): void {
    this.lastScreen = screen;
    this.clearIdentifyTimeout();
    if (this.identifyOverlay) {
      this.identifyOverlay.parentNode?.removeChild(this.identifyOverlay);
      this.identifyOverlay = null;
    }

    // Chrome layer: full-screen brand wash with rem-sized labels so the
    // screen name reads at a glance from across a room on any panel size.
    const overlay = document.createElement('div');
    overlay.dataset['scRole'] = 'identify-overlay';
    overlay.style.position = 'absolute';
    overlay.style.inset = '0';
    overlay.style.display = 'flex';
    overlay.style.flexDirection = 'column';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';
    overlay.style.background =
      'var(--player-chrome-identify-bg, rgba(38, 95, 224, 0.92))';
    overlay.style.color = 'var(--player-chrome-on-brand, #ffffff)';
    overlay.style.opacity = '0';
    overlay.style.pointerEvents = 'auto';

    const label = document.createElement('div');
    label.textContent = 'IDENTIFY';
    label.style.fontSize = '0.875rem';
    label.style.fontWeight = '600';
    label.style.letterSpacing = '0.2em';
    label.style.opacity = '0.8';
    label.style.marginBottom = '1rem';

    const name = document.createElement('div');
    name.textContent = screen.name;
    name.style.fontSize = '4rem';
    name.style.fontWeight = '700';
    name.style.letterSpacing = '-0.02em';
    name.style.marginBottom = '1rem';
    name.style.textAlign = 'center';

    const id = document.createElement('div');
    id.textContent = screen.id;
    id.style.fontSize = '1rem';
    id.style.opacity = '0.75';
    id.style.fontFamily =
      'var(--player-chrome-font-mono, "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace)';

    overlay.appendChild(label);
    overlay.appendChild(name);
    overlay.appendChild(id);
    this.overlayRoot.appendChild(overlay);
    this.identifyOverlay = overlay;

    void this.animations.fadeIn(overlay, 200);

    const ms = Math.max(0, durationMs);
    this.identifyTimeout = window.setTimeout(() => {
      this.identifyTimeout = null;
      if (!this.identifyOverlay || this.identifyOverlay !== overlay) return;
      void this.animations.fadeOut(overlay, 300).then(() => {
        if (this.identifyOverlay === overlay) {
          this.identifyOverlay = null;
        }
        overlay.parentNode?.removeChild(overlay);
      });
    }, ms);
  }

  /**
   * Toggle the holographic Vewport watermark in the bottom-left corner.
   * FREE-plan branding: layered over all content, non-interactive, and fixed
   * to `overlayRoot` so it survives every content swap. Idempotent — same
   * contract as `setOffline`: calling with the value already in effect is a
   * no-op.
   */
  showWatermark(show: boolean): void {
    if (show) {
      if (this.watermark) return;
      ContentRenderer.ensureWatermarkStyles();
      const mark = document.createElement('div');
      mark.dataset['scRole'] = 'free-watermark';
      mark.setAttribute('aria-hidden', 'true');
      mark.style.position = 'absolute';
      // Comfortable bottom-left padding that scales gently with the viewport.
      mark.style.left = 'clamp(0.75rem, 2.5vmin, 2rem)';
      mark.style.bottom = 'clamp(0.75rem, 2.5vmin, 2rem)';
      mark.style.display = 'flex';
      mark.style.alignItems = 'center';
      mark.style.gap = 'clamp(0.35rem, 1.2vmin, 0.75rem)';
      mark.style.opacity = '0.6';
      mark.style.pointerEvents = 'none';
      mark.style.userSelect = 'none';
      mark.style.filter =
        'drop-shadow(0 0 0.5rem rgba(56, 189, 248, 0.45)) drop-shadow(0 0 0.15rem rgba(38, 95, 224, 0.6))';
      // GPU-cheap shimmer on the whole mark's opacity (disabled under
      // prefers-reduced-motion via the injected stylesheet).
      mark.style.animation = 'sc-holo-shimmer 6s ease-in-out infinite';

      // The flat brand mark (rounded blue tile + white "V" knockout). Inline
      // SVG so we never depend on a bundler asset import. Sized with clamp so
      // it tracks the wordmark next to it and scales with the viewport.
      const markSize = 'clamp(1.5rem, 4.5vmin, 2.75rem)';
      const tile = document.createElement('div');
      tile.style.width = markSize;
      tile.style.height = markSize;
      tile.style.flex = '0 0 auto';
      tile.innerHTML = ContentRenderer.brandMarkSvg();

      const wordmark = document.createElement('span');
      wordmark.textContent = 'Vewport';
      wordmark.style.fontFamily =
        'var(--player-chrome-font-sans, Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif)';
      wordmark.style.fontWeight = '700';
      wordmark.style.fontSize = 'clamp(1.05rem, 3.2vmin, 1.9rem)';
      wordmark.style.letterSpacing = '-0.02em';
      wordmark.style.lineHeight = '1';
      // Iridescent cyan→blue sheen clipped to the glyphs, animated across the
      // background-position for a slow holographic sweep.
      wordmark.style.background =
        'linear-gradient(100deg, #a5f3fc 0%, #38bdf8 30%, #265fe0 55%, #818cf8 80%, #a5f3fc 100%)';
      wordmark.style.backgroundSize = '300% 100%';
      (wordmark.style as CSSStyleDeclaration & {
        webkitBackgroundClip?: string;
      }).webkitBackgroundClip = 'text';
      wordmark.style.backgroundClip = 'text';
      wordmark.style.color = 'transparent';
      (wordmark.style as CSSStyleDeclaration & {
        webkitTextFillColor?: string;
      }).webkitTextFillColor = 'transparent';
      wordmark.style.animation = 'sc-holo-sheen 6s linear infinite';

      mark.appendChild(tile);
      mark.appendChild(wordmark);
      this.overlayRoot.appendChild(mark);
      this.watermark = mark;
      return;
    }

    const mark = this.watermark;
    if (!mark) return;
    this.watermark = null;
    mark.parentNode?.removeChild(mark);
  }

  /**
   * Apply or clear the free-expired holding screen. When `lock` is non-null
   * the renderer STOPS playback (tears down every live renderer so no timer
   * keeps ticking and no media keeps fetching, exactly like the sleep arm)
   * and paints a fullscreen branded card with the lock's title + message.
   * Passing `null` removes the card; the caller (PlayerEngine) is responsible
   * for replaying the last content so normal playback resumes.
   *
   * Idempotent: re-applying a lock refreshes the card's copy in place rather
   * than tearing the overlay down and rebuilding it.
   */
  showHoldingScreen(lock: PlayerPlaybackLock | null): void {
    if (!lock) {
      if (this.holdingScreen) {
        this.holdingScreen.parentNode?.removeChild(this.holdingScreen);
        this.holdingScreen = null;
      }
      return;
    }

    // Locking: halt all playback. Tear down every live renderer and clear the
    // placeholder clock so nothing advances behind the card. We reuse the
    // same teardown as `blankToBlack` but skip painting the black fill — the
    // holding card (in overlayRoot, above contentRoot) covers the screen.
    this.haltPlayback();

    if (this.holdingScreen) {
      this.refreshHoldingScreen(this.holdingScreen, lock);
      return;
    }

    const overlay = document.createElement('div');
    overlay.dataset['scRole'] = 'playback-lock';
    overlay.style.position = 'absolute';
    overlay.style.inset = '0';
    overlay.style.display = 'flex';
    overlay.style.flexDirection = 'column';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';
    overlay.style.textAlign = 'center';
    overlay.style.padding = 'clamp(1.5rem, 6vmin, 4rem)';
    overlay.style.background = 'var(--player-chrome-bg, #09090b)';
    overlay.style.color = 'var(--player-chrome-fg, #fafafa)';
    overlay.style.fontFamily =
      'var(--player-chrome-font-sans, Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif)';
    // Sits above the content root; pointer-events stay enabled so nothing
    // behind it can be touched on an interactive screen.
    overlay.style.pointerEvents = 'auto';

    const tile = document.createElement('div');
    tile.dataset['scRole'] = 'playback-lock-mark';
    tile.style.width = 'clamp(3rem, 9vmin, 5.5rem)';
    tile.style.height = 'clamp(3rem, 9vmin, 5.5rem)';
    tile.style.marginBottom = 'clamp(1.25rem, 4vmin, 2.25rem)';
    tile.innerHTML = ContentRenderer.brandMarkSvg();

    const title = document.createElement('div');
    title.dataset['scRole'] = 'playback-lock-title';
    title.style.fontSize = 'clamp(1.75rem, 6vmin, 3.5rem)';
    title.style.fontWeight = '700';
    title.style.letterSpacing = '-0.02em';
    title.style.lineHeight = '1.1';
    title.style.maxWidth = '22ch';

    const message = document.createElement('div');
    message.dataset['scRole'] = 'playback-lock-message';
    message.style.fontSize = 'clamp(0.95rem, 2.6vmin, 1.35rem)';
    message.style.color = 'var(--player-chrome-fg-muted, #a1a1aa)';
    message.style.marginTop = 'clamp(0.75rem, 2.5vmin, 1.25rem)';
    message.style.maxWidth = '46ch';
    message.style.lineHeight = '1.5';

    const footer = document.createElement('div');
    footer.dataset['scRole'] = 'playback-lock-footer';
    footer.textContent = 'vewport.com';
    footer.style.position = 'absolute';
    footer.style.bottom = 'clamp(1rem, 4vmin, 2.5rem)';
    footer.style.fontSize = 'clamp(0.7rem, 1.8vmin, 0.95rem)';
    footer.style.fontWeight = '600';
    footer.style.letterSpacing = '0.08em';
    footer.style.color = 'var(--player-chrome-fg-faint, #7a7a83)';

    overlay.appendChild(tile);
    overlay.appendChild(title);
    overlay.appendChild(message);
    overlay.appendChild(footer);
    this.overlayRoot.appendChild(overlay);
    this.holdingScreen = overlay;
    this.refreshHoldingScreen(overlay, lock);
  }

  /** Whether the free-expired holding screen is currently mounted. */
  isPlaybackLocked(): boolean {
    return this.holdingScreen !== null;
  }

  /** Update the title / message copy of an existing holding card in place. */
  private refreshHoldingScreen(
    overlay: HTMLDivElement,
    lock: PlayerPlaybackLock,
  ): void {
    const title = overlay.querySelector<HTMLDivElement>(
      '[data-sc-role="playback-lock-title"]',
    );
    const message = overlay.querySelector<HTMLDivElement>(
      '[data-sc-role="playback-lock-message"]',
    );
    if (title) title.textContent = lock.title;
    if (message) message.textContent = lock.message;
  }

  /**
   * Tear down every live renderer and stop the placeholder clock so NOTHING
   * advances or fetches. Distinct from `blankToBlack` only in that it leaves
   * the painted state to the caller (the holding card covers the screen from
   * `overlayRoot`) — used by the playback-lock holding screen.
   */
  private haltPlayback(): void {
    this.clearPlaceholderClock();
    if (this.designRenderer) {
      this.designRenderer.dispose();
      this.designRenderer = null;
    }
    if (this.playlistRunner) {
      this.playlistRunner.dispose();
      this.playlistRunner = null;
    }
    this.disposeVideoWall();
    this.disposeLivestream();
    this.wipeContentRoot();
  }

  /**
   * Inline copy of the flat Vewport brand mark (`vewport-mark-flat.svg`):
   * rounded blue tile (#265fe0) + white "V" knockout. Returned as a string so
   * callers can drop it into an element's `innerHTML` without a bundler asset
   * import. Scales to its container via width/height:100%.
   */
  private static brandMarkSvg(): string {
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" ' +
      'width="100%" height="100%" role="img" aria-label="Vewport" ' +
      'style="display:block">' +
      '<rect width="48" height="48" rx="12" fill="#265fe0"/>' +
      '<path d="M14 17 24 33 34 17" fill="none" stroke="#ffffff" ' +
      'stroke-width="6.6" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>'
    );
  }

  /**
   * Inject the holographic shimmer keyframes ONCE per document. Guarded by a
   * marker id so repeated `showWatermark(true)` calls (across remounts) never
   * stack duplicate <style> nodes. The animations are disabled under
   * `prefers-reduced-motion: reduce`.
   */
  private static ensureWatermarkStyles(): void {
    if (typeof document === 'undefined') return;
    const id = 'sc-holo-watermark-styles';
    if (document.getElementById(id)) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent =
      '@keyframes sc-holo-sheen{' +
      '0%{background-position:0% 50%}' +
      '100%{background-position:300% 50%}}' +
      '@keyframes sc-holo-shimmer{' +
      '0%,100%{opacity:0.5}' +
      '50%{opacity:0.65}}' +
      '@media (prefers-reduced-motion: reduce){' +
      '[data-sc-role="free-watermark"],' +
      '[data-sc-role="free-watermark"] span{' +
      'animation:none !important}}';
    document.head.appendChild(style);
  }

  /**
   * Accept a resolved content payload and render it. Null design falls back
   * to the placeholder; non-null hands off to the `DesignRenderer` facade
   * which handles same-design updates vs. design swaps internally.
   */
  setContent(payload: ScreenContentPayload): void {
    const previousSnapshot = this.currentSnapshot;
    this.lastContent = payload;

    if (payload.kind === 'sleep') {
      // Schedule-driven screen sleep: tear down EVERY renderer so all
      // playback stops and all network/HLS fetching ceases, then paint
      // the content root solid black. No clock, no timers, no DOM churn
      // beyond the single black fill. When the schedule window ends the
      // server re-emits the underlying playlist/content and the matching
      // arm below rebuilds it from scratch — the resume path is identical
      // to any other content swap because we fully reset state here.
      this.blankToBlack();
      this.emitTransition(previousSnapshot, { kind: 'sleep' }, 'replaced');
      this.currentSnapshot = null;
      return;
    }

    if (payload.kind === 'videowall') {
      // A layout owns the whole content root — tear down the
      // single-design renderer, playlist runner and livestream.
      if (this.designRenderer) {
        this.designRenderer.dispose();
        this.designRenderer = null;
      }
      if (this.playlistRunner) {
        this.playlistRunner.dispose();
        this.playlistRunner = null;
      }
      this.disposeLivestream();

      if (!payload.videoWall || payload.videoWall.zones.length === 0) {
        this.disposeVideoWall();
        this.emitTransition(previousSnapshot, null, 'replaced');
        this.currentSnapshot = null;
        if (this.lastScreen) this.renderPlaceholder(this.lastScreen);
        else this.wipeContentRoot();
        return;
      }

      // The screen's physical resolution drives the layout-viewport
      // scale. It comes from the player config's `screen` object, which
      // ContentRenderer caches as `lastScreen` (set by renderPlaceholder
      // / identify); fall back to the live content-root size if the
      // screen record has not been seen yet.
      const resolution =
        this.lastScreen &&
        this.lastScreen.resolutionW > 0 &&
        this.lastScreen.resolutionH > 0
          ? {
              w: this.lastScreen.resolutionW,
              h: this.lastScreen.resolutionH,
            }
          : {
              w: this.contentRoot.clientWidth || 1920,
              h: this.contentRoot.clientHeight || 1080,
            };

      // Wipe the content root ONLY when a fresh VideoWallRenderer is about
      // to mount into it. A live wall renderer CACHES its root element
      // across applies (`this.root ?? this.buildRoot()`), so wiping here
      // would detach that root and a re-apply would rebuild every zone into
      // an off-DOM tree — a black wall on every wall re-apply (same
      // detached-DOM class as Sprint 4.4; hit by wall edits and by the
      // forced URL-rotation refresh, Sprint 4.3). apply() clears its own
      // root's children itself, so skipping the wipe drops nothing.
      if (!this.videoWallRenderer) {
        this.wipeContentRoot();
        this.videoWallRenderer = new VideoWallRenderer({
          mount: this.contentRoot,
          getClockOffsetMs: this.getClockOffsetMs,
          // Zone runners' next-item prefetch skips while the socket is offline.
          isOffline: (): boolean => this.offline,
        });
      }
      try {
        this.videoWallRenderer.apply(payload.videoWall, resolution);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.error(
          '[sc-player] VideoWallRenderer.apply failed: ' + err.message,
        );
        this.emitFailure('renderer', err);
      }
      this.emitTransition(previousSnapshot, { kind: 'videowall' }, 'replaced');
      this.currentSnapshot = this.buildSnapshot({
        designId: null,
        playlistId: null,
        playlistItemId: null,
      });
      return;
    }

    if (payload.kind === 'playlist') {
      // Dispose the single-design renderer / livestream / layout if any —
      // the playlist owns the content root now.
      if (this.designRenderer) {
        this.designRenderer.dispose();
        this.designRenderer = null;
      }
      this.disposeLivestream();
      this.disposeVideoWall();
      if (!payload.playlist || payload.playlist.items.length === 0) {
        if (this.playlistRunner) {
          this.playlistRunner.dispose();
          this.playlistRunner = null;
        }
        this.emitTransition(previousSnapshot, null, 'replaced');
        this.currentSnapshot = null;
        if (this.lastScreen) this.renderPlaceholder(this.lastScreen);
        else this.wipeContentRoot();
        return;
      }
      const existingRunner = this.playlistRunner;
      const freshPlaylistRunner = existingRunner === null;
      // Wipe the content root ONLY when a fresh runner is about to mount into
      // it (clearing whatever the previous arm left behind: placeholder card,
      // sleep fill, design DOM). When a runner already owns the root this is
      // a RECONCILE: apply() below keeps the currently-playing layer mounted
      // when its item survives the edit, and wiping first would DETACH that
      // layer — a black screen until the next advance (the pre-existing
      // detached-layer bug, Sprint 4.4). A live runner's mount contains only
      // its own playlist-item layers, so skipping the wipe leaves no foreign
      // DOM behind: every other content arm disposes (and nulls) the runner
      // before it paints anything else into the root.
      let runner: PlaylistRunner;
      if (existingRunner === null) {
        this.wipeContentRoot();
        runner = new PlaylistRunner({
          mount: this.contentRoot,
          // Epoch-grid advances read the live offset at every arm so the
          // boundary grid tracks the server clock, not the device clock.
          getClockOffsetMs: this.getClockOffsetMs,
          // Next-item media prefetch skips while the socket is offline.
          isOffline: (): boolean => this.offline,
          // Modes 18/19 — the on-screen slot's primary asset died. The runner
          // skips past it; this paints the designed placeholder behind the
          // slot so the hole reads as a known state, not a broken TV.
          onAssetGap: (gap: boolean): void => this.setContentGap(gap),
        });
        this.playlistRunner = runner;
      } else {
        runner = existingRunner;
      }
      // Global-clock sync: when the server stamps a shared epoch on the
      // playlist, seed a freshly-created runner to the deterministic
      // position(now) so every screen on this playlist is phase-aligned and a
      // late-joiner resumes at the current item + in-item offset instead of
      // restarting at item 0. Only a FRESH runner is seeded — reconciling an
      // already-playing runner must never jump the on-screen item.
      const syncEpochMs = payload.playlist.syncEpochMs;
      // The grid anchor, by contrast, is (re)bound on EVERY apply — fresh or
      // reconcile — so a playlist swap can never leave the runner arming
      // advances against the previous playlist's epoch.
      runner.setSyncEpoch(syncEpochMs ?? null);
      if (freshPlaylistRunner && syncEpochMs != null) {
        const serverNowMs = Date.now() + this.getClockOffsetMs();
        const position = playlistPositionAt(
          payload.playlist.items,
          syncEpochMs,
          serverNowMs,
        );
        if (position) {
          runner.setInitialIndex(position.index);
          runner.setInitialOffset(position.offsetMs);
        }
      }
      runner.apply(payload.playlist);
      this.emitTransition(previousSnapshot, { kind: 'playlist' }, 'replaced');
      this.currentSnapshot = this.buildSnapshot({
        designId: null,
        playlistId: payload.playlist.id ?? payload.playlistId ?? null,
        playlistItemId: null,
      });
      return;
    }

    if (payload.kind === 'livestream') {
      // In-place reconcile (Sprint 4.3 follow-up — livestream URL rotation).
      // A re-apply of the SAME stream — identical once the rotating presign /
      // capability params are normalized out — must not tear the player down
      // (a full restart every 6h in presign mode). Byte-identical URLs are a
      // pure skip; a rotated URL is patched into the live handle (same-
      // transport source swap, no wrapper churn). Either way the transition +
      // snapshot are emitted exactly like a mount — the design arm emits on
      // every reconcile apply too, so per-screen analytics rows keep their
      // shape. A withSound change, a genuinely different source, or a
      // declined update() falls through to the full dispose+re-mount below.
      //
      // Detached-wrapper net (the livestream sibling of VideoWallRenderer's
      // tryReconcile root check): reconcile in place ONLY while the mounted
      // wrapper is still inside the content root. If any teardown wiped the
      // root out from under a live handle, a pure-skip / update() here would
      // run against off-DOM nodes — black screen while the snapshot claims
      // the stream is playing. Unlike the wall renderer we must NOT re-append
      // the detached wrapper (stale foreign DOM, e.g. the placeholder card,
      // would remain in the root); falling through to the full dispose +
      // re-mount below is the correct self-heal — it wipes the root and
      // mounts fresh.
      if (
        this.livestreamHandle !== null &&
        this.livestreamUrl !== null &&
        this.contentRoot.contains(this.livestreamHandle.el) &&
        typeof payload.url === 'string' &&
        payload.url.length > 0 &&
        (payload.withSound ?? false) === this.livestreamWithSound &&
        normalizeUrlForSignature(payload.url) ===
          normalizeUrlForSignature(this.livestreamUrl)
      ) {
        let reconciled = true;
        if (payload.url !== this.livestreamUrl) {
          reconciled = false;
          try {
            reconciled = this.livestreamHandle.update(payload.url);
          } catch (error: unknown) {
            const err =
              error instanceof Error ? error : new Error(String(error));
            logger.error(
              '[sc-player] livestream in-place update failed: ' + err.message,
            );
            reconciled = false;
          }
          if (reconciled) {
            this.livestreamUrl = payload.url;
            logger.info(
              '[sc-player] livestream URL rotation patched in place',
            );
          }
        }
        if (reconciled) {
          this.emitTransition(
            previousSnapshot,
            { kind: 'livestream' },
            'replaced',
          );
          this.currentSnapshot = this.buildSnapshot({
            designId: null,
            playlistId: null,
            playlistItemId: null,
          });
          return;
        }
        // update() declined (transport flip / disposed race) — fall through
        // to the full re-mount below, which is always safe.
      }

      // A livestream owns the whole screen — tear down design, playlist
      // and layout.
      if (this.designRenderer) {
        this.designRenderer.dispose();
        this.designRenderer = null;
      }
      if (this.playlistRunner) {
        this.playlistRunner.dispose();
        this.playlistRunner = null;
      }
      this.disposeVideoWall();
      this.disposeLivestream();
      if (!payload.url) {
        this.emitTransition(previousSnapshot, null, 'replaced');
        this.currentSnapshot = null;
        if (this.lastScreen) this.renderPlaceholder(this.lastScreen);
        else this.wipeContentRoot();
        return;
      }
      this.wipeContentRoot();
      try {
        this.livestreamHandle = renderLivestreamToDOM(
          payload.url,
          this.contentRoot,
          // Emergency media takeovers may request sound; normal signage
          // livestreams omit `withSound` and stay muted.
          { withSound: payload.withSound ?? false },
        );
        this.livestreamUrl = payload.url;
        this.livestreamWithSound = payload.withSound ?? false;
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.error('[sc-player] livestream render failed: ' + err.message);
        this.emitFailure('renderer', err);
      }
      this.emitTransition(previousSnapshot, { kind: 'livestream' }, 'replaced');
      this.currentSnapshot = this.buildSnapshot({
        designId: null,
        playlistId: null,
        playlistItemId: null,
      });
      return;
    }

    // Forward-compat: any kind not handled by an explicit arm above
    // (the union may grow before this player is updated) blanks to black
    // rather than crashing or rendering stale content.
    if (payload.kind !== 'design') {
      this.blankToBlack();
      this.emitTransition(previousSnapshot, null, 'replaced');
      this.currentSnapshot = null;
      return;
    }

    // kind === 'design'
    if (this.playlistRunner) {
      this.playlistRunner.dispose();
      this.playlistRunner = null;
    }
    this.disposeVideoWall();
    this.disposeLivestream();

    if (!payload.design || !payload.designId) {
      this.emitTransition(previousSnapshot, null, 'replaced');
      this.currentSnapshot = null;
      if (this.lastScreen) {
        this.renderPlaceholder(this.lastScreen);
      } else {
        if (this.designRenderer) {
          this.designRenderer.dispose();
          this.designRenderer = null;
        }
        this.wipeContentRoot();
      }
      return;
    }

    // Wipe the content root ONLY when a fresh DesignRenderer is about to
    // mount into it (clearing placeholder/sleep DOM left by a previous arm).
    // When a DesignRenderer already owns the root, wiping would DETACH its
    // live `.sc-viewport`: a same-design apply() patches in place via
    // handle.update(), which would then update an off-DOM tree — a black
    // screen (the design-arm sibling of the Sprint 4.4 playlist
    // detached-layer bug, hit by every forced URL-rotation refresh in
    // presign mode, Sprint 4.3). Skipping the wipe leaves no foreign DOM
    // behind: while a DesignRenderer is live the root holds only its
    // viewport (every other arm disposes the renderer — which clears the
    // mount — before painting), and a design SWAP clears the root itself
    // inside DesignRenderer.swap() after the exit animation plays.
    if (!this.designRenderer) {
      this.wipeContentRoot();
      this.designRenderer = new DesignRenderer({
        mount: this.contentRoot,
        // Forward asset-decode + render-pass failures up to the engine's
        // diagnostics reporter.
        onFailure: (kind, error) => this.emitFailure(kind, error),
      });
    }
    void this.designRenderer.apply(payload).catch((error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('[sc-player] DesignRenderer.apply failed: ' + err.message);
      // A rejected apply() means the design render pass dropped — report it.
      this.emitFailure('renderer', err);
    });

    this.emitTransition(previousSnapshot, { kind: 'design' }, 'replaced');
    this.currentSnapshot = this.buildSnapshot({
      designId: payload.designId,
      playlistId: null,
      playlistItemId: null,
    });
  }

  /**
   * Force-emit a transition for the currently-rendered content with an
   * explicit `endedReason`. Used by the engine on socket-disconnect
   * (`screen_offline`) and on renderer errors (`error`).
   */
  emitCurrentEnded(reason: PlayEventEndedReason): void {
    if (!this.currentSnapshot) return;
    this.emitTransition(this.currentSnapshot, null, reason);
    this.currentSnapshot = null;
  }

  private buildSnapshot(fields: {
    designId: string | null;
    playlistId: string | null;
    playlistItemId: string | null;
  }): ContentTransitionSnapshot | null {
    if (!this.screenId) return null;
    return {
      screenId: this.screenId,
      designId: fields.designId,
      playlistId: fields.playlistId,
      playlistItemId: fields.playlistItemId,
      startedAtMs: Date.now(),
    };
  }

  /**
   * Tear down every live renderer and paint the content root solid black.
   * Used by the `sleep` arm (and the unknown-kind fallback) so the display
   * blanks with no clock, no timers and no network churn. Idempotent and
   * leak-free: every renderer dispose() is called and nulled, the
   * placeholder clock interval is cleared, and the only DOM left behind is
   * one static black fill node.
   */
  private blankToBlack(): void {
    this.clearPlaceholderClock();
    if (this.designRenderer) {
      this.designRenderer.dispose();
      this.designRenderer = null;
    }
    if (this.playlistRunner) {
      this.playlistRunner.dispose();
      this.playlistRunner = null;
    }
    this.disposeVideoWall();
    this.disposeLivestream();

    this.wipeContentRoot();
    const fill = document.createElement('div');
    fill.dataset['scRole'] = 'sleep-black';
    fill.style.position = 'absolute';
    fill.style.inset = '0';
    // Deliberate literal — a sleeping screen must blank to TRUE black to
    // save the panel / read as off, not to a themeable chrome surface.
    // Intentionally NOT a `--player-chrome-*` token: this is a display
    // state, not part of the chrome palette.
    fill.style.background = '#000000';
    this.contentRoot.appendChild(fill);
  }

  private emitTransition(
    prev: ContentTransitionSnapshot | null,
    next: { kind: 'design' | 'playlist' | 'livestream' | 'videowall' | 'sleep' } | null,
    reason: PlayEventEndedReason,
  ): void {
    if (!this.onContentChanged) return;
    try {
      this.onContentChanged(prev, next, reason);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] content-transition listener threw: ' + err.message);
    }
  }

  /**
   * Route a recoverable render failure to the optional listener. Defensive:
   * a throwing listener must never break the render path.
   */
  private emitFailure(kind: 'asset' | 'renderer', error: unknown): void {
    if (!this.onFailure) return;
    try {
      this.onFailure(kind, error);
    } catch (listenerError: unknown) {
      const err =
        listenerError instanceof Error
          ? listenerError
          : new Error(String(listenerError));
      logger.warn('[sc-player] content failure listener threw: ' + err.message);
    }
  }

  /**
   * Returns the last content payload passed to `setContent`. Provided so tests
   * and future renderer integrations can inspect what the engine resolved.
   */
  getLastContent(): ScreenContentPayload | null {
    return this.lastContent;
  }

  /**
   * Phase B (snapshot pipeline) — expose the DOM root the snapshot
   * capturer should rasterize. Always the same element across content
   * swaps; the capturer reads it on each tick rather than caching.
   */
  getContentRoot(): HTMLDivElement {
    return this.contentRoot;
  }

  /**
   * Phase B — the current content kind, or null when nothing is playing.
   * The capturer uses this to decide between rasterizing (design /
   * playlist / layout), emitting the iframe sentinel, or skipping
   * (livestream — server-side ffmpeg handles those in Phase C).
   */
  getCurrentKind(): 'design' | 'playlist' | 'livestream' | 'videowall' | 'sleep' | null {
    return this.lastContent?.kind ?? null;
  }

  /**
   * Forward a `videowall:tick` to the active video-wall renderer for
   * camera-model clock sync. A no-op when no video wall is currently
   * mounted (the active content is a design / playlist / livestream, or the
   * wall opted out of sync). Never throws — the renderer swallows its own
   * per-region failures.
   */
  applyVideoWallTick(tick: VideoWallTick): void {
    if (!this.videoWallRenderer) return;
    this.videoWallRenderer.applyTick(tick);
  }

  /**
   * Re-seed a mounted video wall's zones to the shared-clock position. Called
   * once the first real heartbeat clock-offset lands, because the wall's
   * initial mount used an offset of 0 (no ack yet) and may have started its
   * zones mis-phased. No-op when no wall is mounted or it isn't clock-synced.
   */
  reseedVideoWall(): void {
    this.videoWallRenderer?.reseed();
  }

  /**
   * Forward a filtered clock-offset update to a mounted top-level playlist
   * runner so it can re-align to the shared epoch grid when the offset
   * jumped past tolerance (Sprint 2.2). The runner applies the video wall's
   * ignore/ride bands internally, so calling this on EVERY offset update is
   * safe — a stable clock is a no-op. Wall zone runners are NOT routed here:
   * they are corrected by `videowall:tick` + the one-shot reseed above.
   */
  realignPlaylistClock(): void {
    this.playlistRunner?.onClockOffsetChanged();
  }

  /**
   * Playback-watchdog surface (Sprint 4.1): the TOP-LEVEL playlist runner's
   * playhead, or null when no top-level playlist is mounted (design /
   * livestream / video wall / sleep / placeholder). Deliberately excludes
   * video-wall ZONE runners: walls carry their own drift correction
   * (`videowall:tick` + the one-shot reseed), and a single zone's stall must
   * not reload the whole device.
   */
  getPlaylistPlayhead(): PlaylistPlayheadSnapshot | null {
    return this.playlistRunner?.getPlayheadSnapshot() ?? null;
  }

  /**
   * Tear down all DOM the renderer created and kill every outstanding tween.
   * Safe to call multiple times.
   */
  unmount(): void {
    this.clearIdentifyTimeout();
    this.clearPlaceholderClock();
    this.clearContentGap();
    this.animations.killAll();
    if (this.designRenderer) {
      this.designRenderer.dispose();
      this.designRenderer = null;
    }
    if (this.playlistRunner) {
      this.playlistRunner.dispose();
      this.playlistRunner = null;
    }
    this.disposeVideoWall();
    this.disposeLivestream();
    if (this.identifyOverlay) {
      this.identifyOverlay.parentNode?.removeChild(this.identifyOverlay);
      this.identifyOverlay = null;
    }
    if (this.watermark) {
      this.watermark.parentNode?.removeChild(this.watermark);
      this.watermark = null;
    }
    if (this.holdingScreen) {
      this.holdingScreen.parentNode?.removeChild(this.holdingScreen);
      this.holdingScreen = null;
    }
    if (this.contentRoot.parentNode) {
      this.contentRoot.parentNode.removeChild(this.contentRoot);
    }
    if (this.overlayRoot.parentNode) {
      this.overlayRoot.parentNode.removeChild(this.overlayRoot);
    }
  }

  private clearIdentifyTimeout(): void {
    if (this.identifyTimeout !== null) {
      window.clearTimeout(this.identifyTimeout);
      this.identifyTimeout = null;
    }
  }

  /** Tear down the active livestream (hls.js / iframe) if any. Idempotent. */
  private disposeLivestream(): void {
    if (this.livestreamHandle) {
      try {
        this.livestreamHandle.dispose();
      } catch {
        // best-effort teardown
      }
      this.livestreamHandle = null;
    }
    this.livestreamUrl = null;
    this.livestreamWithSound = false;
  }

  /** Tear down the active layout renderer (per-zone runners) if any. Idempotent. */
  private disposeVideoWall(): void {
    if (this.videoWallRenderer) {
      try {
        this.videoWallRenderer.dispose();
      } catch {
        // best-effort teardown
      }
      this.videoWallRenderer = null;
    }
  }
}
