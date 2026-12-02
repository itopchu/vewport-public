import {
  OPTIMIZED_IMAGE_WIDTHS,
  type OptimizedImageVariants,
} from '@vewport/shared-types';

/**
 * Preview-tier program (Wave 3) — display-tier variant selection for the
 * EDITING canvas. `DesignEngine.setImageSrcFromMedia` / `applyMediaUrlRefresh`
 * use this to load a right-sized webp/avif rendition into the live Fabric
 * pixel buffer instead of the full-resolution original, while the
 * SERIALIZED `src` stays the canonical original (see
 * `elements/ImageElement.ts` → `installCanonicalSrcOverride`).
 *
 * The width-walk algorithm mirrors
 * `packages/renderer/src/elements/image-variants.ts` (`pickVariantUrl`) —
 * duplicated here, not imported, because `@vewport/design-engine` must not
 * depend on `@vewport/renderer` (checked `packages/design-engine/package.json`
 * — no such dependency exists, and CLAUDE.md Rule 7/14 forbids adding one
 * without an explicit reuse-ladder promotion). Keep the width-walk in sync
 * with the renderer's copy if the selection semantics ever change.
 */

/**
 * Headroom multiplier applied over an image element's current design-space
 * box before picking a variant width. The canvas is editable at arbitrary
 * zoom (up to 5000%, see the designer zoom model), and re-picking a variant
 * on every zoom tick is out of scope for this program — 2x gives enough
 * headroom that a typical zoom-to-inspect pass still reads a crisp rung
 * without re-fetching, while still being a small fraction of most
 * originals (the 1280 rung will usually win: a common ~600px-wide slot ×
 * 2 = 1200, which rounds up to the 1280 rung well below 1920+ originals).
 */
export const DISPLAY_ZOOM_HEADROOM = 2;

/**
 * The target pixel width to size a canvas-display variant pick against,
 * derived from an element's current design-space box width. Falls back to
 * the smallest optimizer rung for an unbound/zero-size box (e.g. a fresh
 * placeholder that has not been resized yet) so the very first pick is
 * still a real (small) rung rather than defaulting to the largest.
 */
export function displayTargetWidthPx(slotWidthPx: number): number {
  if (!Number.isFinite(slotWidthPx) || slotWidthPx <= 0) {
    return OPTIMIZED_IMAGE_WIDTHS[0];
  }
  return slotWidthPx * DISPLAY_ZOOM_HEADROOM;
}

/** Walks one format's width→URL map ascending, mirroring the renderer's algorithm. */
function pickFromMap(
  map: Partial<Record<number, string>>,
  targetWidthPx: number,
): string | null {
  let largest: string | null = null;
  for (const w of OPTIMIZED_IMAGE_WIDTHS) {
    const url = map[w];
    if (typeof url !== 'string' || url.length === 0) continue;
    largest = url;
    if (w >= targetWidthPx) {
      return url;
    }
  }
  return largest;
}

/**
 * Picks a single display-tier URL from a `MediaAsset`/`SignedMediaUrl`
 * `optimizedVariants` manifest, sized to `targetWidthPx`. Returns `null`
 * when there is no manifest or neither format has any resolved URL — the
 * caller falls back to the canonical original.
 *
 * WebP is preferred over AVIF here (the OPPOSITE order the renderer's
 * `<picture>` uses for the player). The player emits a `<source
 * type="image/avif">` first because an unsupported `<source>` is silently
 * skipped by the browser — there is always a working fallback. This
 * function instead returns ONE url that gets loaded directly into a
 * single `<img>`/Fabric pixel buffer with no such graceful-skip mechanism,
 * so a browser that can't decode AVIF would fail the load outright. WebP
 * decode support is effectively universal across the browsers the
 * designer runs in, so it is the safer single-URL choice (same reasoning
 * already applied to media-card thumbnails — see
 * `apps/web/src/components/media/format.ts` `smallestOptimizedVariantUrl`).
 */
export function pickDisplayVariantUrl(
  variants: OptimizedImageVariants | null | undefined,
  targetWidthPx: number,
): string | null {
  if (!variants) return null;
  if (variants.webp) {
    const webp = pickFromMap(variants.webp, targetWidthPx);
    if (webp) return webp;
  }
  if (variants.avif) {
    const avif = pickFromMap(variants.avif, targetWidthPx);
    if (avif) return avif;
  }
  return null;
}
