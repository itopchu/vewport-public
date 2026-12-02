import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { image, makeDesign, mountContainer } from './fixtures';

describe('renderDesignToDOM — image element', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('sets src and size on the <img> without forcing CORS', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      image({ id: 'logo', src: 'https://cdn.example/logo.png', width: 400, height: 200 }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('logo') as HTMLImageElement | null;
    expect(el).not.toBeNull();
    expect(el?.tagName).toBe('IMG');
    expect(el?.src).toBe('https://cdn.example/logo.png');
    // crossorigin must NOT be set — origins without CORS headers (notably
    // the dev MinIO) refuse to display the image when CORS mode is forced.
    expect(el?.crossOrigin).toBeFalsy();
    expect(el?.style.width).toBe('400px');
    expect(el?.style.height).toBe('200px');
    handle.dispose();
  });

  it('calls onAssetError on image load failure', async () => {
    host = mountContainer();
    let reportedId: string | null = null;
    const design = makeDesign(800, 600, [
      image({ id: 'broken', src: 'https://invalid.example/x.png' }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      onAssetError: (id) => {
        reportedId = id;
      },
    });
    const el = handle.getElementById('broken') as HTMLImageElement | null;
    // Fire the error handler synchronously — the real browser would do this
    // async but the contract is the same.
    el?.dispatchEvent(new Event('error'));
    expect(reportedId).toBe('broken');
    handle.dispose();
  });
});
