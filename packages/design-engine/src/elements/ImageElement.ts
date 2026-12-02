import * as fabric from 'fabric';
import {
  ElementType,
  type ImageElementProperties,
} from '@vewport/shared-types';

import { attachElementData } from './BaseElement';

const DEFAULTS: ImageElementProperties = {
  name: 'Image',
  x: 80,
  y: 80,
  width: 320,
  height: 200,
  rotation: 0,
  opacity: 1,
  visible: true,
  locked: false,
  src: '',
  objectFit: 'cover',
  borderRadius: 0,
};

/**
 * Authoring-only fill for an UNBOUND image (src === ''). A FabricImage
 * built from a blank `new Image()` paints nothing, so on the white
 * artboard an empty image slot is invisible and undiscoverable — the
 * operator can't see where they dropped it. We paint a light neutral
 * panel as a placeholder, mirroring how VideoElement gives its proxy a
 * visible fill. Resolved from the `--surface-3` semantic token at
 * call time (browser) so it tracks the active theme; falls back to a
 * documented constant in the SSR/test env where `getComputedStyle` is
 * unavailable. The placeholder is CLEARED the moment real pixels load
 * (see DesignEngine.setImageSrc) and is stripped from serialization by
 * the `toObject` override below, so it never reaches the player's
 * DesignData.
 */
const PLACEHOLDER_FILL_FALLBACK = '#3f3f46';

function resolvePlaceholderFill(): string {
  if (
    typeof window !== 'undefined' &&
    typeof window.getComputedStyle === 'function' &&
    typeof document !== 'undefined' &&
    document.documentElement
  ) {
    const value = window
      .getComputedStyle(document.documentElement)
      .getPropertyValue('--surface-3')
      .trim();
    if (value.length > 0) return value;
  }
  return PLACEHOLDER_FILL_FALLBACK;
}

type ObjectFit = 'cover' | 'contain' | 'fill';

/**
 * Genuinely honour the operator's Image → Fit + Radius controls on a
 * FabricImage so the editor canvas renders what the player will.
 *
 * THE BUG THIS FIXES: the old `setImageSrc` set `scaleX`/`scaleY`
 * independently to make the intrinsic image exactly fill the design slot —
 * i.e. it always rendered `fill` (stretch) regardless of `data.objectFit`,
 * and the Fit control was a no-op lie. Separately, the Radius control wrote
 * top-level `rx`/`ry`, which a FabricImage neither renders (rounding is a
 * `Rect`-only path) nor serializes (`rx`/`ry` ∉ image `toObject`) — so it
 * was also dead. The player had the mirror-image bug (hardcoded
 * `object-fit:fill`, no radius). This makes the EDITOR true; the player
 * matches it from `data.objectFit` / `data.borderRadius`.
 *
 * Contract: the SLOT (`box.width × box.height` in design space) is fixed —
 * it is what serializes (`width × scaleX`, `height × scaleY`) and what the
 * player positions by. We fit the intrinsic image INTO that slot without
 * moving it:
 *   • fill    — independent scale to the slot (stretch). Legacy behaviour.
 *   • cover   — uniform scale to cover, then Fabric crop (`cropX`/`cropY`)
 *               so the over-hang is cut rather than overflowing the slot.
 *   • contain — uniform scale to fit; no crop. The image keeps its aspect
 *               and is letter/pillar-boxed inside the slot.
 * Radius is a rounded-`Rect` clipPath sized to the slot (relative to the
 * image), mirroring how the player applies CSS `border-radius`.
 */
export function applyImageFitAndRadius(
  image: fabric.FabricImage,
  box: { width: number; height: number },
  objectFit: ObjectFit,
  borderRadius: number,
): void {
  const intrinsicW = image.width || 1;
  const intrinsicH = image.height || 1;
  const slotW = box.width > 0 ? box.width : intrinsicW;
  const slotH = box.height > 0 ? box.height : intrinsicH;

  if (objectFit === 'fill') {
    // Stretch: independent scale, no crop, full intrinsic source.
    image.set({
      scaleX: slotW / intrinsicW,
      scaleY: slotH / intrinsicH,
      cropX: 0,
      cropY: 0,
      width: intrinsicW,
      height: intrinsicH,
    });
  } else if (objectFit === 'contain') {
    // Uniform scale to FIT inside the slot (no overflow, may letterbox).
    const scale = Math.min(slotW / intrinsicW, slotH / intrinsicH);
    image.set({
      scaleX: scale,
      scaleY: scale,
      cropX: 0,
      cropY: 0,
      width: intrinsicW,
      height: intrinsicH,
    });
  } else {
    // cover — uniform scale to COVER the slot, then crop the overhang so the
    // displayed (cropped) size equals the slot exactly. Fabric draws
    // `width × scaleX` from the source starting at `cropX` (in source px),
    // so we pick a uniform scale and a crop window centred on the image.
    const scale = Math.max(slotW / intrinsicW, slotH / intrinsicH);
    const cropW = Math.min(intrinsicW, slotW / scale);
    const cropH = Math.min(intrinsicH, slotH / scale);
    image.set({
      scaleX: scale,
      scaleY: scale,
      width: cropW,
      height: cropH,
      cropX: Math.max(0, (intrinsicW - cropW) / 2),
      cropY: Math.max(0, (intrinsicH - cropH) / 2),
    });
  }

  applyImageRadius(image, slotW, slotH, borderRadius);
}

/**
 * Apply (or clear) a rounded-rectangle clipPath sized to the displayed slot
 * so corners round in the editor exactly like the player's CSS
 * `border-radius`. The clip is non-absolute (moves/rotates with the image)
 * and sized in the image's LOCAL space (post-crop `width × scaleX`), so it
 * tracks the slot under any transform.
 */
function applyImageRadius(
  image: fabric.FabricImage,
  slotW: number,
  slotH: number,
  borderRadius: number,
): void {
  const radius = Number.isFinite(borderRadius) ? Math.max(0, borderRadius) : 0;
  if (radius <= 0) {
    image.set({ clipPath: undefined });
    return;
  }
  const scaleX = image.scaleX || 1;
  const scaleY = image.scaleY || 1;
  // The clipPath lives in the image's UNSCALED local coordinate space (Fabric
  // applies the object's own scale to its clipPath), so divide the
  // design-space slot + radius back out by the object scale.
  const localW = slotW / scaleX;
  const localH = slotH / scaleY;
  const localRx = Math.min(radius / scaleX, localW / 2);
  const localRy = Math.min(radius / scaleY, localH / 2);
  const clip = new fabric.Rect({
    width: localW,
    height: localH,
    rx: localRx,
    ry: localRy,
    originX: 'center',
    originY: 'center',
    left: 0,
    top: 0,
  });
  image.set({ clipPath: clip });
}

/**
 * Builds a synchronous placeholder image element without network I/O.
 * The actual pixel source is hydrated later via `loadSrc` which is
 * browser-only (uses `HTMLImageElement`). Tests assert structural state
 * (id, position, size, data fields) without triggering image loads.
 */
export function createImageElement(
  overrides: Partial<ImageElementProperties> & { id?: string } = {},
): { object: fabric.FabricImage; id: string; props: ImageElementProperties } {
  const props: ImageElementProperties = { ...DEFAULTS, ...overrides };

  const placeholder = new Image();
  const image = new fabric.FabricImage(placeholder, {
    left: props.x,
    top: props.y,
    width: props.width,
    height: props.height,
    angle: props.rotation,
    opacity: props.opacity,
  });
  image.set({
    scaleX: props.width / Math.max(1, image.width || props.width),
    scaleY: props.height / Math.max(1, image.height || props.height),
  });

  // Unbound image (no src yet): paint a visible placeholder panel so the
  // slot is discoverable on the white artboard. Authoring-only — stripped
  // from serialization (toObject override below) and cleared once real
  // pixels load (DesignEngine.setImageSrc).
  if (props.src.length === 0) {
    image.set({ backgroundColor: resolvePlaceholderFill() });
    installPlaceholderStripper(image);
  }

  const id = attachElementData(image, {
    id: overrides.id,
    name: props.name,
    elementType: ElementType.IMAGE,
    visible: props.visible,
    locked: props.locked,
  });

  // Seed the fit + radius contract onto `data` so it serializes via
  // `toObject(['data'])` and both renderers (editor crop/clip, player CSS)
  // read the same fields from frame zero. The properties panel updates
  // these, and `applyImageFitAndRadius` consumes them once pixels load.
  const data =
    (image as fabric.FabricImage & { data?: Record<string, unknown> }).data ??
    {};
  (image as fabric.FabricImage & { data?: Record<string, unknown> }).set({
    data: { ...data, objectFit: props.objectFit, borderRadius: props.borderRadius },
  });

  return { object: image, id, props };
}

/**
 * `backgroundColor` is a native FabricObject property and is emitted by
 * `toObject()` — which both serialization and history snapshots use. The
 * placeholder fill is editor chrome, not design data, so we override the
 * instance's `toObject` to drop `backgroundColor` from its output. The
 * override delegates to the prototype, then removes only that one key;
 * every load-bearing field (including `data`) is preserved. Once the
 * placeholder is cleared (real pixels loaded), the override becomes a
 * harmless no-op and is removed by {@link clearImagePlaceholder}.
 */
function installPlaceholderStripper(image: fabric.FabricImage): void {
  // Capture the (prototype) implementation before we shadow it with an own
  // property, then patch the instance. Fabric's `toObject` carries a complex
  // generic signature, so we assign through `unknown` to a narrowed shape —
  // a deliberate, contained monkey-patch (undone in clearImagePlaceholder).
  const original = image.toObject.bind(image) as unknown as (
    propertiesToInclude?: string[],
  ) => Record<string, unknown>;
  const patched = (propertiesToInclude?: string[]): Record<string, unknown> => {
    const out = original(propertiesToInclude);
    delete out.backgroundColor;
    return out;
  };
  (image as unknown as {
    toObject: (propertiesToInclude?: string[]) => Record<string, unknown>;
  }).toObject = patched;
}

/**
 * Remove the authoring-only placeholder fill from an image element and
 * undo the {@link installPlaceholderStripper} override. Called by the
 * engine after a real source has been loaded so the element serializes
 * and renders exactly like any other bound image. Safe to call on an
 * image that never had a placeholder.
 */
export function clearImagePlaceholder(image: fabric.FabricImage): void {
  if (image.backgroundColor) {
    image.set({ backgroundColor: '' });
  }
  // Drop the per-instance override so future toObject() calls go back to
  // the prototype implementation (no perpetual key deletion needed).
  if (Object.prototype.hasOwnProperty.call(image, 'toObject')) {
    delete (image as unknown as { toObject?: unknown }).toObject;
  }
}

/**
 * Preview-tier program (Wave 3) — the canvas-display invariant.
 *
 * `DesignEngine.setImageSrc`/`setImageSrcFromMedia`/`applyMediaUrlRefresh`
 * may load a smaller display-tier variant URL into the FabricImage's live
 * pixel buffer (via `obj.setSrc(variantUrl)`) instead of the full-resolution
 * original, to keep editing-session memory down. Fabric's own
 * `getSrc()`/`toObject()` read `src` straight off the loaded
 * `_originalElement` (see `fabric/src/shapes/Image.ts`), so WITHOUT this
 * override a `serialize()` taken after a variant load would persist the
 * *variant* URL as the design's canonical `src` — corrupting the DB record
 * (the variant is a signed, ~1h-TTL, lossy-compressed rendition, never
 * meant to be the source of truth) and silently degrading the player /
 * PNG-export paths, which both re-deserialize from that persisted `src`.
 *
 * This installs a per-instance `toObject` override (mirroring
 * {@link installPlaceholderStripper}) that force-overwrites the `src` key
 * in the serialized output with the CANONICAL original URL, regardless of
 * which URL is actually loaded into the pixel buffer. `data.src` is set to
 * the canonical URL by the caller directly (a plain field, no override
 * needed there). Call {@link clearCanonicalSrcOverride} whenever the
 * loaded URL and the canonical URL are the same again (no divergence to
 * hide) so a stale override never lingers on an object that no longer
 * needs one.
 */
export function installCanonicalSrcOverride(
  image: fabric.FabricImage,
  canonicalUrl: string,
): void {
  const original = image.toObject.bind(image) as unknown as (
    propertiesToInclude?: string[],
  ) => Record<string, unknown>;
  const patched = (propertiesToInclude?: string[]): Record<string, unknown> => {
    const out = original(propertiesToInclude);
    out.src = canonicalUrl;
    return out;
  };
  (image as unknown as {
    toObject: (propertiesToInclude?: string[]) => Record<string, unknown>;
  }).toObject = patched;
}

/**
 * Undo {@link installCanonicalSrcOverride}. Safe to call on an image that
 * never had the override installed (e.g. the loaded URL already equals the
 * canonical one, so no divergence was ever hidden).
 */
export function clearCanonicalSrcOverride(image: fabric.FabricImage): void {
  if (Object.prototype.hasOwnProperty.call(image, 'toObject')) {
    delete (image as unknown as { toObject?: unknown }).toObject;
  }
}
