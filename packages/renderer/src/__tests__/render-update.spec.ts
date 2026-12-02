import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { ellipse, makeDesign, mountContainer, rect, textbox } from './fixtures';

describe('renderDesignToDOM — update reconcile', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('patches in place when the same id is reused', () => {
    host = mountContainer();
    const first = makeDesign(1920, 1080, [
      textbox({ id: 't1', text: 'First', fill: '#000' }),
    ]);
    const handle = renderDesignToDOM(first, host);
    const original = handle.getElementById('t1');

    const second = makeDesign(1920, 1080, [
      textbox({ id: 't1', text: 'Second', fill: '#f00', left: 50, top: 80 }),
    ]);
    handle.update(second);
    const after = handle.getElementById('t1');

    expect(after).toBe(original); // same DOM node, patched in place
    expect(after?.textContent).toBe('Second');
    expect(after?.style.color).toBe('rgb(255, 0, 0)');
    expect(after?.style.left).toBe('50px');
    expect(after?.style.top).toBe('80px');
    handle.dispose();
  });

  it('adds new ids and removes missing ids', () => {
    host = mountContainer();
    const first = makeDesign(1920, 1080, [
      rect({ id: 'r1' }),
      rect({ id: 'r2' }),
    ]);
    const handle = renderDesignToDOM(first, host);
    expect(handle.getElementById('r1')).not.toBeNull();
    expect(handle.getElementById('r2')).not.toBeNull();

    const second = makeDesign(1920, 1080, [
      rect({ id: 'r1' }),
      ellipse({ id: 'r3' }),
    ]);
    handle.update(second);
    expect(handle.getElementById('r1')).not.toBeNull();
    expect(handle.getElementById('r2')).toBeNull();
    expect(handle.getElementById('r3')).not.toBeNull();
    handle.dispose();
  });

  it('swaps the DOM node when the element kind changes', () => {
    host = mountContainer();
    const first = makeDesign(1920, 1080, [rect({ id: 'x' })]);
    const handle = renderDesignToDOM(first, host);
    const before = handle.getElementById('x');
    expect(before?.dataset.rendererType).toBe('rect');

    const second = makeDesign(1920, 1080, [ellipse({ id: 'x' })]);
    handle.update(second);
    const after = handle.getElementById('x');
    expect(after).not.toBe(before);
    expect(after?.dataset.rendererType).toBe('ellipse');
    handle.dispose();
  });
});
