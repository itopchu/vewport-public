import {
  AnimationCategory,
  migrateLegacyAnimationSpec,
  type AnimationSpec,
  type CustomKeyframe,
  type DesignAnimations,
  type ElementAnimations,
} from '@vewport/shared-types';

import type { TypedEventBus } from '../events';

/**
 * In-memory manager for per-element animation specs. Owned by the
 * DesignEngine; fires `animations:changed` via the engine's typed
 * event bus whenever a setter mutates the map so UI layers can
 * subscribe the same way they subscribe to layer/canvas changes.
 *
 * Storage contract:
 *   - `entrance` and `exit` are single-spec slots (set = replace,
 *     null = clear).
 *   - `emphasis` is an ordered array (set appends; callers wanting
 *     to remove an index can use `removeEmphasis`).
 */
export class AnimationManager {
  private readonly byElementId = new Map<string, ElementAnimations>();

  constructor(private readonly bus: TypedEventBus) {}

  /**
   * Replace / append / clear the spec for a single category on one
   * element.
   *
   * - ENTRANCE / EXIT: `spec=null` clears the slot; any non-null spec
   *   replaces whatever was there.
   * - EMPHASIS: `spec=null` clears the whole array; a non-null spec is
   *   APPENDED to the existing array. Use `removeEmphasis(id, index)`
   *   or `reorderEmphasis(id, indexes)` for finer control.
   */
  setElementAnimation(
    elementId: string,
    category: AnimationCategory,
    spec: AnimationSpec | null,
  ): void {
    if (!elementId) {
      throw new Error('AnimationManager.setElementAnimation: elementId is required');
    }
    if (spec !== null && spec.category !== category) {
      throw new Error(
        `AnimationManager.setElementAnimation: spec.category (${spec.category}) ` +
          `must match category argument (${category})`,
      );
    }

    const existing = this.byElementId.get(elementId) ?? {};
    const next: ElementAnimations = {
      entrance: existing.entrance ?? null,
      exit: existing.exit ?? null,
      emphasis: existing.emphasis ? [...existing.emphasis] : [],
    };

    switch (category) {
      case AnimationCategory.ENTRANCE:
        next.entrance = spec;
        break;
      case AnimationCategory.EXIT:
        next.exit = spec;
        break;
      case AnimationCategory.EMPHASIS:
        if (spec === null) {
          next.emphasis = [];
        } else {
          next.emphasis = [...(next.emphasis ?? []), spec];
        }
        break;
      default:
        throw new Error(
          'AnimationManager.setElementAnimation: unsupported category ' + String(category),
        );
    }

    if (this.isEmpty(next)) {
      this.byElementId.delete(elementId);
    } else {
      this.byElementId.set(elementId, next);
    }
    this.bus.emit('animations:changed', { elementId, category });
  }

  /**
   * Replace the whole emphasis array for an element (used when the UI
   * lets the operator reorder / delete specific emphasis entries).
   */
  setEmphasisArray(elementId: string, specs: AnimationSpec[]): void {
    if (!elementId) {
      throw new Error('AnimationManager.setEmphasisArray: elementId is required');
    }
    for (const s of specs) {
      if (s.category !== AnimationCategory.EMPHASIS) {
        throw new Error(
          'AnimationManager.setEmphasisArray: every spec.category must be EMPHASIS',
        );
      }
    }
    const existing = this.byElementId.get(elementId) ?? {};
    const next: ElementAnimations = {
      entrance: existing.entrance ?? null,
      exit: existing.exit ?? null,
      emphasis: [...specs],
    };
    if (this.isEmpty(next)) {
      this.byElementId.delete(elementId);
    } else {
      this.byElementId.set(elementId, next);
    }
    this.bus.emit('animations:changed', { elementId, category: AnimationCategory.EMPHASIS });
  }

  /**
   * Read the current animations for one element. Returns an empty
   * object (never null) so callers can destructure safely.
   */
  getElementAnimations(elementId: string): ElementAnimations {
    const entry = this.byElementId.get(elementId);
    if (!entry) {
      return { entrance: null, exit: null, emphasis: [] };
    }
    return {
      entrance: entry.entrance ?? null,
      exit: entry.exit ?? null,
      emphasis: entry.emphasis ? [...entry.emphasis] : [],
    };
  }

  /**
   * Snapshot every element's animations in the shape persisted in
   * `DesignData.animations`. Returns a fresh copy so mutation is safe.
   */
  getDesignAnimations(): DesignAnimations {
    const out: Record<string, ElementAnimations> = {};
    for (const [id, value] of this.byElementId.entries()) {
      out[id] = {
        entrance: value.entrance ?? null,
        exit: value.exit ?? null,
        emphasis: value.emphasis ? [...value.emphasis] : [],
      };
    }
    return { byElementId: out };
  }

  /**
   * Bulk load from a persisted `DesignAnimations` blob (used on
   * deserialize). Clears whatever was in memory first. Every incoming
   * spec is run through `migrateLegacyAnimationSpec` so designs
   * authored in Session 5.0 (no `kind` discriminator) hydrate into the
   * 5.5-shaped union.
   */
  loadFromDesignAnimations(data: DesignAnimations | null | undefined): void {
    this.byElementId.clear();
    if (!data || !data.byElementId) {
      this.bus.emit('animations:changed', { elementId: null, category: null });
      return;
    }
    for (const [id, slot] of Object.entries(data.byElementId)) {
      const next: ElementAnimations = {
        entrance: slot.entrance ? migrateLegacyAnimationSpec(slot.entrance) : null,
        exit: slot.exit ? migrateLegacyAnimationSpec(slot.exit) : null,
        emphasis: Array.isArray(slot.emphasis)
          ? slot.emphasis.map((raw) => migrateLegacyAnimationSpec(raw))
          : [],
      };
      if (!this.isEmpty(next)) {
        this.byElementId.set(id, next);
      }
    }
    this.bus.emit('animations:changed', { elementId: null, category: null });
  }

  /**
   * Return the `CustomKeyframe[]` for the given (element, category)
   * if the stored spec is custom; otherwise `null`.
   *
   * For EMPHASIS — which can hold multiple specs — returns the
   * keyframes of the first custom spec in the array. Returns `null`
   * if no spec exists or none are custom.
   */
  getKeyframesFor(
    elementId: string,
    category: AnimationCategory,
  ): CustomKeyframe[] | null {
    const entry = this.byElementId.get(elementId);
    if (!entry) return null;
    const specs = this.collectSpecs(entry, category);
    for (const spec of specs) {
      if (spec.kind === 'custom') {
        return [...spec.keyframes];
      }
    }
    return null;
  }

  private collectSpecs(
    anims: ElementAnimations,
    category: AnimationCategory,
  ): AnimationSpec[] {
    switch (category) {
      case AnimationCategory.ENTRANCE:
        return anims.entrance ? [anims.entrance] : [];
      case AnimationCategory.EXIT:
        return anims.exit ? [anims.exit] : [];
      case AnimationCategory.EMPHASIS:
        return Array.isArray(anims.emphasis) ? [...anims.emphasis] : [];
      default:
        return [];
    }
  }

  /**
   * Forget every spec attached to an element. Called when an element
   * is removed from the canvas so stale entries don't leak into the
   * next save.
   */
  clearElement(elementId: string): void {
    if (!this.byElementId.has(elementId)) return;
    this.byElementId.delete(elementId);
    this.bus.emit('animations:changed', { elementId, category: null });
  }

  /**
   * Remove a specific emphasis entry by index. No-op if out of range.
   */
  removeEmphasis(elementId: string, index: number): void {
    const existing = this.byElementId.get(elementId);
    if (!existing || !existing.emphasis) return;
    if (index < 0 || index >= existing.emphasis.length) return;
    const nextEmphasis = existing.emphasis.filter((_, i) => i !== index);
    const next: ElementAnimations = {
      entrance: existing.entrance ?? null,
      exit: existing.exit ?? null,
      emphasis: nextEmphasis,
    };
    if (this.isEmpty(next)) {
      this.byElementId.delete(elementId);
    } else {
      this.byElementId.set(elementId, next);
    }
    this.bus.emit('animations:changed', { elementId, category: AnimationCategory.EMPHASIS });
  }

  /**
   * Drop every entry (used on engine dispose).
   */
  clearAll(): void {
    if (this.byElementId.size === 0) return;
    this.byElementId.clear();
    this.bus.emit('animations:changed', { elementId: null, category: null });
  }

  private isEmpty(a: ElementAnimations): boolean {
    const hasEntrance = a.entrance != null;
    const hasExit = a.exit != null;
    const hasEmphasis = Array.isArray(a.emphasis) && a.emphasis.length > 0;
    return !hasEntrance && !hasExit && !hasEmphasis;
  }
}
