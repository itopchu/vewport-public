import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { image, makeDesign, mountContainer } from './fixtures';

/**
 * Designer↔player parity for the Image element's Fit + Radius controls.
 *
 * The editor lets the operator choose a fit (`data.objectFit` ∈
 * cover/contain/fill) and a corner radius (`data.borderRadius`). The DOM
 * player used to HARDCODE `object-fit:fill` and never round, so images
 * rendered stretched + square on screen while the editor showed them
 * cover/contain + rounded. These tests pin the player to the authored
 * fields: object-fit lands on the painting `<img>` and the radius rounds the
 * element root (mirroring the editor's Fabric crop/scale + rounded clip).
 */
describe('renderDesignToDOM — image fit + radius parity', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('applies object-fit:cover when data.objectFit is "cover"', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'cover',
        src: 'https://cdn.example/p.jpg',
        width: 400,
        height: 200,
        data: { id: 'cover', objectFit: 'cover' },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('cover') as HTMLImageElement | null;
    expect(el?.tagName).toBe('IMG');
    expect(el?.style.objectFit).toBe('cover');
    handle.dispose();
  });

  it('applies object-fit:contain when data.objectFit is "contain"', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'contain',
        src: 'https://cdn.example/p.jpg',
        width: 400,
        height: 200,
        data: { id: 'contain', objectFit: 'contain' },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('contain') as HTMLImageElement | null;
    expect(el?.style.objectFit).toBe('contain');
    handle.dispose();
  });

  it('applies object-fit:fill when data.objectFit is "fill"', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'fill',
        src: 'https://cdn.example/p.jpg',
        width: 400,
        height: 200,
        data: { id: 'fill', objectFit: 'fill' },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('fill') as HTMLImageElement | null;
    expect(el?.style.objectFit).toBe('fill');
    handle.dispose();
  });

  it('defaults to object-fit:cover when data.objectFit is absent (matches the engine default)', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'nodefault',
        src: 'https://cdn.example/p.jpg',
        width: 400,
        height: 200,
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('nodefault') as HTMLImageElement | null;
    // The engine's ImageElement.DEFAULTS.objectFit is 'cover'; the player
    // MUST agree so an un-fitted image looks identical in both surfaces.
    expect(el?.style.objectFit).toBe('cover');
    handle.dispose();
  });

  it('rounds the <img> via data.borderRadius (with overflow:hidden to clip)', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'rounded',
        src: 'https://cdn.example/p.jpg',
        width: 400,
        height: 200,
        data: { id: 'rounded', objectFit: 'cover', borderRadius: 24 },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('rounded') as HTMLImageElement | null;
    expect(el?.style.borderRadius).toBe('24px');
    expect(el?.style.overflow).toBe('hidden');
    handle.dispose();
  });

  it('honours a legacy top-level rx as the radius when data.borderRadius is absent', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'legacy',
        src: 'https://cdn.example/p.jpg',
        width: 400,
        height: 200,
        rx: 16,
        ry: 16,
        data: { id: 'legacy' },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('legacy') as HTMLImageElement | null;
    expect(el?.style.borderRadius).toBe('16px');
    handle.dispose();
  });

  it('leaves square (no border-radius) when radius is 0', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'square',
        src: 'https://cdn.example/p.jpg',
        width: 400,
        height: 200,
        data: { id: 'square', objectFit: 'cover', borderRadius: 0 },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('square') as HTMLImageElement | null;
    expect(el?.style.borderRadius).toBe('0px');
    handle.dispose();
  });

  it('applies fit to the inner <img> and radius to the <picture> root when optimizedVariants exist', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'pic',
        src: 'https://cdn.example/p.jpg',
        width: 800,
        height: 600,
        data: {
          id: 'pic',
          objectFit: 'contain',
          borderRadius: 32,
          media: {
            optimizedVariants: {
              webp: { 768: 'https://cdn.example/o/768w.webp' },
            },
          },
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const root = handle.getElementById('pic');
    expect(root?.tagName).toBe('PICTURE');
    // The rounded clip lives on the <picture> root (with overflow:hidden) so
    // it clips the full-bleed inner <img>; object-fit lives on the <img>.
    expect((root as HTMLElement).style.borderRadius).toBe('32px');
    expect((root as HTMLElement).style.overflow).toBe('hidden');
    const img = root?.querySelector('img') as HTMLImageElement | null;
    expect(img?.style.objectFit).toBe('contain');
    handle.dispose();
  });

  it('reconciles object-fit + radius on update (live edit) without a teardown', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({
        id: 'live',
        src: 'https://cdn.example/p.jpg',
        width: 400,
        height: 200,
        data: { id: 'live', objectFit: 'fill', borderRadius: 0 },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    let el = handle.getElementById('live') as HTMLImageElement | null;
    expect(el?.style.objectFit).toBe('fill');
    expect(el?.style.borderRadius).toBe('0px');

    handle.update(
      makeDesign(1920, 1080, [
        image({
          id: 'live',
          src: 'https://cdn.example/p.jpg',
          width: 400,
          height: 200,
          data: { id: 'live', objectFit: 'cover', borderRadius: 12 },
        }),
      ]),
    );
    el = handle.getElementById('live') as HTMLImageElement | null;
    expect(el?.style.objectFit).toBe('cover');
    expect(el?.style.borderRadius).toBe('12px');
    expect(el?.style.overflow).toBe('hidden');
    handle.dispose();
  });
});
