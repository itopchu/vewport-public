import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — HTML widget', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('renders an iframe with sandbox="" when scripts are disallowed', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'h-1',
        elementType: 'widget_html',
        config: {
          html: '<h1>Hello</h1>',
          allowScripts: false,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const iframe = handle
      .getElementById('h-1')
      ?.querySelector<HTMLIFrameElement>('iframe[data-html-frame]');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('sandbox')).toBe('');
    expect(iframe?.srcdoc).toBe('<h1>Hello</h1>');
    handle.dispose();
  });

  it('adds allow-scripts when opted in and swaps srcdoc on config change', () => {
    host = mountContainer();
    const first = makeDesign(1920, 1080, [
      widget({
        id: 'h-2',
        elementType: 'widget_html',
        config: { html: '<p>A</p>', allowScripts: false },
      }),
    ]);
    const handle = renderDesignToDOM(first, host);
    let iframe = handle
      .getElementById('h-2')
      ?.querySelector<HTMLIFrameElement>('iframe[data-html-frame]');
    expect(iframe?.getAttribute('sandbox')).toBe('');

    const second = makeDesign(1920, 1080, [
      widget({
        id: 'h-2',
        elementType: 'widget_html',
        config: { html: '<p>B</p>', allowScripts: true },
      }),
    ]);
    handle.update(second);
    iframe = handle
      .getElementById('h-2')
      ?.querySelector<HTMLIFrameElement>('iframe[data-html-frame]');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe?.srcdoc).toBe('<p>B</p>');
    handle.dispose();
  });
});
