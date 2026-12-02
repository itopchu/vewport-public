import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, rect } from './fixtures';

/**
 * Fit math lives in `computeFitScale`. Since jsdom doesn't lay out, we
 * synthesize a viewport with known `clientWidth`/`clientHeight` and hand
 * it to `renderDesignToDOM` via a container whose child we control.
 */
function makeSizedContainer(width: number, height: number): HTMLDivElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  // After renderDesignToDOM appends a `.sc-viewport` child, we'll patch its
  // client dims with the sizes we want.
  return host;
}

function patchViewportSize(host: HTMLElement, w: number, h: number): void {
  const viewport = host.querySelector('.sc-viewport') as HTMLElement | null;
  if (!viewport) throw new Error('viewport not found');
  Object.defineProperty(viewport, 'clientWidth', { value: w, configurable: true });
  Object.defineProperty(viewport, 'clientHeight', { value: h, configurable: true });
}

describe('renderDesignToDOM — fit modes', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('contain: 1920×1080 into 960×540 → scale 0.5, no offset', () => {
    host = makeSizedContainer(960, 540);
    const design = makeDesign(1920, 1080, [rect({ id: 'r' })]);
    const handle = renderDesignToDOM(design, host, { fitMode: 'contain' });
    patchViewportSize(host, 960, 540);
    // Trigger a recompute by calling update with the same design.
    handle.update(design);
    expect(handle.stage.style.transform).toContain('scale(0.5)');
    expect(handle.stage.style.transform).toContain('translate(0px, 0px)');
    handle.dispose();
  });

  it('contain: 1920×1080 into 1000×540 → letterbox on the sides', () => {
    host = makeSizedContainer(1000, 540);
    const design = makeDesign(1920, 1080, [rect({ id: 'r' })]);
    const handle = renderDesignToDOM(design, host, { fitMode: 'contain' });
    patchViewportSize(host, 1000, 540);
    handle.update(design);
    // min(1000/1920, 540/1080) = min(0.52083, 0.5) = 0.5 → rendered 960×540 → offsetX=20
    expect(handle.stage.style.transform).toContain('scale(0.5)');
    expect(handle.stage.style.transform).toContain('translate(20px, 0px)');
    handle.dispose();
  });

  it('stretch: non-uniform scale to fill viewport', () => {
    host = makeSizedContainer(960, 540);
    const design = makeDesign(1920, 1080, [rect({ id: 'r' })]);
    const handle = renderDesignToDOM(design, host, { fitMode: 'stretch' });
    patchViewportSize(host, 960, 540);
    handle.update(design);
    expect(handle.stage.style.transform).toBe('scale(0.5, 0.5)');
    handle.dispose();
  });
});
