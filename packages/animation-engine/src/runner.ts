import {
  AnimationCategory,
  type AnimationEasing,
  type AnimationSpec,
  type CustomAnimationSpec,
  type CustomKeyframe,
  type DesignAnimations,
  type ElementAnimations,
  type PresetAnimationSpec,
} from '@vewport/shared-types';

import { warn } from './logger';
import { getKeyframesForPreset } from './presets';
import {
  MIN_FLASH_PERIOD_MS,
  prefersReducedMotion,
  reduceSpecForMotion,
} from './reduced-motion';

/**
 * Optional hook passed to `playDesignAnimations` so callers can resolve
 * element ids however they want. The default resolver uses the standard
 * `data-element-id` attribute that `@vewport/renderer` writes into
 * the DOM on mount.
 */
export type ElementResolver = (id: string) => Element | null;

export interface PlayDesignAnimationsOptions {
  elementResolver?: ElementResolver;
}

export interface AnimationTarget {
  el: Element;
  spec: AnimationSpec;
}

/**
 * Motion easing curves — a MIRROR of the design tokens.
 *
 * ┌─ SOURCE OF TRUTH ────────────────────────────────────────────────────┐
 * │ File:      design/tokens/vewport.tokens.json                         │
 * │ Token path: foundation → motion → "ease-in" / "ease-out" /           │
 * │             "ease-in-out"  (read the `$value` of each)               │
 * │ CSS vars:  --ease-in / --ease-out / --ease-in-out, generated into    │
 * │            apps/web/src/styles/globals.css by `make tokens`.         │
 * └──────────────────────────────────────────────────────────────────────┘
 *
 * The strings below are a HAND-MAINTAINED COPY of those `$value`s, kept
 * byte-identical so checking for drift is a plain string diff against the
 * token file. **Changing a curve in the token file MUST change it here in
 * the SAME commit, and vice versa.** No gate enforces this — `make
 * tokens-check` only covers the generated CSS, not this package.
 *
 * Why a copy instead of an import: `@vewport/animation-engine` is a
 * dependency-free WAAPI wrapper that ships inside the player, which runs
 * unattended on TVs. It must not gain a build-time dependency on the token
 * pipeline, and it cannot read the CSS custom properties at runtime either
 * — it animates elements that may live outside any themed subtree (and
 * WAAPI resolves `easing` at animate() time, not per-frame from the
 * cascade).
 *
 * Why NOT the CSS keywords this used to emit: the CSS keyword `ease-out`
 * is `cubic-bezier(0, 0, 0.58, 1)` and `ease-in-out` is
 * `cubic-bezier(0.42, 0, 0.58, 1)` — DIFFERENT curves from the tokens that
 * carry the same names. Emitting keywords made player-rendered content and
 * dashboard chrome decelerate differently while both claimed "ease-out".
 * `linear` is the same curve in both worlds, so it stays a bare keyword.
 */
const TOKEN_EASING: Record<AnimationEasing, string> = {
  linear: 'linear',
  'ease-in': 'cubic-bezier(0.4, 0, 1, 1)',
  'ease-out': 'cubic-bezier(0, 0, 0.2, 1)',
  'ease-in-out': 'cubic-bezier(0.4, 0, 0.2, 1)',
};

/**
 * Map one closed-union easing keyword to the exact string WAAPI runs.
 *
 * The `Record<AnimationEasing, string>` key type keeps {@link TOKEN_EASING}
 * exhaustive at compile time: widening `AnimationEasing` without adding its
 * curve here is a type error, so a typo upstream still surfaces at
 * type-check time.
 *
 * The `?? easing` fallback exists only for values that bypassed the union at
 * runtime — a hand-edited or migrated design persisted in `jsonb`. It keeps
 * the previous pass-through behaviour exactly: the unrecognised string
 * reaches WAAPI, and the `el.animate` try/catch in {@link playAnimation}
 * degrades to applying the final keyframe.
 */
function easingToCss(easing: AnimationEasing): string {
  return TOKEN_EASING[easing] ?? easing;
}

/**
 * Resolve the WAAPI iteration count from a spec.
 *
 * Both the string literal `'infinite'` and the legacy `Infinity` numeric
 * variant map to WAAPI's `'infinite'` keyword. Any finite count <= 0 (or a
 * missing / non-numeric value) falls back to a single play — emphasis with
 * a zero/negative count is almost certainly a mis-edit, and silently
 * dropping the animation would be worse than playing it once.
 *
 * Returns the union honestly (`number | 'infinite'`) so callers don't have
 * to cast; the lib's `KeyframeAnimationOptions.iterations` is typed `number`
 * but WAAPI accepts `'infinite'` at runtime, so we widen exactly once at the
 * options boundary below.
 */
function resolveIterations(spec: AnimationSpec): number | 'infinite' {
  const raw = spec.iterationCount;
  if (raw === 'infinite' || raw === Infinity) {
    return 'infinite';
  }
  if (typeof raw === 'number' && raw > 0) {
    return raw;
  }
  return 1;
}

function specToOptions(spec: AnimationSpec): KeyframeAnimationOptions {
  const duration = Math.max(0, spec.durationMs);
  const delay = Math.max(0, spec.delayMs);
  const iterations = resolveIterations(spec);
  return {
    duration,
    delay,
    easing: easingToCss(spec.easing),
    // WAAPI accepts the `'infinite'` sentinel even though the DOM lib types
    // `iterations` as `number`; widen here at the single boundary.
    iterations: iterations as unknown as number,
    fill: 'both',
  };
}

function keyframesForSpec(el: Element, spec: AnimationSpec): Keyframe[] {
  if (spec.kind === 'preset') {
    const preset: PresetAnimationSpec = spec;
    return composeBaseRotation(el, getKeyframesForPreset(preset.preset, el));
  }
  const custom: CustomAnimationSpec = spec;
  return composeBaseRotation(el, normalizeCustomKeyframes(custom));
}

/**
 * Compose the element's authored base rotation — recorded by the renderer as
 * `data-base-rotate` (degrees) when it positioned the element — into every
 * TRANSFORM keyframe.
 *
 * Animations run with `fill: 'both'` (see {@link specToOptions}), so a
 * transform preset (flip / zoom / slide / pulse) whose final keyframe is an
 * identity-ish transform would otherwise REPLACE and then HOLD the element's
 * base `transform: rotate(Ndeg)` — silently un-rotating a design-authored
 * element on the live screen after the animation finishes (R-005). Prepending
 * the base rotation to each transform keyframe restores the correct resting
 * orientation: the preset's identity final frame composes back to
 * `rotate(Ndeg)`. Keyframes WITHOUT a transform (e.g. fade) are left untouched
 * — `fill: 'both'` never writes `transform` for them, so the base survives on
 * its own. The renderer's `transform-origin: 0 0` is shared by both, so the
 * composition is consistent with how presets already render.
 */
function composeBaseRotation(el: Element, keyframes: Keyframe[]): Keyframe[] {
  const raw = el.getAttribute('data-base-rotate');
  const angle = raw === null ? 0 : Number(raw);
  if (!angle || !Number.isFinite(angle)) {
    return keyframes;
  }
  const prefix = 'rotate(' + angle + 'deg) ';
  return keyframes.map((kf) => {
    const frame = kf as Record<string, unknown>;
    const transform = frame.transform;
    if (typeof transform === 'string' && transform.length > 0) {
      return { ...frame, transform: prefix + transform } as Keyframe;
    }
    return kf;
  });
}

/**
 * Turn a custom timeline into WAAPI keyframes, defensively.
 *
 * WAAPI requires `offset` values that are finite, within [0, 1], and
 * monotonically non-decreasing; a single bad offset (NaN, > 1, or an
 * out-of-order time from a hand-edited / migrated design) makes the WHOLE
 * animation throw and the element loses all motion. We therefore:
 *   - drop frames whose `time` is not a finite number (warning once),
 *   - clamp every remaining time into [0, 1],
 *   - sort by clamped time so the sequence is monotonic.
 */
function normalizeCustomKeyframes(custom: CustomAnimationSpec): Keyframe[] {
  const valid: Array<{ offset: number; kf: CustomKeyframe }> = [];
  let dropped = 0;
  for (const kf of custom.keyframes) {
    if (typeof kf.time !== 'number' || !Number.isFinite(kf.time)) {
      dropped += 1;
      continue;
    }
    const offset = Math.min(1, Math.max(0, kf.time));
    valid.push({ offset, kf });
  }
  if (dropped > 0) {
    warn(
      'custom spec "' +
        custom.name +
        '": dropped ' +
        dropped +
        ' keyframe(s) with a non-finite time',
    );
  }
  valid.sort((a, b) => a.offset - b.offset);

  return valid.map(({ offset, kf }) => {
    const frame: Record<string, string | number> = { offset };
    for (const [key, value] of Object.entries(kf.properties)) {
      frame[key] = value;
    }
    // Per-keyframe easing override. WAAPI interprets this as the
    // interpolation from this keyframe to the next; absent means fall
    // back to the spec-level `easing` in KeyframeAnimationOptions.
    //
    // Resolved through the SAME token table as the spec-level easing
    // (see {@link TOKEN_EASING}) — `CustomKeyframe.easing` is the identical
    // `AnimationEasing` union, so a keyframe that says `ease-out` must be
    // the same curve as a spec that says `ease-out`, in this animation and
    // everywhere else on the platform.
    if (kf.easing !== undefined) {
      frame.easing = easingToCss(kf.easing);
    }
    return frame as Keyframe;
  });
}

/**
 * Enforce the WCAG 2.3.1 photosensitivity safeguard on the strobing `flash`
 * preset. `flash` emits two luminance swings across `durationMs`; if that
 * duration is shorter than {@link MIN_FLASH_PERIOD_MS} it would exceed the
 * three-flashes-per-second seizure threshold, so we stretch the duration up
 * to the floor (slowing the strobe) rather than playing it faster. Returns
 * the spec unchanged for everything else.
 */
function applyPhotosensitivityCap(spec: AnimationSpec): AnimationSpec {
  if (spec.kind !== 'preset' || spec.preset !== 'flash') {
    return spec;
  }
  if (spec.durationMs >= MIN_FLASH_PERIOD_MS) {
    return spec;
  }
  warn(
    'flash preset duration ' +
      spec.durationMs +
      'ms is below the photosensitivity floor; clamping to ' +
      MIN_FLASH_PERIOD_MS +
      'ms',
  );
  return { ...spec, durationMs: MIN_FLASH_PERIOD_MS };
}

/**
 * Play a single spec on a single element. Resolves when the animation
 * finishes (including any delay) or when it is cancelled — a cancel is
 * not treated as an error because it typically means the player is
 * tearing down a stage and a parent Promise.all still wants us to
 * resolve cleanly.
 *
 * If the environment has no `Element.animate` (jsdom without a stub),
 * we fall back to applying the final keyframe as inline styles so unit
 * tests can still assert end-state behaviour.
 */
export function playAnimation(el: Element, spec: AnimationSpec): Promise<void> {
  // Central accessibility + safety gate, applied before keyframes are built
  // so every execution path (player, designer preview, gallery cards)
  // inherits it:
  //   1. Reduced motion → collapse to an instant, opacity-only variant.
  //   2. Photosensitivity → clamp the `flash` strobe below the WCAG 2.3.1
  //      three-flashes-per-second threshold.
  const safeSpec = prefersReducedMotion()
    ? reduceSpecForMotion(spec)
    : applyPhotosensitivityCap(spec);

  const keyframes = keyframesForSpec(el, safeSpec);
  const options = specToOptions(safeSpec);

  const anyEl = el as unknown as {
    animate?: (keyframes: Keyframe[], options: KeyframeAnimationOptions) => Animation;
    style?: CSSStyleDeclaration;
  };

  if (typeof anyEl.animate !== 'function') {
    applyFinalKeyframe(el, keyframes);
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let animation: Animation;
    try {
      animation = anyEl.animate!(keyframes, options);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      warn('el.animate threw: ' + err.message);
      applyFinalKeyframe(el, keyframes);
      resolve();
      return;
    }

    const finishedPromise = animation.finished as Promise<Animation> | undefined;
    if (finishedPromise && typeof finishedPromise.then === 'function') {
      finishedPromise.then(
        () => resolve(),
        (reason: unknown) => {
          if (isAbortOrCancel(reason)) {
            resolve();
            return;
          }
          const err = reason instanceof Error ? reason : new Error(String(reason));
          warn('animation rejected: ' + err.message);
          resolve();
        },
      );
      return;
    }

    const done = (): void => {
      animation.removeEventListener('finish', done);
      animation.removeEventListener('cancel', done);
      resolve();
    };
    animation.addEventListener('finish', done);
    animation.addEventListener('cancel', done);
  });
}

/**
 * Play many (element, spec) pairs one after the other. Accepts an
 * optional AbortSignal — when aborted we stop before the next spec
 * runs. Individual `playAnimation` calls swallow their own rejections,
 * so this never rejects either.
 */
export async function playAnimationsSequential(
  targets: AnimationTarget[],
  signal?: AbortSignal,
): Promise<void> {
  for (const target of targets) {
    if (signal?.aborted) break;
    await playAnimation(target.el, target.spec);
  }
}

/**
 * Play many (element, spec) pairs in parallel. Completes when every
 * animation has finished (including its delay).
 */
export async function playAnimationsParallel(
  targets: AnimationTarget[],
): Promise<void> {
  if (targets.length === 0) {
    return;
  }
  await Promise.all(targets.map((t) => playAnimation(t.el, t.spec)));
}

/**
 * Walk a `DesignAnimations` map and run every spec in the requested
 * category against the matching element in `stage`. Entrance + exit run
 * parallel across elements (that's the standard motion-design pattern).
 */
export async function playDesignAnimations(
  stage: Element,
  animations: DesignAnimations | null | undefined,
  category: AnimationCategory,
  options: PlayDesignAnimationsOptions = {},
): Promise<void> {
  if (!animations || !animations.byElementId) {
    return;
  }
  const resolver: ElementResolver =
    options.elementResolver ??
    ((id: string) => stage.querySelector(`[data-element-id="${cssEscape(id)}"]`));

  const targets: AnimationTarget[] = [];
  for (const [elementId, elementAnims] of Object.entries(animations.byElementId)) {
    const specs = collectSpecsForCategory(elementAnims, category);
    if (specs.length === 0) {
      continue;
    }
    const el = resolver(elementId);
    if (!el) {
      continue;
    }
    for (const spec of specs) {
      targets.push({ el, spec });
    }
  }

  await playAnimationsParallel(targets);
}

/**
 * Start one looping coroutine per element that has any emphasis specs,
 * playing each element's emphasis array sequentially and restarting
 * the array once the last spec finishes. Every loop honours the given
 * AbortSignal so teardown is clean.
 *
 * Returns a dispose function that aborts the internally-linked
 * controller — callers may either abort via the signal they passed in
 * or via the returned dispose; both are equivalent.
 */
export function playEmphasisLoop(
  stage: Element,
  animations: DesignAnimations | null | undefined,
  signal: AbortSignal,
): () => void {
  const local = new AbortController();
  const onExternalAbort = (): void => {
    local.abort();
  };
  if (signal.aborted) {
    local.abort();
  } else {
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const dispose = (): void => {
    signal.removeEventListener('abort', onExternalAbort);
    if (!local.signal.aborted) {
      local.abort();
    }
  };

  if (!animations || !animations.byElementId) {
    return dispose;
  }

  // Emphasis is decorative, repeating motion. Under reduced motion (WCAG
  // 2.3.3) we suppress the loop entirely rather than spinning a coroutine
  // that re-collapses each spec to a static hold — the element simply stays
  // at its resting state. `dispose` is still returned so callers tear down
  // identically.
  if (prefersReducedMotion()) {
    return dispose;
  }

  for (const [elementId, elAnims] of Object.entries(animations.byElementId)) {
    const specs = collectSpecsForCategory(elAnims, AnimationCategory.EMPHASIS);
    if (specs.length === 0) continue;
    const el = stage.querySelector(`[data-element-id="${cssEscape(elementId)}"]`);
    if (!el) continue;

    const loopSignal = local.signal;
    void (async (): Promise<void> => {
      while (!loopSignal.aborted) {
        for (const spec of specs) {
          if (loopSignal.aborted) break;
          await playAnimation(el, spec);
        }
        if (loopSignal.aborted) break;
      }
    })();
  }

  return dispose;
}

// ---------------- Internals ----------------

function collectSpecsForCategory(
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

function applyFinalKeyframe(el: Element, keyframes: Keyframe[]): void {
  const final = keyframes[keyframes.length - 1];
  if (!final) {
    return;
  }
  const style = (el as unknown as { style?: CSSStyleDeclaration }).style;
  if (!style) {
    return;
  }
  for (const [key, value] of Object.entries(final)) {
    if (key === 'offset' || value === undefined || value === null) continue;
    (style as unknown as Record<string, string>)[key] = String(value);
  }
}

function isAbortOrCancel(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  const name = (reason as { name?: string }).name;
  return name === 'AbortError' || name === 'CancelError' || name === 'CanceledError';
}

/**
 * Minimal CSS.escape shim for the selector path. We only ever feed it
 * UUIDs, so the safe subset is small — but guard for dots / colons the
 * engine might emit in the future.
 */
function cssEscape(raw: string): string {
  const cssGlobal = (globalThis as unknown as { CSS?: { escape?: (s: string) => string } }).CSS;
  if (cssGlobal && typeof cssGlobal.escape === 'function') {
    return cssGlobal.escape(raw);
  }
  return raw.replace(/([^a-zA-Z0-9_-])/g, (m) => `\\${m}`);
}
