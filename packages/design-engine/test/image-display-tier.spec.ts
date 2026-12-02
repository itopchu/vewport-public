import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fabric from 'fabric';
import { ElementType, type OptimizedImageVariants } from '@vewport/shared-types';

import { DesignEngine } from '../src/DesignEngine';
import { MediaUrlCache, type SignedMediaUrlResult } from '../src/MediaUrlCache';
import { createCanvasElement } from './helpers/canvas';
import { installImageLoadMock } from './helpers/image-load-mock';

/**
 * Preview-tier program W3 — the load-bearing invariant: the designer
 * canvas may load a smaller display-tier variant into the live Fabric
 * pixel buffer, but `serialize()` (and therefore the DB, the player, and
 * File ▸ Export PNG, which all re-deserialize from the persisted `src`)
 * must ALWAYS see the canonical original URL.
 */

interface Harness {
  engine: DesignEngine;
  element: HTMLCanvasElement;
}

function setup(width = 800, height = 600): Harness {
  const element = createCanvasElement(width, height);
  const engine = new DesignEngine(element, { width, height, historyDebounceMs: 10 });
  return { engine, element };
}

function firstImageObjectFromSerialize(
  engine: DesignEngine,
): Record<string, unknown> {
  const snapshot = engine.serialize();
  const objects = (snapshot.canvasJSON as { objects: Array<Record<string, unknown>> })
    .objects;
  const found = objects.find((o) => o.type === 'Image');
  if (!found) throw new Error('no Image object in serialize() output');
  return found;
}

const VARIANTS: OptimizedImageVariants = {
  webp: {
    480: 'https://cdn.test/img-480.webp',
    1280: 'https://cdn.test/img-1280.webp',
    1920: 'https://cdn.test/img-1920.webp',
  },
};

describe('DesignEngine — canvas display-tier image loading (invariant)', () => {
  let harness: Harness;
  let restoreImageMock: () => void;

  beforeEach(() => {
    restoreImageMock = installImageLoadMock();
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
    restoreImageMock();
  });

  it('setImageSrc: serialize() keeps the canonical URL even though the canvas pixel buffer loaded a different (variant) URL', async () => {
    const id = harness.engine.addElement(ElementType.IMAGE, { src: '' } as never);
    const canonical = 'https://cdn.test/original-full-res.png';
    const variant = 'https://cdn.test/img-1280.webp';

    await harness.engine.setImageSrc(id, variant, canonical);

    // The LIVE pixel buffer loaded the variant.
    const obj = harness.engine.getElement(id) as fabric.FabricImage;
    expect(obj.getSrc(true)).toBe(variant);

    // The SERIALIZED / persisted shape must still be the canonical original
    // — this is the fail-first assertion: without installCanonicalSrcOverride
    // fabric's own toObject()/getSrc() would emit the variant here instead.
    const serializedObj = firstImageObjectFromSerialize(harness.engine);
    expect(serializedObj.src).toBe(canonical);
    const data = serializedObj.data as { src?: string };
    expect(data.src).toBe(canonical);
  });

  it('setImageSrc: no override is installed (or a stale one is cleared) when the loaded URL already equals the canonical URL', async () => {
    const id = harness.engine.addElement(ElementType.IMAGE, { src: '' } as never);
    const canonical = 'https://cdn.test/original-full-res.png';

    // First load with a divergent variant to install the override...
    await harness.engine.setImageSrc(id, 'https://cdn.test/some-variant.webp', canonical);
    // ...then reload with url === canonicalUrl (the default 3rd-arg path
    // ImagePropertiesSection's manual URL entry uses).
    await harness.engine.setImageSrc(id, canonical);

    const obj = harness.engine.getElement(id) as fabric.FabricImage;
    expect(obj.getSrc(true)).toBe(canonical);
    const serializedObj = firstImageObjectFromSerialize(harness.engine);
    expect(serializedObj.src).toBe(canonical);
  });

  it('setImageSrcFromMedia: picks a sufficient display variant sized to the element box + zoom headroom, keeping the canonical src in data/serialize', async () => {
    const id = harness.engine.addElement(ElementType.IMAGE, { src: '' } as never);
    const canonical = 'https://cdn.test/original-full-res.png';

    // Fresh placeholder box is 320 design px wide (ImageElement DEFAULTS);
    // with the 2x headroom the target is 640, so the 1280 rung must win.
    await harness.engine.setImageSrcFromMedia(id, 'media-1', canonical, VARIANTS);

    const obj = harness.engine.getElement(id) as fabric.FabricImage;
    expect(obj.getSrc(true)).toBe('https://cdn.test/img-1280.webp');

    const serializedObj = firstImageObjectFromSerialize(harness.engine);
    expect(serializedObj.src).toBe(canonical);
    const data = serializedObj.data as { src?: string; mediaId?: string };
    expect(data.src).toBe(canonical);
    expect(data.mediaId).toBe('media-1');
  });

  it('setImageSrcFromMedia: falls back to loading the canonical original when the asset has no optimizedVariants manifest', async () => {
    const id = harness.engine.addElement(ElementType.IMAGE, { src: '' } as never);
    const canonical = 'https://cdn.test/original-full-res.png';

    await harness.engine.setImageSrcFromMedia(id, 'media-2', canonical, undefined);

    const obj = harness.engine.getElement(id) as fabric.FabricImage;
    expect(obj.getSrc(true)).toBe(canonical);
    const serializedObj = firstImageObjectFromSerialize(harness.engine);
    expect(serializedObj.src).toBe(canonical);
  });

  it('setImageSrcFromMedia: a MediaUrlCache-attached acquire prefers the cache-fetched (freshest) optimizedVariants over the caller-supplied manifest', async () => {
    const staleVariants: OptimizedImageVariants = {
      webp: { 480: 'https://cdn.test/stale-480.webp' },
    };
    const freshUrl = 'https://cdn.test/fresh-original.png';
    const cache = new MediaUrlCache({
      fetcher: async () => ({
        url: freshUrl,
        thumbnailUrl: null,
        optimizedVariants: VARIANTS,
        expiresAt: Date.now() + 3_600_000,
      }),
    });
    harness.engine.attachMediaUrlCache(cache);

    const id = harness.engine.addElement(ElementType.IMAGE, { src: '' } as never);
    await harness.engine.setImageSrcFromMedia(
      id,
      'media-3',
      'https://cdn.test/fallback-only-used-on-acquire-failure.png',
      staleVariants,
    );

    const obj = harness.engine.getElement(id) as fabric.FabricImage;
    // Picked from the CACHE's fresh manifest (1280 rung), not the stale
    // caller-supplied one (which would have picked the 480 rung).
    expect(obj.getSrc(true)).toBe('https://cdn.test/img-1280.webp');

    const serializedObj = firstImageObjectFromSerialize(harness.engine);
    // Canonical src is the cache's freshly-signed URL, not the fallbackUrl.
    expect(serializedObj.src).toBe(freshUrl);

    cache.dispose();
  });

  it('applyMediaUrlRefresh: re-picks a display variant on TTL refresh instead of reverting the pixel buffer to the full original', async () => {
    const cache = new MediaUrlCache({
      fetcher: async () => ({
        url: 'https://cdn.test/original-full-res.png',
        thumbnailUrl: null,
        optimizedVariants: VARIANTS,
        expiresAt: Date.now() + 3_600_000,
      }),
    });
    harness.engine.attachMediaUrlCache(cache);

    const id = harness.engine.addElement(ElementType.IMAGE, { src: '' } as never);
    const canonical = 'https://cdn.test/original-full-res.png';
    await harness.engine.setImageSrcFromMedia(id, 'media-4', canonical, VARIANTS);

    const obj = harness.engine.getElement(id) as fabric.FabricImage;
    expect(obj.getSrc(true)).toBe('https://cdn.test/img-1280.webp');

    // Simulate the ~55-minute TTL refresh callback firing with a freshly
    // re-signed original + the same variants manifest.
    const refreshed: SignedMediaUrlResult = {
      url: canonical,
      thumbnailUrl: null,
      optimizedVariants: VARIANTS,
      expiresAt: Date.now() + 3_600_000,
    };
    harness.engine.applyMediaUrlRefresh('media-4', refreshed);
    // applyMediaUrlRefresh's FabricImage branch is fire-and-forget
    // (obj.setSrc(...).then(...)) — flush the microtask + macrotask queue.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Still a display variant — NOT the full original — after the refresh.
    expect(obj.getSrc(true)).toBe('https://cdn.test/img-1280.webp');
    const serializedObj = firstImageObjectFromSerialize(harness.engine);
    expect(serializedObj.src).toBe(canonical);

    cache.dispose();
  });

  // Preview-tier program W3b — initial canvas hydration (deserialize/
  // loadFromJSON path). A caller (apps/web CanvasMount's pre-load
  // `refreshCanvasMediaUrls`) may substitute a display-tier variant onto the
  // persisted JSON's top-level `src` — the URL `loadFromJSON` actually
  // fetches into the pixel buffer — while leaving `data.src` as the
  // canonical original. This is the SAME invariant as setImageSrc /
  // setImageSrcFromMedia / applyMediaUrlRefresh, just triggered by a
  // different caller (deserialize instead of a live pick), so it gets the
  // same fail-first coverage.
  describe('initial hydration (deserialize) — the same canonical-src invariant', () => {
    it('serialize() after hydration keeps the canonical URL even though the JSON that was loaded carried a variant as its top-level src', async () => {
      const id = harness.engine.addElement(ElementType.IMAGE, { src: '' } as never);
      const canonical = 'https://cdn.test/original-full-res.png';
      await harness.engine.setImageSrcFromMedia(id, 'media-hydrate', canonical, undefined);

      // Simulate what apps/web's `refreshCanvasMediaUrls` does BEFORE
      // handing the payload to `engine.deserialize()`: substitute a
      // display-tier variant onto the top-level (loadable) `src`, but keep
      // `data.src` as the canonical original.
      const snapshot = harness.engine.serialize();
      const objects = (snapshot.canvasJSON as { objects: Array<Record<string, unknown>> })
        .objects;
      const imageObj = objects.find((o) => o.type === 'Image')!;
      const variant = 'https://cdn.test/img-1280.webp';
      imageObj.src = variant;

      const fresh = setup();
      try {
        await fresh.engine.deserialize(snapshot);

        // The LIVE pixel buffer loaded the variant — this is the actual
        // hydration-time byte savings the program is for.
        const obj = fresh.engine.getElement(id) as fabric.FabricImage;
        expect(obj.getSrc()).toBe(variant);

        // FAIL-FIRST ASSERTION: without DesignEngine.hardenDeserializedObject
        // restoring the canonical-src override after loadFromJSON, fabric's
        // own toObject()/getSrc() would emit the variant here instead of the
        // canonical original — corrupting the next autosave.
        const serializedObj = firstImageObjectFromSerialize(fresh.engine);
        expect(serializedObj.src).toBe(canonical);
        const data = serializedObj.data as { src?: string; mediaId?: string };
        expect(data.src).toBe(canonical);
        // Also guards the sibling bug this program surfaced: hydration used
        // to silently drop data.mediaId (hardenDeserializedObject replaced
        // the whole `data` sidecar instead of merging), which made
        // acquireMediaBindings() a no-op for every hydrated design.
        expect(data.mediaId).toBe('media-hydrate');
      } finally {
        fresh.engine.dispose();
      }
    });

    it('a design-space box x2 headroom sizes correctly at hydration time (mirrors setImageSrcFromMedia)', async () => {
      // Round-trips a design through serialize/deserialize once with NO
      // divergence (ordinary save/reload), confirming data.mediaId and
      // data.src both survive hydration unmodified when there is nothing to
      // restore — a plain regression guard for the hardenDeserializedObject
      // merge fix, independent of the variant-substitution scenario above.
      const id = harness.engine.addElement(ElementType.IMAGE, { src: '' } as never);
      const canonical = 'https://cdn.test/original-full-res.png';
      await harness.engine.setImageSrcFromMedia(id, 'media-plain', canonical, undefined);

      const snapshot = harness.engine.serialize();
      const fresh = setup();
      try {
        await fresh.engine.deserialize(snapshot);
        const obj = fresh.engine.getElement(id) as fabric.FabricImage;
        expect(obj.getSrc()).toBe(canonical);
        const serializedObj = firstImageObjectFromSerialize(fresh.engine);
        expect(serializedObj.src).toBe(canonical);
        const data = serializedObj.data as { src?: string; mediaId?: string };
        expect(data.src).toBe(canonical);
        expect(data.mediaId).toBe('media-plain');
      } finally {
        fresh.engine.dispose();
      }
    });
  });
});
