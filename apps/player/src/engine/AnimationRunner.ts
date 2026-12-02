import {
  AnimationCategory,
  playAnimation,
  playDesignAnimations,
  type AnimationSpec,
  type DesignAnimations,
} from '@vewport/animation-engine';
import { logger } from '../utils/logger';

/**
 * Thin facade the player uses for stage-level motion effects.
 *
 * Session 5.0 Phase 5 replaced the previous GSAP implementation with the
 * `@vewport/animation-engine` runner (WAAPI). Every public method
 * below delegates to either `playAnimation` (simple fades used by the
 * content renderer / design swap) or `playDesignAnimations` (per-element
 * entrance + exit presets authored in the designer).
 *
 * The runner keeps a set of live `Animation` handles so `killAll` can
 * cancel anything still playing on unmount — crucial for the kiosk use
 * case where pages swap during an in-flight fade.
 */
export class AnimationRunner {
  private readonly live = new Set<Animation>();
  private disposed = false;

  /**
   * Simple opacity 0 → 1 tween. Kept for the content-renderer's offline
   * badge / identify-overlay code which doesn't use the preset system.
   */
  fadeIn(el: HTMLElement, ms = 300): Promise<void> {
    return this.runSimple(el, { type: 'fade-in', durationMs: ms });
  }

  /**
   * Simple opacity X → 0 tween. Mirrors `fadeIn`.
   */
  fadeOut(el: HTMLElement, ms = 300): Promise<void> {
    return this.runSimple(el, { type: 'fade-out', durationMs: ms });
  }

  /**
   * Run every entrance / exit spec attached to a design. `stage` is the
   * root DOM node the renderer mounted the design into; element ids are
   * resolved via `data-element-id` under that root.
   *
   * Emphasis execution is explicitly deferred (see Track D scope). The
   * shared runner supports it for the designer's preview button, but
   * the player intentionally never calls it for `EMPHASIS`.
   */
  async playDesign(
    stage: Element,
    animations: DesignAnimations | null | undefined,
    category: AnimationCategory,
  ): Promise<void> {
    if (this.disposed) return;
    await playDesignAnimations(stage, animations, category);
  }

  /**
   * Run a single preset on a single element. Exists so UI hosts (e.g. a
   * future "preview on canvas" path in the Designer — but also the
   * identify overlay fade-in here) can reuse the same scheduling.
   */
  async playSpec(el: Element, spec: AnimationSpec): Promise<void> {
    if (this.disposed) return;
    await playAnimation(el, spec);
  }

  /**
   * Cancel every outstanding animation. Safe to call multiple times.
   */
  killAll(): void {
    this.disposed = true;
    const handles = Array.from(this.live);
    this.live.clear();
    for (const anim of handles) {
      try {
        anim.cancel();
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] AnimationRunner.killAll cancel failed: ' + err.message);
      }
    }
  }

  // ---------------- internals ----------------

  /**
   * Core path shared by `fadeIn` / `fadeOut`. We use the runner's
   * `playAnimation` for the actual WAAPI call, but keep our own live
   * set of `Animation` objects so `killAll` can cancel in-flight tweens.
   */
  private async runSimple(
    el: HTMLElement,
    config: { type: 'fade-in' | 'fade-out'; durationMs: number },
  ): Promise<void> {
    if (this.disposed) return;
    const ms = Math.max(0, config.durationMs);

    // Attach an `Animation` handle to the live set so `killAll` can find
    // it. `el.animate` may not exist in test runtimes — fall back to
    // delegating to the shared runner, which handles the missing-WAAPI
    // case by applying the final keyframe inline.
    const animateFn = (el as unknown as {
      animate?: (kf: Keyframe[], opts: KeyframeAnimationOptions) => Animation;
    }).animate;
    if (typeof animateFn !== 'function') {
      await playAnimation(el, this.buildSpec(config.type, ms));
      return;
    }

    const keyframes: Keyframe[] =
      config.type === 'fade-in'
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 1 }, { opacity: 0 }];
    const anim = animateFn.call(el, keyframes, {
      duration: ms,
      easing: config.type === 'fade-in' ? 'ease-out' : 'ease-in',
      fill: 'both',
    });
    this.live.add(anim);
    try {
      await anim.finished;
    } catch (error: unknown) {
      // AbortError from cancel() is expected on teardown.
      const name = (error as { name?: string } | null)?.name;
      if (name !== 'AbortError' && name !== 'CanceledError') {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] AnimationRunner fade rejected: ' + err.message);
      }
    } finally {
      this.live.delete(anim);
    }
  }

  private buildSpec(type: 'fade-in' | 'fade-out', ms: number): AnimationSpec {
    return {
      kind: 'preset',
      preset: type,
      category: type === 'fade-in' ? AnimationCategory.ENTRANCE : AnimationCategory.EXIT,
      durationMs: ms,
      delayMs: 0,
      easing: type === 'fade-in' ? 'ease-out' : 'ease-in',
    };
  }
}
