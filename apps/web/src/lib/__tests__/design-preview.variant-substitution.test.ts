import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OPTIMIZED_IMAGE_WIDTHS,
  type DesignData,
  type MediaAsset,
  type OptimizedImageVariants,
} from '@vewport/shared-types';

/**
 * Preview-tier program W3 — the `getDesignPreviewUrl` list-fallback render
 * must substitute a small optimized variant for each bound image instead
 * of downloading N full-resolution originals, while the on-save capture
 * path (`useThumbnailCapture`, which calls `renderDesignDataToBlob`
 * WITHOUT `substituteVariants`) stays byte-for-byte unchanged.
 *
 * `DesignEngine` is mocked (heavy Fabric render). `pickDisplayVariantUrl`
 * is reimplemented here (NOT `importOriginal`-ed from the real package) —
 * pulling in the real `@vewport/design-engine` module transitively loads
 * `fabric` for zero benefit to this file (nothing here touches Fabric),
 * and that extra load was observed to push this file's first test past
 * vitest's default timeout under a loaded host. The reimplementation
 * mirrors `packages/design-engine/src/media-variant-picker.ts` exactly
 * (ascending walk over `OPTIMIZED_IMAGE_WIDTHS`, webp-then-avif) and is
 * covered independently by `packages/design-engine/test/media-variant-picker.spec.ts` —
 * this file only needs a stand-in with the SAME selection outcome.
 */

// A modest safety margin against host-wide contention in the full suite
// (unrelated to this file's own cost, which is now negligible — see the
// mock above). Does not change any assertion.
vi.setConfig({ testTimeout: 10_000 });

function pickDisplayVariantUrlForTest(
  variants: OptimizedImageVariants | null | undefined,
  targetWidthPx: number,
): string | null {
  const fromMap = (map: Partial<Record<number, string>> | undefined): string | null => {
    if (!map) return null;
    let largest: string | null = null;
    for (const w of OPTIMIZED_IMAGE_WIDTHS) {
      const url = map[w];
      if (typeof url !== 'string' || url.length === 0) continue;
      largest = url;
      if (w >= targetWidthPx) return url;
    }
    return largest;
  };
  if (!variants) return null;
  return fromMap(variants.webp) ?? fromMap(variants.avif);
}

const deserializeCalls = vi.hoisted(() => [] as DesignData[]);

vi.mock('@vewport/design-engine', () => {
  class FakeDesignEngine {
    constructor(_el: HTMLCanvasElement, _opts: unknown) {}
    async deserialize(data: DesignData): Promise<void> {
      deserializeCalls.push(data);
    }
    async exportAsImage(_type: string, _q?: number): Promise<Blob> {
      return new Blob(['x'], { type: 'image/jpeg' });
    }
    dispose(): void {}
  }
  return {
    DesignEngine: FakeDesignEngine,
    pickDisplayVariantUrl: pickDisplayVariantUrlForTest,
  };
});

const getMediaMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/media-api', () => ({ getMedia: getMediaMock }));

function imageObject(
  id: string,
  mediaId: string,
  src: string,
  width: number,
  scaleX = 1,
): Record<string, unknown> {
  return {
    type: 'Image',
    src,
    width,
    scaleX,
    data: { id, mediaId, src },
  };
}

function makeData(objects: unknown[]): DesignData {
  return {
    version: 1,
    width: 1920,
    height: 1080,
    backgroundColor: '#ffffff',
    canvasJSON: { version: '6.0.0', objects },
    layerConfig: [],
    animationConfig: {},
    animations: null,
    metadata: { lastModified: '2026-01-01T00:00:00.000Z', engineVersion: 'test' },
  } as unknown as DesignData;
}

function asset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: 'media-1',
    optimizedVariants: undefined,
    ...overrides,
  } as MediaAsset;
}

const VARIANTS: OptimizedImageVariants = {
  webp: {
    480: 'https://cdn.test/v-480.webp',
    1280: 'https://cdn.test/v-1280.webp',
    1920: 'https://cdn.test/v-1920.webp',
  },
};

function freshModule(): Promise<typeof import('../design-preview')> {
  vi.resetModules();
  return import('../design-preview');
}

// jsdom does not implement the object-URL APIs — stub them so
// `getDesignPreviewUrl`'s URL.createObjectURL(blob) call resolves.
let origCreateObjectURL: typeof URL.createObjectURL | undefined;
let origRevokeObjectURL: typeof URL.revokeObjectURL | undefined;

describe('design-preview: list-fallback variant substitution', () => {
  beforeEach(() => {
    deserializeCalls.length = 0;
    getMediaMock.mockReset();
    origCreateObjectURL = URL.createObjectURL;
    origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = (): string => 'blob:mock-url';
    URL.revokeObjectURL = (): void => {};
  });

  afterEach(() => {
    if (origCreateObjectURL) URL.createObjectURL = origCreateObjectURL;
    if (origRevokeObjectURL) URL.revokeObjectURL = origRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('getDesignPreviewUrl substitutes a sufficient variant for a bound image and never mutates the input DesignData', async () => {
    const { getDesignPreviewUrl } = await freshModule();
    getMediaMock.mockResolvedValue(asset({ id: 'media-1', optimizedVariants: VARIANTS }));

    // 1920-wide design-space box; at the 640/1920 ~0.333 render multiplier
    // the target is ~640px, so the 1280 rung must be picked (1280 >= 640,
    // and 480 is not sufficient).
    const original = makeData([imageObject('el-1', 'media-1', 'https://cdn.test/original.png', 1920)]);
    const originalObjectsSnapshot = JSON.stringify(original.canvasJSON);

    const url = await getDesignPreviewUrl(
      { id: 'd1', updatedAt: '2026-01-01T00:00:00Z', canvasData: original },
    );

    expect(url).toBe('blob:mock-url');
    expect(getMediaMock).toHaveBeenCalledTimes(1);
    expect(getMediaMock).toHaveBeenCalledWith('media-1');

    expect(deserializeCalls).toHaveLength(1);
    const rendered = deserializeCalls[0]!;
    const renderedObjects = (rendered.canvasJSON as { objects: Array<Record<string, unknown>> })
      .objects;
    expect(renderedObjects[0]?.src).toBe('https://cdn.test/v-1280.webp');
    expect((renderedObjects[0]?.data as Record<string, unknown>).src).toBe(
      'https://cdn.test/v-1280.webp',
    );

    // The CALLER's object must be untouched — same JSON as before the call.
    expect(JSON.stringify(original.canvasJSON)).toBe(originalObjectsSnapshot);
  });

  it('falls back to the original src when the asset has no optimizedVariants manifest', async () => {
    const { getDesignPreviewUrl } = await freshModule();
    getMediaMock.mockResolvedValue(asset({ id: 'media-1', optimizedVariants: undefined }));

    const data = makeData([imageObject('el-1', 'media-1', 'https://cdn.test/original.png', 1920)]);
    await getDesignPreviewUrl({ id: 'd2', updatedAt: '2026-01-01T00:00:00Z', canvasData: data });

    const rendered = deserializeCalls[0]!;
    const renderedObjects = (rendered.canvasJSON as { objects: Array<Record<string, unknown>> })
      .objects;
    expect(renderedObjects[0]?.src).toBe('https://cdn.test/original.png');
  });

  it('falls back to the original src when the media lookup fails', async () => {
    const { getDesignPreviewUrl } = await freshModule();
    getMediaMock.mockRejectedValue(new Error('403 Forbidden'));

    const data = makeData([imageObject('el-1', 'media-1', 'https://cdn.test/original.png', 1920)]);
    const url = await getDesignPreviewUrl({
      id: 'd3',
      updatedAt: '2026-01-01T00:00:00Z',
      canvasData: data,
    });

    // A per-asset lookup failure degrades that element, not the whole render.
    expect(url).toBe('blob:mock-url');
    const rendered = deserializeCalls[0]!;
    const renderedObjects = (rendered.canvasJSON as { objects: Array<Record<string, unknown>> })
      .objects;
    expect(renderedObjects[0]?.src).toBe('https://cdn.test/original.png');
  });

  it('fetches each unique mediaId once even when multiple elements share it', async () => {
    const { getDesignPreviewUrl } = await freshModule();
    getMediaMock.mockResolvedValue(asset({ id: 'media-1', optimizedVariants: VARIANTS }));

    const data = makeData([
      imageObject('el-1', 'media-1', 'https://cdn.test/a.png', 1920),
      imageObject('el-2', 'media-1', 'https://cdn.test/b.png', 1920),
    ]);
    await getDesignPreviewUrl({ id: 'd4', updatedAt: '2026-01-01T00:00:00Z', canvasData: data });

    expect(getMediaMock).toHaveBeenCalledTimes(1);
    const rendered = deserializeCalls[0]!;
    const renderedObjects = (rendered.canvasJSON as { objects: Array<Record<string, unknown>> })
      .objects;
    expect(renderedObjects[0]?.src).toBe('https://cdn.test/v-1280.webp');
    expect(renderedObjects[1]?.src).toBe('https://cdn.test/v-1280.webp');
  });

  it('a design with no media-bound images never calls getMedia', async () => {
    const { getDesignPreviewUrl } = await freshModule();
    const data = makeData([{ type: 'Rect', data: { id: 'el-1' } }]);
    await getDesignPreviewUrl({ id: 'd5', updatedAt: '2026-01-01T00:00:00Z', canvasData: data });
    expect(getMediaMock).not.toHaveBeenCalled();
  });
});

describe('design-preview: on-save capture path is unaffected', () => {
  beforeEach(() => {
    deserializeCalls.length = 0;
    getMediaMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renderDesignDataToBlob WITHOUT substituteVariants never calls getMedia and renders the original src verbatim', async () => {
    const { renderDesignDataToBlob, PREVIEW_MAX_EDGE } = await freshModule();
    const data = makeData([imageObject('el-1', 'media-1', 'https://cdn.test/original.png', 1920)]);

    await renderDesignDataToBlob(data, { format: 'png', maxLongEdge: PREVIEW_MAX_EDGE });

    expect(getMediaMock).not.toHaveBeenCalled();
    expect(deserializeCalls).toHaveLength(1);
    const renderedObjects = (
      deserializeCalls[0]!.canvasJSON as { objects: Array<Record<string, unknown>> }
    ).objects;
    expect(renderedObjects[0]?.src).toBe('https://cdn.test/original.png');
  });
});
