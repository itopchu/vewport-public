import {
  AnimationCategory,
  type DesignAnimations,
  type DesignContentPayload,
  type DesignData,
} from '@vewport/shared-types';
import { playEmphasisLoop } from '@vewport/animation-engine';
import {
  ensureFontsReady,
  renderDesignToDOM,
  type RenderHandle,
} from '@vewport/renderer';
import { AnimationRunner } from './AnimationRunner';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { env } from '../utils/env';
import { getEffectiveScreenSlug, getStoredToken } from '../utils/storage';
import { logger } from '../utils/logger';

function widgetRenderOptions(): {
  getAuthHeaders: () => Record<string, string>;
  widgetsApiBaseUrl: string;
} {
  return {
    getAuthHeaders: (): Record<string, string> => {
      const token = getStoredToken();
      if (!token) return {};
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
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
 * Thin facade over `@vewport/renderer` that owns a single `RenderHandle`
 * and decides between in-place update vs. full swap based on the incoming
 * `ScreenContentPayload`.
 *
 * Mount contract:
 *   - `mount` is a stable DOM node owned by the ContentRenderer.
 *   - This class creates exactly one `.sc-viewport > .sc-stage` subtree.
 *   - When the payload changes design, it plays the outgoing design's
 *     EXIT animations, crossfades stages, then plays the new design's
 *     ENTRANCE animations.
 *
 * Emphasis execution is intentionally NOT wired here — Session 5.0
 * Phase 5 (Track D) defers looping emphasis playback to 5.5. Designers
 * can still author emphasis specs and they round-trip through storage.
 */
/**
 * Notified when the renderer hits a recoverable failure. `kind` lets the
 * engine route the failure to the right diagnostics bucket:
 *   - `asset`    — a media asset failed to load/decode.
 *   - `renderer` — a render pass (mount/swap/animation) threw.
 */
export type DesignRendererFailureListener = (
  kind: 'asset' | 'renderer',
  error: unknown,
) => void;

export interface DesignRendererOptions {
  mount: HTMLElement;
  /** Invoked on asset-load and render-pass failures. Optional. */
  onFailure?: DesignRendererFailureListener;
}

export class DesignRenderer {
  private readonly mount: HTMLElement;
  private readonly animations: AnimationRunner;
  private readonly onFailure: DesignRendererFailureListener | null;
  private handle: RenderHandle | null = null;
  private currentDesignId: string | null = null;
  /**
   * We hold onto the design's animation map when we mount it so that
   * when we later swap it out we can play its EXIT presets before the
   * stage is disposed. A single `DesignAnimations` snapshot is enough —
   * the renderer treats design updates as full re-mounts.
   */
  private currentAnimations: DesignAnimations | null = null;
  /**
   * Owns cancellation for the currently-mounted design's emphasis
   * loops. Aborting this cancels every per-element loop scheduled by
   * `playEmphasisLoop` before the next exit plays.
   */
  private emphasisAbort: AbortController | null = null;
  /**
   * Re-entrancy guard. `setContent` fire-and-forgets `apply()`, but a
   * single `swap()` awaits ~650ms of EXIT/fade/ENTRANCE animation. On a
   * live screen, socket `content:updated` bursts (and the `config:updated`
   * resync that often trails them) call `apply()` again mid-swap. Without
   * a guard the stale continuation plays ENTRANCE/EMPHASIS on a stage a
   * newer swap already disposed, and clobbers `emphasisAbort` so the new
   * design's emphasis loop can never be cancelled — an orphaned GSAP loop
   * leaking on a 24/7 screen, plus interleaved double-mounts.
   *
   * `applyTail` serializes runs (no two `renderDesignToDOM` interleave
   * into `mount`); `applyGeneration` lets a superseded run bail at the
   * next checkpoint so rapid updates collapse to the latest.
   */
  private applyGeneration = 0;
  private applyTail: Promise<void> = Promise.resolve();

  constructor(options: DesignRendererOptions) {
    this.mount = options.mount;
    this.animations = new AnimationRunner();
    this.onFailure = options.onFailure ?? null;
  }

  /**
   * Route a recoverable failure to the optional listener. Defensive: the
   * listener must never break a render pass, so a throwing listener is
   * caught and logged.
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
      logger.warn('[sc-player] DesignRenderer failure listener threw: ' + err.message);
    }
  }

  /**
   * Apply a content payload. Same-design updates reconcile in place
   * (zero flicker); a design swap fades out, disposes, and fades in
   * the new stage.
   */
  async apply(payload: DesignContentPayload): Promise<void> {
    const gen = ++this.applyGeneration;
    // Chain onto the tail so swaps run strictly one at a time; the tail
    // never rejects (errors surface on the returned promise instead) so
    // one failed swap can't wedge the queue.
    const run = this.applyTail.then(() => this.runApply(payload, gen));
    this.applyTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async runApply(
    payload: DesignContentPayload,
    gen: number,
  ): Promise<void> {
    // A newer apply() was requested while this one waited in the queue —
    // its work supersedes ours entirely, so don't even start.
    if (gen !== this.applyGeneration) return;

    const incomingDesignId = payload.designId;
    const incomingDesign = payload.design;

    if (incomingDesign === null || incomingDesignId === null) {
      await this.teardown();
      return;
    }

    if (this.handle && this.currentDesignId === incomingDesignId) {
      // Same design: patch in place. No animations — entrance already
      // played on first mount, and running it again on every tweak
      // would be jarring. Video/image continuity is preserved.
      this.handle.update(incomingDesign);
      return;
    }

    await this.swap(incomingDesignId, incomingDesign, gen);
  }

  /**
   * Whether the renderer currently has a design mounted.
   */
  hasDesign(): boolean {
    return this.handle !== null;
  }

  /**
   * Tear down the renderer and release all DOM + media resources.
   * Safe to call multiple times.
   */
  dispose(): void {
    // Invalidate any in-flight swap so its next checkpoint bails instead
    // of mounting/animating into a torn-down mount, and reset the queue.
    this.applyGeneration += 1;
    this.applyTail = Promise.resolve();
    this.cancelEmphasis();
    this.animations.killAll();
    if (this.handle) {
      this.handle.dispose();
      this.handle = null;
    }
    this.currentDesignId = null;
    this.currentAnimations = null;
    this.mount.innerHTML = '';
  }

  private cancelEmphasis(): void {
    if (this.emphasisAbort) {
      this.emphasisAbort.abort();
      this.emphasisAbort = null;
    }
  }

  /**
   * Dispose the mounted handle and reset to an empty mount. Used when a
   * swap is superseded mid-flight so the next queued run always starts
   * from a clean slate (no half-animated stage, no in-place update onto
   * a stage left mid-EXIT).
   */
  private clearMount(): void {
    if (this.handle) {
      this.handle.dispose();
      this.handle = null;
    }
    this.currentDesignId = null;
    this.currentAnimations = null;
    this.mount.innerHTML = '';
  }

  // ---------------- Private ----------------

  private async swap(
    designId: string,
    design: DesignData,
    gen: number,
  ): Promise<void> {
    if (this.handle) {
      const prevStage = this.handle.stage;
      // Cancel any emphasis loops before the exit plays — otherwise a
      // looping transform would fight the exit's outgoing keyframes.
      this.cancelEmphasis();
      // Play the outgoing design's EXIT animations first so elements
      // can slide/fade out of their painted positions. Fall back to a
      // simple stage fadeOut if there were no EXIT presets authored.
      const hasExit = hasAnyCategory(this.currentAnimations, AnimationCategory.EXIT);
      if (hasExit) {
        try {
          await this.animations.playDesign(
            prevStage,
            this.currentAnimations,
            AnimationCategory.EXIT,
          );
        } catch (error: unknown) {
          const err = error instanceof Error ? error : new Error(String(error));
          logger.warn('[sc-player] EXIT animation failed before swap: ' + err.message);
        }
      }
      // Superseded mid-EXIT: tear down to a clean slate and bail so the
      // newer queued run mounts fresh (never .update()s onto a stage
      // left mid-EXIT with emphasis already cancelled).
      if (gen !== this.applyGeneration) {
        this.clearMount();
        return;
      }
      try {
        await this.animations.fadeOut(prevStage, 200);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] fadeOut failed before swap: ' + err.message);
      }
      if (gen !== this.applyGeneration) {
        this.clearMount();
        return;
      }
      this.handle.dispose();
      this.handle = null;
    }

    // Gate the FIRST design text paint on the designer-content web fonts
    // (Noto Sans / Noto Sans Arabic / …) being loaded, so the player paints
    // with the same glyphs the designer canvas showed — no tofu / FOUT glyph
    // swap on a 24/7 screen. Memoised + timeout-bounded in the renderer, so
    // subsequent swaps don't block and a briefly-offline kiosk still renders
    // (with system fallback) after the timeout rather than hanging.
    try {
      await ensureFontsReady();
    } catch (error: unknown) {
      // ensureFontsReady never rejects, but be defensive — a font wait must
      // never break a render pass.
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] ensureFontsReady threw before swap: ' + err.message);
    }
    // A newer design was requested while we awaited fonts — bail to a clean
    // slate so the queued run mounts the latest design fresh.
    if (gen !== this.applyGeneration) {
      this.clearMount();
      return;
    }

    // Fresh host: renderDesignToDOM owns everything under `mount`.
    this.mount.innerHTML = '';
    const handle = renderDesignToDOM(design, this.mount, {
      fitMode: 'contain',
      onAssetError: (elementId, err) => {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(
          '[sc-player] asset error element=' + elementId + ' error=' + message,
        );
        // An asset that won't decode is a reportable runtime failure — the
        // screen renders a broken/empty element. Surface it to diagnostics.
        this.emitFailure(
          'asset',
          err instanceof Error
            ? err
            : new Error('asset error element=' + elementId + ': ' + message),
        );
      },
      ...widgetRenderOptions(),
    });
    this.handle = handle;
    this.currentDesignId = designId;
    this.currentAnimations = design.animations ?? null;

    // Stage starts at opacity 1 from the renderer; force 0 then fade in so
    // the swap is visually a crossfade rather than a hard cut. We fade the
    // stage in first (host container visible), THEN play ENTRANCE presets
    // so each element animates from its authored start state.
    handle.stage.style.opacity = '0';
    try {
      await this.animations.fadeIn(handle.stage, 250);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] fadeIn failed after swap: ' + err.message);
      handle.stage.style.opacity = '1';
    }

    // Superseded after mount: the new stage is up but a newer design is
    // already queued. Skip ENTRANCE/EMPHASIS — playing them now would
    // animate (and leak an emphasis loop on) a stage the next run is
    // about to dispose, and would clobber `emphasisAbort`.
    if (gen !== this.applyGeneration) return;

    if (hasAnyCategory(this.currentAnimations, AnimationCategory.ENTRANCE)) {
      try {
        await this.animations.playDesign(
          handle.stage,
          this.currentAnimations,
          AnimationCategory.ENTRANCE,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] ENTRANCE animation failed after mount: ' + err.message);
      }
    }

    // Superseded during ENTRANCE — don't start a forever emphasis loop
    // (and overwrite its abort handle) for a design about to be replaced.
    if (gen !== this.applyGeneration) return;

    // emphasis loops run until teardown; cancelled before exit plays
    if (hasAnyCategory(this.currentAnimations, AnimationCategory.EMPHASIS)) {
      this.emphasisAbort = new AbortController();
      playEmphasisLoop(handle.stage, this.currentAnimations, this.emphasisAbort.signal);
    }
  }

  private async teardown(): Promise<void> {
    if (!this.handle) {
      this.currentDesignId = null;
      this.currentAnimations = null;
      this.cancelEmphasis();
      return;
    }
    const stage = this.handle.stage;
    this.cancelEmphasis();
    if (hasAnyCategory(this.currentAnimations, AnimationCategory.EXIT)) {
      try {
        await this.animations.playDesign(
          stage,
          this.currentAnimations,
          AnimationCategory.EXIT,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] EXIT animation failed before teardown: ' + err.message);
      }
    }
    try {
      await this.animations.fadeOut(stage, 200);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] fadeOut failed before teardown: ' + err.message);
    }
    this.handle.dispose();
    this.handle = null;
    this.currentDesignId = null;
    this.currentAnimations = null;
    this.mount.innerHTML = '';
  }
}

/**
 * True if the given animation map contains at least one spec in the
 * requested category. Used to skip the play step entirely when nothing
 * has been authored — saves the tiny cost of a parallel animate call.
 */
function hasAnyCategory(
  anims: DesignAnimations | null,
  category: AnimationCategory,
): boolean {
  if (!anims || !anims.byElementId) return false;
  for (const slot of Object.values(anims.byElementId)) {
    if (category === AnimationCategory.ENTRANCE && slot.entrance) return true;
    if (category === AnimationCategory.EXIT && slot.exit) return true;
    if (
      category === AnimationCategory.EMPHASIS &&
      Array.isArray(slot.emphasis) &&
      slot.emphasis.length > 0
    ) {
      return true;
    }
  }
  return false;
}
