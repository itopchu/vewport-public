import { OPTIMIZED_IMAGE_WIDTHS, type OptimizedImageWidth } from '@vewport/shared-types';
import type { RendererOptimizedVariants } from '../types';

/**
 * Shared webp/avif preview-tier helpers (Track B, Session 6.7 — extended for
 * the preview-tier program W2a). Two callers walk the SAME server-authored
 * `RendererOptimizedVariants` manifest (sparse per-format width→URL maps):
 *
 *  - `elements/image.ts` — the design-canvas IMAGE element, emitting a
 *    `<picture>` for an image placed INSIDE a Design;
 *  - `composition/media-placement.ts` — a composition Placement whose
 *    content is a bare IMAGE MediaAsset, emitting either a `<picture>` (plain
 *    fit modes) or an `image-set()` CSS value (the `tile` fit mode, which has
 *    no `<picture>` analogue).
 *
 * This module is the one place that builds a `srcset`/picks a variant width,
 * so the two callers can never drift into two srcset dialects.
 */

/** True when at least one format (webp or avif) has at least one resolved URL. */
export function hasAnyVariant(variants: RendererOptimizedVariants): boolean {
  const webp = variants.webp ?? {};
  const avif = variants.avif ?? {};
  return Object.keys(webp).length > 0 || Object.keys(avif).length > 0;
}

/**
 * Builds a `srcset` attribute value from one format's width→URL map, walking
 * the canonical ascending width order so output is deterministic (stable
 * diffs / golden tests) regardless of map insertion order. Browsers don't
 * require sorting, but `sizes` selection is monotonic and this keeps the two
 * in lockstep.
 */
export function buildSrcset(
  map: Partial<Record<OptimizedImageWidth, string>>,
): string {
  const parts: string[] = [];
  for (const w of OPTIMIZED_IMAGE_WIDTHS) {
    const url = map[w];
    if (typeof url === 'string' && url.length > 0) {
      parts.push(url + ' ' + String(w) + 'w');
    }
  }
  return parts.join(', ');
}

/**
 * Computes the `sizes` attribute value for a `<source>`/`<img>` pinned to a
 * known on-screen CSS pixel width — lets the browser pick the smallest
 * variant that is still at least as wide as the slot, instead of the
 * full-resolution original.
 */
export function buildSizes(boxWidthPx: number): string {
  return Math.round(boxWidthPx) + 'px';
}

/**
 * Appends `<source type="image/avif">` + `<source type="image/webp">`
 * children to a `<picture>` (avif first — browsers pick the FIRST matching
 * `<source>`, and avif compresses tighter than webp at equivalent quality).
 * No-op for a format whose map is empty/absent.
 */
export function appendPictureSources(
  picture: HTMLPictureElement,
  variants: RendererOptimizedVariants,
  boxWidthPx: number,
): void {
  const sizes = buildSizes(boxWidthPx);
  if (variants.avif && Object.keys(variants.avif).length > 0) {
    const srcset = buildSrcset(variants.avif);
    if (srcset.length > 0) {
      const avifSource = document.createElement('source');
      avifSource.type = 'image/avif';
      avifSource.srcset = srcset;
      avifSource.setAttribute('sizes', sizes);
      picture.appendChild(avifSource);
    }
  }
  if (variants.webp && Object.keys(variants.webp).length > 0) {
    const srcset = buildSrcset(variants.webp);
    if (srcset.length > 0) {
      const webpSource = document.createElement('source');
      webpSource.type = 'image/webp';
      webpSource.srcset = srcset;
      webpSource.setAttribute('sizes', sizes);
      picture.appendChild(webpSource);
    }
  }
}

/**
 * Picks the smallest variant URL from one format's width→URL map that is
 * still ≥ `targetWidthPx` (walking ascending canonical width order). When
 * every available rung is smaller than the target (e.g. a 4K kiosk box
 * against a ladder capped at 1920) returns the LARGEST available rung
 * instead — upscaling the biggest tier beats fetching nothing, and it stays
 * far smaller than the full-resolution original. Returns `null` when the map
 * has no URLs at all (both the "no variants" and "format not transcoded"
 * cases — callers already gate on {@link hasAnyVariant} before reaching
 * here).
 */
export function pickVariantUrl(
  map: Partial<Record<OptimizedImageWidth, string>>,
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
