import { describe, expect, it, vi } from 'vitest';
import { DESIGN_DATA_VERSION } from '@vewport/shared-types';
import type { DesignData, OptimizedImageVariants } from '@vewport/shared-types';
import { refreshCanvasMediaUrls } from '../canvas-media-refresh';
import type { SignedMediaUrl } from '@/lib/signed-media-url';

function makeDesignData(objects: unknown[]): DesignData {
  return {
    version: DESIGN_DATA_VERSION,
    width: 1920,
    height: 1080,
    backgroundColor: '#ffffff',
    canvasJSON: { version: '6.0.0', objects },
    layerConfig: [],
    animationConfig: {},
    animations: null,
    metadata: {
      lastModified: '2026-01-01T00:00:00.000Z',
      engineVersion: 'test',
    },
  };
}

function makeFetcher(
  urls: Record<string, string>,
): (mediaId: string) => Promise<SignedMediaUrl> {
  return vi.fn(async (mediaId: string): Promise<SignedMediaUrl> => {
    const url = urls[mediaId];
    if (!url) throw new Error('403 Forbidden');
    return { url, thumbnailUrl: null, expiresAt: Date.now() + 3_600_000 };
  });
}

function imageObject(
  mediaId: string,
  src: string,
  box: { width?: number; scaleX?: number } = {},
): Record<string, unknown> {
  return {
    type: 'Image',
    src,
    ...(box.width !== undefined ? { width: box.width } : {}),
    ...(box.scaleX !== undefined ? { scaleX: box.scaleX } : {}),
    data: { id: 'el-' + mediaId, mediaId, src },
  };
}

const VARIANTS: OptimizedImageVariants = {
  webp: {
    480: 'https://cdn.test/img-480.webp',
    1280: 'https://cdn.test/img-1280.webp',
    1920: 'https://cdn.test/img-1920.webp',
  },
};

describe('refreshCanvasMediaUrls', () => {
  it('substitutes a fresh signed URL into src and data.src', async () => {
    const data = makeDesignData([
      imageObject('m1', 'https://cdn.test/expired-1?sig=old'),
    ]);
    const fetcher = makeFetcher({ m1: 'https://cdn.test/fresh-1?sig=new' });

    const result = await refreshCanvasMediaUrls(data, fetcher);

    const objects = (result.canvasJSON as { objects: Array<Record<string, unknown>> })
      .objects;
    expect(objects[0]?.src).toBe('https://cdn.test/fresh-1?sig=new');
    expect((objects[0]?.data as Record<string, unknown>).src).toBe(
      'https://cdn.test/fresh-1?sig=new',
    );
  });

  it('never mutates the input data', async () => {
    const data = makeDesignData([
      imageObject('m1', 'https://cdn.test/expired-1?sig=old'),
    ]);
    const fetcher = makeFetcher({ m1: 'https://cdn.test/fresh-1?sig=new' });

    const result = await refreshCanvasMediaUrls(data, fetcher);

    const originalObjects = (
      data.canvasJSON as { objects: Array<Record<string, unknown>> }
    ).objects;
    expect(result).not.toBe(data);
    expect(originalObjects[0]?.src).toBe('https://cdn.test/expired-1?sig=old');
    expect((originalObjects[0]?.data as Record<string, unknown>).src).toBe(
      'https://cdn.test/expired-1?sig=old',
    );
  });

  it('recurses into group children', async () => {
    const data = makeDesignData([
      {
        type: 'Group',
        objects: [imageObject('m2', 'https://cdn.test/expired-2?sig=old')],
      },
    ]);
    const fetcher = makeFetcher({ m2: 'https://cdn.test/fresh-2?sig=new' });

    const result = await refreshCanvasMediaUrls(data, fetcher);

    const group = (
      result.canvasJSON as { objects: Array<Record<string, unknown>> }
    ).objects[0] as { objects: Array<Record<string, unknown>> };
    expect(group.objects[0]?.src).toBe('https://cdn.test/fresh-2?sig=new');
  });

  it('fetches once per unique mediaId', async () => {
    const data = makeDesignData([
      imageObject('m1', 'https://cdn.test/a?sig=old'),
      imageObject('m1', 'https://cdn.test/b?sig=old'),
    ]);
    const fetcher = makeFetcher({ m1: 'https://cdn.test/fresh?sig=new' });

    const result = await refreshCanvasMediaUrls(data, fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
    const objects = (
      result.canvasJSON as { objects: Array<Record<string, unknown>> }
    ).objects;
    expect(objects[0]?.src).toBe('https://cdn.test/fresh?sig=new');
    expect(objects[1]?.src).toBe('https://cdn.test/fresh?sig=new');
  });

  it('keeps the original src when the refresh fetch fails, without throwing', async () => {
    const data = makeDesignData([
      imageObject('gone', 'https://cdn.test/expired?sig=old'),
      imageObject('m1', 'https://cdn.test/other?sig=old'),
    ]);
    // 'gone' rejects (403); 'm1' succeeds — the failure must not poison it.
    const fetcher = makeFetcher({ m1: 'https://cdn.test/fresh?sig=new' });

    const result = await refreshCanvasMediaUrls(data, fetcher);

    const objects = (
      result.canvasJSON as { objects: Array<Record<string, unknown>> }
    ).objects;
    expect(objects[0]?.src).toBe('https://cdn.test/expired?sig=old');
    expect(objects[1]?.src).toBe('https://cdn.test/fresh?sig=new');
  });

  it('returns the input untouched when no element binds media', async () => {
    const data = makeDesignData([
      { type: 'Rect', data: { id: 'el-1' } },
      { type: 'Textbox', text: 'hello', data: { id: 'el-2' } },
      // mediaId without a loadable src — nothing to refresh.
      { type: 'Rect', data: { id: 'el-3', mediaId: 'm9' } },
    ]);
    const fetcher = makeFetcher({});

    const result = await refreshCanvasMediaUrls(data, fetcher);

    expect(result).toBe(data);
    expect(fetcher).not.toHaveBeenCalled();
  });

  // Preview-tier program W3b — initial canvas hydration loads a
  // display-tier variant into the loadable `src` (sized to the element's
  // persisted box, 2x zoom headroom — same mechanism `setImageSrcFromMedia`
  // / `applyMediaUrlRefresh` already use), while `data.src` stays the
  // canonical original for `DesignEngine` to restore after `loadFromJSON`.
  describe('display-tier variant substitution (W3b)', () => {
    it('substitutes a sufficient variant into src, keeping data.src as the canonical fresh original', async () => {
      // 320 design-px box x2 headroom = 640 target -> the 1280 rung wins
      // (mirrors packages/design-engine/test/image-display-tier.spec.ts).
      const data = makeDesignData([
        imageObject('m1', 'https://cdn.test/expired-1?sig=old', { width: 320 }),
      ]);
      const fetcher = vi.fn(async (): Promise<SignedMediaUrl> => ({
        url: 'https://cdn.test/fresh-original.png',
        thumbnailUrl: null,
        optimizedVariants: VARIANTS,
        expiresAt: Date.now() + 3_600_000,
      }));

      const result = await refreshCanvasMediaUrls(data, fetcher);

      const objects = (
        result.canvasJSON as { objects: Array<Record<string, unknown>> }
      ).objects;
      expect(objects[0]?.src).toBe('https://cdn.test/img-1280.webp');
      expect((objects[0]?.data as Record<string, unknown>).src).toBe(
        'https://cdn.test/fresh-original.png',
      );
    });

    it('sizes the target width against width * scaleX, not the intrinsic width alone', async () => {
      // 480 * 2 (scaleX) = 960 design-px box x2 headroom = 1920 target ->
      // the 1920 rung wins, not the 1280 rung a bare width=480 would pick.
      const data = makeDesignData([
        imageObject('m1', 'https://cdn.test/expired-1?sig=old', {
          width: 480,
          scaleX: 2,
        }),
      ]);
      const fetcher = vi.fn(async (): Promise<SignedMediaUrl> => ({
        url: 'https://cdn.test/fresh-original.png',
        thumbnailUrl: null,
        optimizedVariants: VARIANTS,
        expiresAt: Date.now() + 3_600_000,
      }));

      const result = await refreshCanvasMediaUrls(data, fetcher);

      const objects = (
        result.canvasJSON as { objects: Array<Record<string, unknown>> }
      ).objects;
      expect(objects[0]?.src).toBe('https://cdn.test/img-1920.webp');
    });

    it('falls back to the canonical original when the asset has no optimizedVariants manifest', async () => {
      const data = makeDesignData([
        imageObject('m1', 'https://cdn.test/expired-1?sig=old', { width: 320 }),
      ]);
      const fetcher = vi.fn(async (): Promise<SignedMediaUrl> => ({
        url: 'https://cdn.test/fresh-original.png',
        thumbnailUrl: null,
        expiresAt: Date.now() + 3_600_000,
      }));

      const result = await refreshCanvasMediaUrls(data, fetcher);

      const objects = (
        result.canvasJSON as { objects: Array<Record<string, unknown>> }
      ).objects;
      expect(objects[0]?.src).toBe('https://cdn.test/fresh-original.png');
      expect((objects[0]?.data as Record<string, unknown>).src).toBe(
        'https://cdn.test/fresh-original.png',
      );
    });

    it('falls back to the canonical original when the serialized object has no usable width', async () => {
      const data = makeDesignData([
        imageObject('m1', 'https://cdn.test/expired-1?sig=old'),
      ]);
      const fetcher = vi.fn(async (): Promise<SignedMediaUrl> => ({
        url: 'https://cdn.test/fresh-original.png',
        thumbnailUrl: null,
        optimizedVariants: VARIANTS,
        expiresAt: Date.now() + 3_600_000,
      }));

      const result = await refreshCanvasMediaUrls(data, fetcher);

      const objects = (
        result.canvasJSON as { objects: Array<Record<string, unknown>> }
      ).objects;
      expect(objects[0]?.src).toBe('https://cdn.test/fresh-original.png');
    });
  });
});
