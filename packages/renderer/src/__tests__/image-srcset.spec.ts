import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { image, makeDesign, mountContainer } from './fixtures';

describe('renderDesignToDOM — image srcset (Session 6.7 Track B)', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('emits <picture> with avif + webp <source> elements when optimizedVariants exist', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'photo',
        src: 'https://cdn.example/photo.jpg',
        width: 800,
        height: 600,
        data: {
          id: 'photo',
          media: {
            optimizedVariants: {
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
            },
          },
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);

    const root = handle.getElementById('photo');
    expect(root).not.toBeNull();
    expect(root?.tagName).toBe('PICTURE');

    const sources = root?.querySelectorAll('source') ?? [];
    expect(sources.length).toBe(2);

    const types = Array.from(sources).map((s) => s.getAttribute('type'));
    expect(types).toContain('image/avif');
    expect(types).toContain('image/webp');

    const webpSrcset = Array.from(sources)
      .find((s) => s.getAttribute('type') === 'image/webp')
      ?.getAttribute('srcset');
    expect(webpSrcset).toContain('480w.webp 480w');
    expect(webpSrcset).toContain('1920w.webp 1920w');

    // Avif must come BEFORE webp so browsers that support both pick avif
    // first (browsers walk <source> elements in document order).
    expect(sources[0]?.getAttribute('type')).toBe('image/avif');

    // Inner <img> remains as the universal fallback with the original src.
    const img = root?.querySelector('img') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.src).toBe('https://cdn.example/photo.jpg');

    handle.dispose();
  });

  it('sets sizes to the element pixel width so the browser picks the minimal sufficient variant', () => {
    // A 400×200 element (no scale) on a 1920×1080 canvas. The <source> sizes
    // attribute must be "400px" — not "100vw" — so the browser picks the 480w
    // variant rather than pulling 1920w.
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'logo',
        src: 'https://cdn.example/logo.png',
        width: 400,
        height: 200,
        data: {
          id: 'logo',
          media: {
            optimizedVariants: {
              webp: {
                480: 'https://cdn.example/optimized/logo/480w.webp',
                1920: 'https://cdn.example/optimized/logo/1920w.webp',
              },
            },
          },
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);

    const root = handle.getElementById('logo');
    expect(root?.tagName).toBe('PICTURE');
    const sources = Array.from(root?.querySelectorAll('source') ?? []);
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source.getAttribute('sizes')).toBe('400px');
    }
    handle.dispose();
  });

  it('sets sizes reflecting scaleX when the element is scaled', () => {
    // width=200, scaleX=2 → rendered width=400px
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'scaled',
        src: 'https://cdn.example/scaled.jpg',
        width: 200,
        height: 100,
        scaleX: 2,
        scaleY: 2,
        data: {
          id: 'scaled',
          media: {
            optimizedVariants: {
              webp: { 480: 'https://cdn.example/optimized/scaled/480w.webp' },
            },
          },
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);

    const root = handle.getElementById('scaled');
    const sources = Array.from(root?.querySelectorAll('source') ?? []);
    expect(sources.length).toBeGreaterThan(0);
    expect(sources[0]?.getAttribute('sizes')).toBe('400px');
    handle.dispose();
  });

  it('falls back to a bare <img> when optimizedVariants is missing (no regression)', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'legacy',
        src: 'https://cdn.example/legacy.png',
        width: 400,
        height: 200,
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const root = handle.getElementById('legacy');
    expect(root).not.toBeNull();
    expect(root?.tagName).toBe('IMG');
    expect(root?.querySelectorAll('source').length).toBe(0);
    handle.dispose();
  });
});
