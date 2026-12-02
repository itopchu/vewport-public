import type { ResolvedComposition } from '@vewport/shared-types';
import {
  renderCompositionToDOM,
  type CompositionRenderHandle,
  type CompositionScreenResolution as SharedCompositionScreenResolution,
  type RendererLogger,
  type RenderOptions,
} from '@vewport/renderer';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { env } from '../utils/env';
import { getEffectiveScreenSlug, getStoredToken } from '../utils/storage';
import { logger } from '../utils/logger';

/**
 * The physical pixel resolution of the screen the composition paints onto.
 * Re-exported from the shared renderer so existing player imports
 * (`import { CompositionScreenResolution } from './CompositionRenderer'`)
 * keep resolving unchanged after the renderer moved into `@vewport/renderer`.
 */
export type CompositionScreenResolution = SharedCompositionScreenResolution;

export interface CompositionRendererOptions {
  mount: HTMLElement;
  /** Optional per-design render-option provider, forwarded to each design placement. */
  getRenderOptions?: () => Partial<RenderOptions>;
  /**
   * PLAYLIST ADVANCE CONDITIONS: force every VIDEO placement to NOT loop so
   * each plays end-to-end and fires `ended`. Set by the runner for an item in
   * onEnd / replays / maxTimeOrReplays mode; omitted keeps today's looping.
   */
  forceNoLoop?: boolean;
  /**
   * Invoked the FIRST time any media placement fires `ended` (only when
   * forceNoLoop is on). The runner advances / counts replays from this.
   */
  onItemMediaEnded?: () => void;
  /**
   * Invoked when a placement's asset fails to load/decode (dead image URL,
   * undecodable video, asset error inside a placed design). The PlaylistRunner
   * uses it to skip an invisible slot instead of holding it for the item's
   * whole dwell. Optional — omitting it keeps the previous behaviour.
   */
  onAssetError?: (placementId: string, error: unknown) => void;
}

/**
 * Default widget render options for a design placement: a Bearer screen
 * token + the widgets API base URL, so weather / RSS widgets inside a placed
 * design fetch tenant-scoped data. Player-only — it reads the kiosk's stored
 * screen token and env, which is exactly why the composition renderer takes
 * this as an injected option rather than importing it.
 */
function widgetRenderOptions(): {
  getAuthHeaders: () => Record<string, string>;
  widgetsApiBaseUrl: string;
} {
  return {
    getAuthHeaders: (): Record<string, string> => {
      const token = getStoredToken();
      if (!token) return {};
      const headers: Record<string, string> = {
        Authorization: 'Bearer ' + token,
      };
      // Bind the screen token to its CLAIMED screen (X-Screen-Slug), exactly
      // like the config/heartbeat calls in utils/api.ts, so the player-scoped
      // widget-data route's ScreenTokenGuard runs its slug binding instead of
      // the warn-logged token-only fallback.
      const slug = getEffectiveScreenSlug();
      if (slug) headers[SCREEN_SLUG_HEADER] = slug;
      return headers;
    },
    // Player widgets are served by the SCREEN-token-scoped route group
    // (`/v1/player/widgets/data/*`, ScreenTokenGuard — SECURITY.md I-35), NOT
    // the user-JWT `/v1/widgets/data/*` which 401s a device token. The renderer
    // appends `/widgets/data/<kind>` to this base; the dashboard keeps `/v1`.
    widgetsApiBaseUrl: env.apiUrl + '/player',
  };
}

/**
 * Thin player adapter over the shared `renderCompositionToDOM`. The full
 * composition-render implementation now lives in `@vewport/renderer` and is
 * shared with the dashboard preview; this class preserves the exact public
 * API the player's PlaylistRunner / VideoWallRenderer depend on
 * (`new CompositionRenderer({mount, getRenderOptions, forceNoLoop,
 * onItemMediaEnded})` then `apply` / `replayMedia` / `getPlacementCount` /
 * `dispose`) and wires in the player's screen-token widget auth + leveled
 * logger. The composition isn't known at construction, so the underlying
 * shared handle is created lazily on the first `apply`.
 */
export class CompositionRenderer {
  private readonly mount: HTMLElement;
  private readonly getRenderOptions: () => Partial<RenderOptions>;
  private readonly forceNoLoop: boolean;
  private readonly onItemMediaEnded: (() => void) | null;
  private readonly onAssetError:
    | ((placementId: string, error: unknown) => void)
    | null;
  private handle: CompositionRenderHandle | null = null;
  private disposed = false;

  constructor(options: CompositionRendererOptions) {
    this.mount = options.mount;
    this.getRenderOptions =
      options.getRenderOptions ?? ((): Partial<RenderOptions> => ({}));
    this.forceNoLoop = options.forceNoLoop === true;
    this.onItemMediaEnded = options.onItemMediaEnded ?? null;
    this.onAssetError = options.onAssetError ?? null;
  }

  /** Mount (or re-mount) the resolved composition, scaled to the screen. */
  apply(
    composition: ResolvedComposition,
    screenResolution: CompositionScreenResolution,
  ): void {
    if (this.disposed) return;
    if (!this.handle) {
      this.handle = renderCompositionToDOM(
        composition,
        this.mount,
        screenResolution,
        {
          // Merge order preserves the previous behaviour: widget auth defaults
          // first, then any caller render-option overrides win.
          getDesignRenderOptions: (): Partial<RenderOptions> => ({
            ...widgetRenderOptions(),
            ...this.getRenderOptions(),
          }),
          log: logger as RendererLogger,
          forceNoLoop: this.forceNoLoop,
          onItemMediaEnded: this.onItemMediaEnded ?? undefined,
          onAssetError: this.onAssetError ?? undefined,
          // Live screens play the composition's background audio bed.
          mountAudio: true,
        },
      );
      return;
    }
    this.handle.apply(composition, screenResolution);
  }

  /** PLAYLIST ADVANCE CONDITIONS: restart every video placement (replays). */
  replayMedia(): void {
    if (this.disposed) return;
    this.handle?.replayMedia();
  }

  /** Test-only: number of mounted placements. */
  getPlacementCount(): number {
    return this.handle?.getPlacementCount() ?? 0;
  }

  /** Tear down the underlying renderer + its DOM. Idempotent. */
  dispose(): void {
    this.disposed = true;
    if (this.handle) {
      this.handle.dispose();
      this.handle = null;
    }
  }
}
