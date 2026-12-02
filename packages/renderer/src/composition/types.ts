import type { RenderOptions } from '../types';

/**
 * The physical pixel box a composition's canvas is scaled into. The renderer
 * maps composition-canvas coords to this box (scaleX = width / canvasW,
 * scaleY = height / canvasH), so a composition whose aspect differs from the
 * box fills it exactly. The player passes the screen/zone rectangle; the
 * dashboard preview passes the composition's own canvas size so the whole
 * composition letterboxes into the 16:9 preview frame.
 */
export interface CompositionScreenResolution {
  width: number;
  height: number;
}

/**
 * Minimal leveled logger the composition renderer writes to. The player passes
 * its gated logger (debug/info suppressed in prod, warn/error → Sentry); the
 * dashboard can omit it (defaults to {@link noopLogger}). Kept tiny so neither
 * app drags the other's logging/env into its bundle.
 */
export interface RendererLogger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/**
 * Default logger when a consumer injects none: debug/info are dropped (a 24/7
 * screen must never accumulate console buffer), warn/error reach the console.
 */
export const noopLogger: RendererLogger = {
  debug: (): void => {},
  info: (): void => {},
  warn: (...args: unknown[]): void => {
    // eslint-disable-next-line no-console
    console.warn(...args);
  },
  error: (...args: unknown[]): void => {
    // eslint-disable-next-line no-console
    console.error(...args);
  },
};

/**
 * Options for {@link renderCompositionToDOM}. Everything is optional so the
 * simplest call — `renderCompositionToDOM(composition, mount, screen)` — works
 * for a silent, unauthenticated preview.
 */
export interface CompositionRenderOptions {
  /**
   * Per-DESIGN-placement render options, forwarded to `renderDesignToDOM`.
   * Carries the widget auth-header provider + widgets API base URL so weather
   * / RSS widgets INSIDE a placed design fetch tenant-scoped data. The player
   * builds this from its screen token + kiosk env; the dashboard builds it from
   * the active session (Bearer + X-Org-Id) like DesignAnimatedLayer does.
   * `fitMode: 'contain'` is applied by the renderer regardless; anything here
   * is merged on top.
   */
  getDesignRenderOptions?: () => Partial<RenderOptions>;
  /** Leveled logger; defaults to {@link noopLogger}. */
  log?: RendererLogger;
  /**
   * PLAYLIST ADVANCE CONDITIONS: force every VIDEO placement to NOT loop so
   * each plays end-to-end and fires `ended`. Set by the player runner for an
   * item in onEnd / replays / maxTimeOrReplays mode; omitted keeps looping.
   */
  forceNoLoop?: boolean;
  /**
   * Invoked the FIRST time any media placement fires `ended` (only when
   * forceNoLoop is on). The player runner advances / counts replays from this.
   */
  onItemMediaEnded?: () => void;
  /**
   * Invoked when a placement's ASSET fails to load/decode — a 404'd or expired
   * image URL, a video whose source errors, an asset error inside a placed
   * design. Purely additive and OPTIONAL: omitting it preserves the previous
   * behaviour exactly (the failure is logged and the placement paints nothing),
   * which is what the dashboard preview and the recorder want.
   *
   * The player's PlaylistRunner uses it to stop showing an empty slot for the
   * full item duration: a dead asset on the CURRENT item advances the playlist
   * immediately and paints the designed placeholder behind the slot. Never
   * throws into the render path — the renderer wraps every invocation.
   */
  onAssetError?: (placementId: string, error: unknown) => void;
  /**
   * Mount the composition's background-audio bed (hidden looped `<audio>`).
   * Defaults to true (player behaviour). The dashboard preview passes false so
   * editing a playlist never surprises the operator with sound.
   */
  mountAudio?: boolean;
}

/**
 * Live handle over a mounted composition. Mirrors the player's former
 * CompositionRenderer public surface so the player adapter is a thin pass-through.
 */
export interface CompositionRenderHandle {
  /** Re-mount the given composition (a program cut); rebuilds placement DOM. */
  apply(
    composition: import('@vewport/shared-types').ResolvedComposition,
    screenResolution: CompositionScreenResolution,
  ): void;
  /** Restart every video placement for another end-to-end pass (replays). */
  replayMedia(): void;
  /** Number of currently-mounted placements (test/introspection). */
  getPlacementCount(): number;
  /** Tear down every per-placement renderer + the audio bed + the DOM. */
  dispose(): void;
}
