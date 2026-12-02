import { applyBox, resolveBox } from '../box';
import type { FabricImage, RenderOptions, RendererOptimizedVariants } from '../types';
import { appendPictureSources, hasAnyVariant } from './image-variants';

/**
 * Track B (Session 6.7) — when an image element ships with a non-empty
 * `optimizedVariants` manifest the renderer emits a `<picture>` so the
 * browser can pick the smallest sufficient avif/webp variant for the
 * panel's CSS pixel width. When no manifest is present (legacy assets,
 * non-optimizer-eligible sources) we keep the pre-6.7 single-`<img>`
 * shape verbatim — back-compat is verified by `image-srcset.spec.ts`.
 */
type ImageRoot = HTMLImageElement | HTMLPictureElement;

const SC_IMAGE_TYPE = 'image';

/**
 * Default fit when an image element carries no `data.objectFit`. MUST stay
 * in lockstep with the design-engine's `ImageElement.DEFAULTS.objectFit`
 * (packages/design-engine/src/elements/ImageElement.ts) — the engine paints
 * the editor canvas with this default, and the player must agree. Changing
 * one without the other re-opens the designer↔player image divergence.
 */
const DEFAULT_OBJECT_FIT = 'cover';

type ObjectFit = 'cover' | 'contain' | 'fill';

/**
 * The image's authored fit, defaulting to the engine default. The designer
 * stores it on `data.objectFit` (mirrored there by the properties panel and
 * `setImageSrcFromMedia`), which is what survives `toObject(['data'])` into
 * the player's DesignData.
 */
function readObjectFit(obj: FabricImage): ObjectFit {
  const fit = obj.data?.objectFit;
  if (fit === 'cover' || fit === 'contain' || fit === 'fill') return fit;
  return DEFAULT_OBJECT_FIT;
}

/**
 * The image's authored corner radius in design-space px. Mirrors the
 * editor's rounded clip. Read from `data.borderRadius` (the persisted
 * field); falls back to the legacy top-level `rx`/`ry` for designs authored
 * before radius moved onto `data`. Clamped to ≥ 0.
 */
function readBorderRadius(obj: FabricImage): number {
  const fromData = obj.data?.borderRadius;
  if (typeof fromData === 'number' && Number.isFinite(fromData)) {
    return Math.max(0, fromData);
  }
  const legacy = Math.max(obj.rx ?? 0, obj.ry ?? 0);
  return Number.isFinite(legacy) ? Math.max(0, legacy) : 0;
}

/**
 * Apply the authored fit + rounded clip to an image root (`<img>` or
 * `<picture>`). The radius lives on the ROOT element with `overflow:hidden`
 * so it rounds whichever inner node fills it: a bare `<img>` rounds itself,
 * and a `<picture>` rounds its 100%×100% inner `<img>` (mirroring how the
 * rect renderer rounds via `border-radius`). `object-fit` always lands on
 * the actual `<img>` — the node that paints pixels.
 */
function applyFitAndRadius(
  root: ImageRoot,
  img: HTMLImageElement,
  obj: FabricImage,
): void {
  img.style.objectFit = readObjectFit(obj);
  const radius = readBorderRadius(obj);
  root.style.borderRadius = `${radius}px`;
  // overflow:hidden makes the rounded corners actually clip the painted
  // pixels (and, for <picture>, the inner full-bleed <img>). Harmless when
  // radius is 0.
  root.style.overflow = radius > 0 ? 'hidden' : '';
}

/**
 * Renders Fabric Image into either an absolutely-positioned `<img>` or
 * `<picture>` containing one. Eager loading because digital-signage should
 * paint within the same frame the payload lands.
 *
 * `crossorigin` is deliberately NOT set. Setting it forces the browser
 * into CORS mode, and any media origin that doesn't return
 * `Access-Control-Allow-Origin` (notably the default MinIO dev setup)
 * then refuses to display the image at all. We don't take canvas
 * snapshots in the renderer, so anonymous CORS buys us nothing here.
 */
export function renderImageElement(
  obj: FabricImage,
  opts: RenderOptions,
): HTMLElement {
  const variants = readVariants(obj);
  if (variants && hasAnyVariant(variants)) {
    return createPictureRoot(obj, variants, opts);
  }
  const img = createImg(obj, opts);
  return img;
}

export function patchImageElement(
  el: HTMLElement,
  obj: FabricImage,
  opts: RenderOptions,
): void {
  const box = resolveBox(obj);
  applyBox(el, box);

  const variants = readVariants(obj);
  const wantsPicture = variants !== null && hasAnyVariant(variants);
  const isPicture = el.tagName === 'PICTURE';

  // Shape changed — caller (`render.ts`) replaces by kind, not by tag, so
  // we have to handle the `<img>`↔`<picture>` swap ourselves on update.
  if (wantsPicture && !isPicture) {
    const next = createPictureRoot(obj, variants, opts);
    applyBox(next, box);
    copyDataset(el, next);
    el.replaceWith(next);
    return;
  }
  if (!wantsPicture && isPicture) {
    const next = createImg(obj, opts);
    applyBox(next, box);
    copyDataset(el, next);
    el.replaceWith(next);
    return;
  }

  if (isPicture) {
    patchPicture(el as HTMLPictureElement, obj, variants!, opts);
  } else {
    const img = el as HTMLImageElement;
    patchImg(img, obj, opts);
    // Bare <img> is its own root — re-apply fit + radius so a live
    // objectFit/radius edit in the designer reconciles without a teardown.
    applyFitAndRadius(img, img, obj);
  }
}

export function disposeImageElement(el: HTMLElement): void {
  if (el.tagName === 'PICTURE') {
    el.querySelectorAll('source').forEach((s) => s.removeAttribute('srcset'));
    el.querySelectorAll('img').forEach((img) => img.removeAttribute('src'));
    return;
  }
  const img = el as HTMLImageElement;
  img.removeAttribute('src');
}

// ────────────────────────────────────────────────────────────────────────
// internals
// ────────────────────────────────────────────────────────────────────────

function readVariants(obj: FabricImage): RendererOptimizedVariants | null {
  const v = obj.data?.media?.optimizedVariants;
  if (!v || typeof v !== 'object') return null;
  return v;
}

function createImg(obj: FabricImage, opts: RenderOptions): HTMLImageElement {
  const img = document.createElement('img');
  configureImg(img, obj, opts, false);
  // Bare <img> is its own root: object-fit + rounded clip both live on it.
  applyFitAndRadius(img, img, obj);
  img.src = obj.src ?? '';
  return img;
}

function configureImg(
  img: HTMLImageElement,
  obj: FabricImage,
  opts: RenderOptions,
  inPicture: boolean,
): void {
  img.dataset.rendererType = SC_IMAGE_TYPE;
  img.decoding = 'async';
  img.loading = 'eager';
  img.draggable = false;
  img.alt = '';
  // object-fit is set per-element from the authored `data.objectFit` via
  // applyFitAndRadius (NOT hardcoded to 'fill') so the player honours the
  // operator's Cover/Contain/Fill choice the same way the editor does.
  img.style.pointerEvents = 'none';
  img.onerror = (): void => {
    const nextSrc = obj.src ?? '';
    opts.onAssetError?.(obj.data?.id ?? '', new Error('image load failed: ' + nextSrc));
    if (opts.debug) {
      img.style.outline = '2px dashed #f87171';
    }
  };
  if (inPicture) {
    // The `<picture>` carries the absolute-positioning box. The inner `<img>`
    // simply fills it so the chosen srcset variant scales to the design slot
    // regardless of its intrinsic pixel size.
    img.style.width = '100%';
    img.style.height = '100%';
  } else {
    const box = resolveBox(obj);
    applyBox(img, box);
  }
}

function createPictureRoot(
  obj: FabricImage,
  variants: RendererOptimizedVariants,
  opts: RenderOptions,
): HTMLPictureElement {
  const picture = document.createElement('picture');
  picture.dataset.rendererType = SC_IMAGE_TYPE;
  picture.style.pointerEvents = 'none';
  picture.style.display = 'block';

  const box = resolveBox(obj);
  appendPictureSources(picture, variants, box.width);

  const img = document.createElement('img');
  configureImg(img, obj, opts, true);
  // <picture> is the root (it carries the box + rounded clip); the inner
  // <img> is 100%×100% and takes object-fit. Mirrors the bare-<img> path.
  applyFitAndRadius(picture, img, obj);
  // The fallback `<img>` keeps the original (full-resolution) URL: browsers
  // that ignore `<source>` (none current, but old engines + headless tools)
  // still get a working asset.
  img.src = obj.src ?? '';
  picture.appendChild(img);

  applyBox(picture, box);
  return picture;
}

function patchPicture(
  picture: HTMLPictureElement,
  obj: FabricImage,
  variants: RendererOptimizedVariants,
  opts: RenderOptions,
): void {
  // Cheapest possible diff: rewrite the source children. The set is bounded
  // to two `<source>` nodes, so a full replace is well below the cost of an
  // attribute-by-attribute reconcile.
  picture.querySelectorAll('source').forEach((s) => s.remove());
  // Re-insert the <source>s before the trailing <img>.
  const fallback = picture.querySelector('img');
  const tempContainer = document.createElement('picture');
  const boxWidthPx = resolveBox(obj).width;
  appendPictureSources(tempContainer, variants, boxWidthPx);
  const sources = Array.from(tempContainer.querySelectorAll('source'));
  for (const s of sources) {
    if (fallback) {
      picture.insertBefore(s, fallback);
    } else {
      picture.appendChild(s);
    }
  }

  if (fallback) {
    patchImg(fallback, obj, opts);
    // <picture> root carries the rounded clip; inner <img> carries fit.
    applyFitAndRadius(picture, fallback, obj);
  } else {
    const img = document.createElement('img');
    configureImg(img, obj, opts, true);
    img.src = obj.src ?? '';
    img.style.position = 'static';
    picture.appendChild(img);
    applyFitAndRadius(picture, img, obj);
  }
}

function patchImg(
  img: HTMLImageElement,
  obj: FabricImage,
  opts: RenderOptions,
): void {
  const nextSrc = obj.src ?? '';
  if (img.src !== nextSrc) {
    img.onerror = (): void => {
      opts.onAssetError?.(obj.data?.id ?? '', new Error('image load failed: ' + nextSrc));
      if (opts.debug) {
        img.style.outline = '2px dashed #f87171';
      }
    };
    img.src = nextSrc;
  }
}

function copyDataset(from: HTMLElement, to: HTMLElement): void {
  for (const key of Object.keys(from.dataset)) {
    const v = from.dataset[key];
    if (typeof v === 'string') {
      to.dataset[key] = v;
    }
  }
}
