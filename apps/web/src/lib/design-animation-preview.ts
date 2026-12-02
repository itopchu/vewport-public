import type {
  Design,
  DesignData,
  DesignTemplate,
} from '@vewport/shared-types';

/**
 * Loading + classification layer for the animated gallery previews.
 *
 * Kept apart from the static `design-preview` helper: that one renders a
 * still JPEG via the Fabric `DesignEngine`, whereas this one hands
 * callers the raw `DesignData` so the live DOM renderer
 * (`@vewport/renderer`) + WAAPI animation engine
 * (`@vewport/animation-engine`) can play it straight inside a card.
 *
 * That is the exact render + animation path the player ships with, so an
 * animated preview is faithful by construction — no headless browser, no
 * server-side render worker, no stored WebM/PNG artifacts.
 */

/** Which animation categories a design has authored. */
export interface AnimationProfile {
  /** At least one element has an entrance preset. */
  hasEntrance: boolean;
  /** At least one element has one or more emphasis presets. */
  hasEmphasis: boolean;
}

/** True when a design has any animation worth playing in a preview. */
export function isAnimated(profile: AnimationProfile): boolean {
  return profile.hasEntrance || profile.hasEmphasis;
}

/**
 * Walk a `DesignData.animations` map and report which animation
 * categories are present. Exit presets are intentionally ignored — a
 * looping card preview never plays an exit.
 */
export function classifyAnimations(data: DesignData | null): AnimationProfile {
  const byElementId = data?.animations?.byElementId;
  if (!byElementId) return { hasEntrance: false, hasEmphasis: false };

  let hasEntrance = false;
  let hasEmphasis = false;
  for (const slot of Object.values(byElementId)) {
    if (slot?.entrance) hasEntrance = true;
    if (Array.isArray(slot?.emphasis) && slot.emphasis.length > 0) {
      hasEmphasis = true;
    }
    if (hasEntrance && hasEmphasis) break;
  }
  return { hasEntrance, hasEmphasis };
}

/**
 * Normalise an API `Design` into the `DesignData` the renderer expects.
 *
 * The backend carries the per-element animation map both inside
 * `canvasData.animations` and as a sibling `animationData` field; we
 * prefer the embedded copy and fall back to the sibling so previews
 * animate regardless of which the record was last written with.
 */
export function designToRenderData(design: Design): DesignData | null {
  if (!design.canvasData) return null;
  return {
    ...design.canvasData,
    animations: design.canvasData.animations ?? design.animationData ?? null,
  };
}

/** The `DesignData` carried directly on a template record. */
export function templateToRenderData(
  template: DesignTemplate,
): DesignData | null {
  return template.canvasData ?? null;
}

// --- Loader cache -----------------------------------------------------

type CacheEntry =
  | { readonly data: DesignData | null }
  | { readonly promise: Promise<DesignData | null> };

/**
 * Keyed by `<kind>:<id>@<updatedAt>` so an edited design re-loads, but
 * scrolling a long gallery never re-fetches an unchanged one. Module
 * scope: the cache survives a card unmounting and scrolling back.
 */
const cache = new Map<string, CacheEntry>();

/**
 * Resolve a design's `DesignData`, de-duplicated and cached by
 * `cacheKey`. `loader` is invoked at most once per key — concurrent
 * callers (a card scrolled past and back) share one in-flight promise.
 *
 * A failed load resolves to `null` (the static thumbnail still shows)
 * and the entry is dropped so a later attempt can retry.
 */
export function loadRenderData(
  cacheKey: string,
  loader: () => Promise<DesignData | null>,
): Promise<DesignData | null> {
  const hit = cache.get(cacheKey);
  if (hit) {
    return 'data' in hit ? Promise.resolve(hit.data) : hit.promise;
  }

  const promise = loader()
    .then((data) => {
      cache.set(cacheKey, { data: data ?? null });
      return data ?? null;
    })
    .catch(() => {
      cache.delete(cacheKey);
      return null;
    });

  cache.set(cacheKey, { promise });
  return promise;
}
