import { afterEach, describe, expect, it } from 'vitest';
import { resolveFill, resolveSvgFill, type RendererFill } from '../fill';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, rect, triangle } from './fixtures';

describe('resolveFill (CSS / div fills)', () => {
  it('passes a solid colour string through unchanged', () => {
    expect(resolveFill('#f00')).toBe('#f00');
    expect(resolveFill('rgb(255,0,0)')).toBe('rgb(255,0,0)');
  });

  it('returns the fallback when fill is absent', () => {
    expect(resolveFill(undefined)).toBe('transparent');
    expect(resolveFill(null)).toBe('transparent');
    expect(resolveFill(undefined, '#000')).toBe('#000');
  });

  it('builds a linear-gradient() from a Fabric linear gradient object', () => {
    const grad: RendererFill = {
      type: 'linear',
      colorStops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    };
    expect(resolveFill(grad)).toBe('linear-gradient(to right, #000 0%, #fff 100%)');
  });

  it('derives the CSS angle from linear gradient coords (left→right is 90deg)', () => {
    const grad: RendererFill = {
      type: 'linear',
      coords: { x1: 0, y1: 0.5, x2: 1, y2: 0.5 },
      colorStops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    };
    expect(resolveFill(grad)).toBe('linear-gradient(90deg, #000 0%, #fff 100%)');
  });

  it('derives top→bottom as 180deg and diagonal as 135deg', () => {
    const topToBottom: RendererFill = {
      type: 'linear',
      coords: { x1: 0.5, y1: 0, x2: 0.5, y2: 1 },
      colorStops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    };
    expect(resolveFill(topToBottom)).toBe('linear-gradient(180deg, #000 0%, #fff 100%)');

    const diagonal: RendererFill = {
      type: 'linear',
      coords: { x1: 0, y1: 0, x2: 1, y2: 1 },
      colorStops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    };
    expect(resolveFill(diagonal)).toBe('linear-gradient(135deg, #000 0%, #fff 100%)');
  });

  it('the angle is unit-independent (pixel coords give the same direction)', () => {
    const percent: RendererFill = {
      type: 'linear',
      coords: { x1: 0, y1: 0, x2: 1, y2: 1 },
      colorStops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    };
    const pixels: RendererFill = {
      type: 'linear',
      coords: { x1: 0, y1: 0, x2: 400, y2: 400 },
      colorStops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    };
    expect(resolveFill(pixels)).toBe(resolveFill(percent));
  });

  it('applies per-field coord defaults for a partial coords object (matches the engine decoder)', () => {
    // Only the vertical endpoints are present; x defaults to 0→1. The engine's
    // getElementFill would read this as a 45° (down-right) gradient, so the
    // renderer must paint the same direction (CSS 135deg), NOT fall back to
    // 'to right'.
    const partial: RendererFill = {
      type: 'linear',
      coords: { y1: 0, y2: 1 },
      colorStops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    };
    expect(resolveFill(partial)).toBe('linear-gradient(135deg, #000 0%, #fff 100%)');
  });

  it('radial gradients ignore coords (always a centred circle)', () => {
    const grad: RendererFill = {
      type: 'radial',
      coords: { x1: 0, y1: 0, x2: 1, y2: 1 },
      colorStops: [
        { offset: 0, color: '#111' },
        { offset: 1, color: '#222' },
      ],
    };
    expect(resolveFill(grad)).toBe('radial-gradient(circle, #111 0%, #222 100%)');
  });

  it('builds a radial-gradient() from a Fabric radial gradient object', () => {
    const grad: RendererFill = {
      type: 'radial',
      colorStops: [
        { offset: 0, color: '#111' },
        { offset: 1, color: '#222' },
      ],
    };
    expect(resolveFill(grad)).toBe('radial-gradient(circle, #111 0%, #222 100%)');
  });

  it('orders stops by offset regardless of input order', () => {
    const grad: RendererFill = {
      type: 'linear',
      colorStops: [
        { offset: 1, color: '#fff' },
        { offset: 0, color: '#000' },
      ],
    };
    expect(resolveFill(grad)).toBe('linear-gradient(to right, #000 0%, #fff 100%)');
  });

  it('falls back to the single stop colour when only one stop is present', () => {
    const grad: RendererFill = { type: 'linear', colorStops: [{ offset: 0, color: '#abc' }] };
    expect(resolveFill(grad)).toBe('#abc');
  });

  it('falls back when a gradient object has no usable stops', () => {
    const grad: RendererFill = { type: 'linear', colorStops: [] };
    expect(resolveFill(grad, 'transparent')).toBe('transparent');
  });

  it('never yields the [object Object] string for an object fill', () => {
    const grad: RendererFill = {
      type: 'linear',
      colorStops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    };
    expect(resolveFill(grad)).not.toContain('[object Object]');
  });
});

describe('resolveSvgFill (SVG attribute / text fills)', () => {
  it('passes a solid colour string through unchanged', () => {
    expect(resolveSvgFill('#0f0')).toBe('#0f0');
  });

  it('collapses a gradient to its first stop colour (SVG cannot take a CSS gradient)', () => {
    const grad: RendererFill = {
      type: 'linear',
      colorStops: [
        { offset: 0, color: '#abc' },
        { offset: 1, color: '#def' },
      ],
    };
    expect(resolveSvgFill(grad)).toBe('#abc');
  });

  it('uses the fallback when the gradient carries no colour', () => {
    expect(resolveSvgFill({ type: 'linear', colorStops: [] }, '#000')).toBe('#000');
    expect(resolveSvgFill(undefined, '#000')).toBe('#000');
  });
});

describe('renderDesignToDOM — gradient fills are painted, not [object Object]', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('paints a gradient rect fill onto background-image (not background-color)', () => {
    host = mountContainer();
    const gradient = {
      type: 'linear',
      colorStops: [
        { offset: 0, color: 'rgb(0, 0, 0)' },
        { offset: 1, color: 'rgb(255, 255, 255)' },
      ],
    };
    const design = makeDesign(1920, 1080, [rect({ id: 'g', fill: gradient } as never)]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('g');
    expect(el?.style.backgroundImage).toContain('gradient');
    expect(el?.style.backgroundColor).not.toContain('object');
    handle.dispose();
  });

  it('reconciles a gradient rect back to a solid colour without a stale image', () => {
    host = mountContainer();
    const gradient = {
      type: 'linear',
      colorStops: [
        { offset: 0, color: 'rgb(0, 0, 0)' },
        { offset: 1, color: 'rgb(255, 255, 255)' },
      ],
    };
    const design = makeDesign(1920, 1080, [rect({ id: 'g', fill: gradient } as never)]);
    const handle = renderDesignToDOM(design, host);
    handle.update(makeDesign(1920, 1080, [rect({ id: 'g', fill: '#f00' } as never)]));
    const el = handle.getElementById('g');
    expect(el?.style.backgroundColor).toBe('rgb(255, 0, 0)');
    expect(el?.style.backgroundImage).toBe('');
    handle.dispose();
  });

  it('paints a gradient triangle fill as its first solid stop colour', () => {
    host = mountContainer();
    const gradient = {
      type: 'linear',
      colorStops: [
        { offset: 0, color: 'rgb(10, 20, 30)' },
        { offset: 1, color: 'rgb(40, 50, 60)' },
      ],
    };
    const design = makeDesign(1920, 1080, [triangle({ id: 't', fill: gradient } as never)]);
    const handle = renderDesignToDOM(design, host);
    const polygon = handle.getElementById('t')?.querySelector('polygon');
    expect(polygon?.getAttribute('fill')).toBe('rgb(10, 20, 30)');
    handle.dispose();
  });
});
