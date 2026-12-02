import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaType } from '@vewport/shared-types';
import {
  buildTileImageSet,
  MediaPlacementRenderer,
  pickSingleTileUrl,
} from '../media-placement';
import type { RendererOptimizedVariants } from '../../types';

/**
 * MediaPlacementRenderer × preview-tier program W2a.
 *
 * A composition media placement's box can be a 71×40 playlist chip or a
 * 3840px-wide kiosk panel referencing the SAME MediaAsset — both fetching
 * the full-resolution original was the gap this closes. These tests pin the
 * SELECTION contract on top of the shared `elements/image-variants` helper
 * (already covered end-to-end for the design-canvas `<picture>` path by
 * `__tests__/image-srcset.spec.ts`):
 *
 *  - the plain `<img>` fit modes emit a `<picture>` (avif-before-webp
 *    `<source>`s + `sizes` from the placement's box width) exactly like
 *    `elements/image.ts`, falling back to the original `url` on the inner
 *    `<img>`;
 *  - the `tile` fit mode (no `<picture>` analogue) emits an `image-set()`
 *    CSS value picking the smallest sufficient rung ≥ box-width × DPR per
 *    format, falling back to the plain `url()` when unsupported/absent;
 *  - either path is a byte-identical no-op when `optimizedVariants` is
 *    absent or `boxWidthPx` is omitted — the pre-W2a DOM shape.
 */

const ORIGINAL_URL = 'https://signed/raw/photo.jpg';

const VARIANTS: RendererOptimizedVariants = {
  webp: {
    480: 'https://cdn.example/optimized/photo/480w.webp',
    768: 'https://cdn.example/optimized/photo/768w.webp',
    1280: 'https://cdn.example/optimized/photo/1280w.webp',
    1920: 'https://cdn.example/optimized/photo/1920w.webp',
  },
  avif: {
    480: 'https://cdn.example/optimized/photo/480w.avif',
    768: 'https://cdn.example/optimized/photo/768w.avif',
    1280: 'https://cdn.example/optimized/photo/1280w.avif',
    1920: 'https://cdn.example/optimized/photo/1920w.avif',
  },
};

function makeRenderer(mount: HTMLElement): MediaPlacementRenderer {
  return new MediaPlacementRenderer({
    mount,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

describe('MediaPlacementRenderer — preview-tier selection (W2a)', () => {
  let mount: HTMLElement;
  let dprSpy: ReturnType<typeof vi.spyOn> | null;

  beforeEach(() => {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dprSpy = null;
  });

  afterEach(() => {
    mount.remove();
    dprSpy?.mockRestore();
  });

  describe('plain fit modes → <picture>', () => {
    it('emits <picture> with avif-before-webp <source>s + sizes from a small box (71px chip)', () => {
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        fitMode: 'cover',
        optimizedVariants: VARIANTS,
        boxWidthPx: 71,
      });

      const picture = mount.querySelector('picture');
      expect(picture).not.toBeNull();
      const sources = Array.from(picture?.querySelectorAll('source') ?? []);
      expect(sources).toHaveLength(2);
      // avif first — browsers pick the FIRST matching <source>.
      expect(sources[0]?.getAttribute('type')).toBe('image/avif');
      expect(sources[1]?.getAttribute('type')).toBe('image/webp');
      for (const source of sources) {
        expect(source.getAttribute('sizes')).toBe('71px');
      }
      const webpSrcset = sources[1]?.getAttribute('srcset');
      expect(webpSrcset).toContain('480w.webp 480w');
      expect(webpSrcset).toContain('1920w.webp 1920w');

      // Fallback <img> keeps the ORIGINAL (full-resolution) url, and honours
      // the placement's fit mode.
      const img = picture?.querySelector('img');
      expect(img?.src).toBe(ORIGINAL_URL);
      expect(img?.style.objectFit).toBe('cover');
      renderer.dispose();
    });

    it('sets sizes to the kiosk-width box and keeps the ORIGINAL url as the <picture> fallback', () => {
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        fitMode: 'contain',
        optimizedVariants: VARIANTS,
        boxWidthPx: 3840,
      });

      const picture = mount.querySelector('picture');
      expect(picture).not.toBeNull();
      const sources = Array.from(picture?.querySelectorAll('source') ?? []);
      for (const source of sources) {
        expect(source.getAttribute('sizes')).toBe('3840px');
      }
      // The 1920 rung is still the largest offered in srcset — the browser
      // (not us) makes the final call, but it can never see anything larger.
      const webpSrcset = sources
        .find((s) => s.getAttribute('type') === 'image/webp')
        ?.getAttribute('srcset');
      expect(webpSrcset).toContain('1920w.webp 1920w');
      // The universal fallback is the full-resolution ORIGINAL — "1920 rung
      // or the original" per the full-screen kiosk contract.
      const img = picture?.querySelector('img');
      expect(img?.src).toBe(ORIGINAL_URL);
      renderer.dispose();
    });

    it('falls back to a bare <img> (byte-identical) when optimizedVariants is absent', () => {
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/png',
        fitMode: 'cover',
        boxWidthPx: 71,
      });

      expect(mount.querySelector('picture')).toBeNull();
      const img = mount.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.src).toBe(ORIGINAL_URL);
      renderer.dispose();
    });

    it('falls back to a bare <img> when boxWidthPx is omitted, even though variants are present', () => {
      // No target width ⇒ nothing to pick a tier against; today's behaviour.
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        fitMode: 'cover',
        optimizedVariants: VARIANTS,
      });

      expect(mount.querySelector('picture')).toBeNull();
      const img = mount.querySelector('img');
      expect(img?.src).toBe(ORIGINAL_URL);
      renderer.dispose();
    });
  });

  describe('tile fit mode → picked url() + image-set() background', () => {
    // jsdom's `cssstyle` backgroundImage setter only parses `url()` / `none` /
    // `inherit` — it silently rejects `image-set()` (kept unchanged, same as
    // a real engine without image-set support), so the DOM-level assertions
    // below observe the picked SINGLE-format `url()` tier, which is exactly
    // the tier a non-supporting engine (some kiosk WebViews / this test
    // harness) actually renders. `buildTileImageSet` — the multi-format
    // enhancement layered on top for engines that DO support it — is
    // verified directly as a pure function below.

    it('picks the smallest sufficient rung (480, avif-preferred) for a small box', () => {
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        fitMode: 'tile',
        optimizedVariants: VARIANTS,
        boxWidthPx: 71,
      });

      const tile = mount.querySelector('div[data-sc-role="placement-media"]') as HTMLElement | null;
      expect(tile).not.toBeNull();
      expect(tile?.style.backgroundImage).toBe(
        'url("https://cdn.example/optimized/photo/480w.avif")',
      );
      renderer.dispose();
    });

    it('falls back to the largest available rung (1920) for a kiosk-width box, never the original', () => {
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        fitMode: 'tile',
        optimizedVariants: VARIANTS,
        boxWidthPx: 3840,
      });

      const tile = mount.querySelector('div[data-sc-role="placement-media"]') as HTMLElement | null;
      expect(tile?.style.backgroundImage).toBe(
        'url("https://cdn.example/optimized/photo/1920w.avif")',
      );
      renderer.dispose();
    });

    it('factors devicePixelRatio into the target width (hi-DPI 300px box picks the 768 rung, not 480)', () => {
      dprSpy = vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(2);
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        fitMode: 'tile',
        optimizedVariants: VARIANTS,
        boxWidthPx: 300, // × dpr 2 = 600 → smallest rung ≥ 600 is 768
      });

      const tile = mount.querySelector('div[data-sc-role="placement-media"]') as HTMLElement | null;
      expect(tile?.style.backgroundImage).toBe(
        'url("https://cdn.example/optimized/photo/768w.avif")',
      );
      renderer.dispose();
    });

    it('keeps the plain url() fallback (byte-identical) when optimizedVariants is absent', () => {
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        fitMode: 'tile',
        boxWidthPx: 71,
      });

      const tile = mount.querySelector('div[data-sc-role="placement-media"]') as HTMLElement | null;
      expect(tile?.style.backgroundImage).toBe('url("' + ORIGINAL_URL + '")');
      renderer.dispose();
    });

    it('keeps the plain url() fallback (byte-identical) when boxWidthPx is omitted', () => {
      const renderer = makeRenderer(mount);
      renderer.apply({
        url: ORIGINAL_URL,
        mediaType: MediaType.IMAGE,
        mimeType: 'image/jpeg',
        fitMode: 'tile',
        optimizedVariants: VARIANTS,
      });

      const tile = mount.querySelector('div[data-sc-role="placement-media"]') as HTMLElement | null;
      expect(tile?.style.backgroundImage).toBe('url("' + ORIGINAL_URL + '")');
      renderer.dispose();
    });
  });

  describe('buildTileImageSet / pickSingleTileUrl (pure functions)', () => {
    it('builds an image-set() value with avif BEFORE webp, each carrying a type() descriptor', () => {
      const imageSet = buildTileImageSet(VARIANTS, 71);
      expect(imageSet).not.toBeNull();
      expect(imageSet).toBe(
        'image-set(' +
          'url("https://cdn.example/optimized/photo/480w.avif") type("image/avif"), ' +
          'url("https://cdn.example/optimized/photo/480w.webp") type("image/webp")' +
          ')',
      );
    });

    it('picks the largest available rung per format for a box wider than every rung', () => {
      const imageSet = buildTileImageSet(VARIANTS, 3840);
      expect(imageSet).toContain('1920w.avif');
      expect(imageSet).toContain('1920w.webp');
      expect(imageSet).not.toContain('1280w');
    });

    it('returns null when neither format has a resolvable URL', () => {
      expect(buildTileImageSet({}, 71)).toBeNull();
      expect(pickSingleTileUrl({}, 71)).toBeNull();
    });

    it('pickSingleTileUrl prefers avif and falls back to webp when avif is absent for that box', () => {
      const webpOnly: RendererOptimizedVariants = { webp: VARIANTS.webp };
      expect(pickSingleTileUrl(webpOnly, 71)).toBe(
        'https://cdn.example/optimized/photo/480w.webp',
      );
      expect(pickSingleTileUrl(VARIANTS, 71)).toBe(
        'https://cdn.example/optimized/photo/480w.avif',
      );
    });
  });
});
