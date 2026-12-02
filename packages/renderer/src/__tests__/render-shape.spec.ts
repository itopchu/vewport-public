import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { ellipse, line, makeDesign, mountContainer, rect, triangle } from './fixtures';

describe('renderDesignToDOM — shape elements', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('renders rect with fill, stroke and border-radius', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      rect({ id: 'r', fill: '#f00', stroke: '#000', strokeWidth: 4, rx: 8, ry: 8 } as never),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('r');
    expect(el?.dataset.rendererType).toBe('rect');
    expect(el?.style.backgroundColor).toBe('rgb(255, 0, 0)');
    expect(el?.style.border).toContain('4px');
    expect(el?.style.borderRadius).toBe('8px');
    handle.dispose();
  });

  it('renders ellipse with 50% border-radius', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [ellipse({ id: 'e' })]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('e');
    expect(el?.style.borderRadius).toBe('50%');
    handle.dispose();
  });

  it('renders triangle as an <svg> with a <polygon>', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [triangle({ id: 't' })]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('t');
    expect(el?.tagName.toLowerCase()).toBe('svg');
    const polygon = el?.querySelector('polygon');
    expect(polygon).toBeTruthy();
    expect(polygon?.getAttribute('points')).toMatch(/^\d+,0\s\d+,\d+\s0,\d+$/);
    handle.dispose();
  });

  it('renders line as an <svg> with a <line>', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [line({ id: 'l' })]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('l');
    expect(el?.tagName.toLowerCase()).toBe('svg');
    const svgLine = el?.querySelector('line');
    expect(svgLine).toBeTruthy();
    expect(svgLine?.getAttribute('stroke')).toBe('#000');
    handle.dispose();
  });
});
