import type { DesignData } from '@vewport/shared-types';
import {
  displayTargetWidthPx,
  pickDisplayVariantUrl,
} from '@vewport/design-engine';
import type { SignedMediaUrl } from '@/lib/signed-media-url';

/**
 * Pre-hydration signed-URL refresh + display-tier variant substitution.
 *
 * The persisted `canvasJSON` stores each media element's `src` as a signed
 * private-bucket URL with a ~1 h TTL. Fabric v6's `loadFromJSON` enlivens all
 * objects through a single `Promise.all` — ONE expired/403'ing image rejects
 * the ENTIRE load and the designer canvas comes up empty. The post-load
 * refresh (`acquireMediaBindings`) runs too late to prevent that, so this
 * helper swaps in fresh signed URLs BEFORE the data ever reaches the loader.
 *
 * Preview-tier program W3b — initial canvas hydration. `fetcher`'s resolved
 * {@link SignedMediaUrl} carries a freshly-signed `optimizedVariants`
 * manifest; when present, the top-level `src` (the one `loadFromJSON`
 * actually downloads into the Fabric pixel buffer) is swapped to a
 * sufficient display-tier variant sized to the element's PERSISTED
 * design-space box, via the same `displayTargetWidthPx`/
 * `pickDisplayVariantUrl` box-size + 2x-zoom-headroom mechanism
 * `DesignEngine.setImageSrcFromMedia`/`applyMediaUrlRefresh` already use for
 * a fresh media pick and the 55-min TTL refresh — no new tradeoff, just the
 * same accepted one applied to the load that used to be full-resolution.
 * `data.src` always stays the canonical (freshly-signed) ORIGINAL —
 * `DesignEngine.hardenDeserializedObject` detects the resulting divergence
 * after `loadFromJSON` and installs the canonical-src override so
 * `serialize()` still emits the true original, never the variant.
 *
 * Guarantees:
 *  - never mutates the input `data` (substitutions happen on a clone);
 *  - never throws — a per-asset refresh failure keeps that element's
 *    original `src` (worst case is the historical behaviour, which the
 *    `hydrationFailed` guard in CanvasMount now contains);
 *  - one fetch per unique `mediaId`, deduplicated further by the
 *    queryClient-backed fetcher shared with `MediaUrlCache`;
 *  - an element with no usable box size (missing/zero `width`) or an asset
 *    with no `optimizedVariants` manifest falls back to loading the
 *    canonical original, exactly like before this program.
 */
export async function refreshCanvasMediaUrls(
  data: DesignData,
  fetcher: (mediaId: string) => Promise<SignedMediaUrl>,
): Promise<DesignData> {
  const canvasJSON = data.canvasJSON as Record<string, unknown> | undefined;
  if (!canvasJSON || !Array.isArray(canvasJSON.objects)) return data;

  const probe: MediaRef[] = [];
  collectMediaRefs(canvasJSON.objects, probe);
  if (probe.length === 0) return data;

  const cloned = structuredClone(data);
  const refs: MediaRef[] = [];
  collectMediaRefs(
    (cloned.canvasJSON as Record<string, unknown>).objects,
    refs,
  );

  const uniqueIds = Array.from(new Set(refs.map((ref) => ref.mediaId)));
  const fresh = new Map<string, SignedMediaUrl>();
  await Promise.all(
    uniqueIds.map(async (mediaId) => {
      try {
        fresh.set(mediaId, await fetcher(mediaId));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        // eslint-disable-next-line no-console
        console.warn(
          '[canvas-media-refresh] refresh failed for ' +
            mediaId +
            ': ' +
            message,
        );
      }
    }),
  );
  if (fresh.size === 0) return data;

  for (const ref of refs) {
    const result = fresh.get(ref.mediaId);
    if (!result) continue;
    const canonicalUrl = result.url;
    const targetWidthPx = displayVariantTargetWidthPx(ref.obj);
    const variantUrl =
      targetWidthPx !== undefined
        ? pickDisplayVariantUrl(result.optimizedVariants ?? null, targetWidthPx)
        : null;
    ref.obj.src = variantUrl ?? canonicalUrl;
    if (typeof ref.data.src === 'string') {
      ref.data.src = canonicalUrl;
    }
  }
  return cloned;
}

/**
 * The design-space box width (persisted `width * scaleX`) to size a
 * display-tier variant pick against, or `undefined` when the serialized
 * object carries no usable (positive, finite) `width` — e.g. a non-image
 * media ref, or a legacy record missing the field — so the caller falls
 * back to the canonical original.
 */
function displayVariantTargetWidthPx(
  obj: Record<string, unknown>,
): number | undefined {
  const width = obj.width;
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
    return undefined;
  }
  const scaleX =
    typeof obj.scaleX === 'number' && Number.isFinite(obj.scaleX)
      ? obj.scaleX
      : 1;
  return displayTargetWidthPx(width * scaleX);
}

/**
 * One serialized Fabric object that binds a media asset (`data.mediaId`)
 * to a loadable `src`. Exported so other canvasJSON walkers (e.g. the
 * design-preview list-fallback's variant substitution) can reuse the same
 * matching contract instead of re-implementing the recursive walk.
 */
export interface MediaRef {
  /** The serialized Fabric object carrying the loadable `src`. */
  obj: Record<string, unknown>;
  /** The object's `data` sidecar (holds `mediaId` and optionally `src`). */
  data: Record<string, unknown>;
  mediaId: string;
}

/** Walks a serialized Fabric object list (recursing through group children)
 *  and collects every entry that binds a media asset (`data.mediaId`) to a
 *  loadable `src`. */
export function collectMediaRefs(objects: unknown, out: MediaRef[]): void {
  if (!Array.isArray(objects)) return;
  for (const entry of objects) {
    if (typeof entry !== 'object' || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const data =
      typeof obj.data === 'object' && obj.data !== null
        ? (obj.data as Record<string, unknown>)
        : null;
    if (
      data &&
      typeof data.mediaId === 'string' &&
      data.mediaId.length > 0 &&
      typeof obj.src === 'string'
    ) {
      out.push({ obj, data, mediaId: data.mediaId });
    }
    if (Array.isArray(obj.objects)) {
      collectMediaRefs(obj.objects, out);
    }
  }
}
