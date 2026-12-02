import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_TEXT_FONT_STACK } from '@vewport/shared-types';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, textbox } from './fixtures';

describe('renderDesignToDOM — text element', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('renders a textbox with font, color, and rotation styles', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      textbox({
        id: 'welcome',
        text: 'Welcome to Vewport',
        left: 100,
        top: 200,
        width: 800,
        height: 80,
        fontFamily: 'Space Grotesk',
        fontSize: 48,
        fontWeight: 700,
        fill: '#6366f1',
        angle: 15,
      }),
    ]);

    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('welcome');
    expect(el).not.toBeNull();
    expect(el?.textContent).toBe('Welcome to Vewport');
    expect(el?.style.fontFamily).toBe('Space Grotesk');
    expect(el?.style.fontSize).toBe('48px');
    expect(el?.style.fontWeight).toBe('700');
    expect(el?.style.color).toBe('rgb(99, 102, 241)');
    expect(el?.style.left).toBe('100px');
    expect(el?.style.top).toBe('200px');
    expect(el?.style.transform).toBe('rotate(15deg)');
    expect(el?.style.transformOrigin).toBe('0 0');
    expect(el?.dataset.elementId).toBe('welcome');
    handle.dispose();
  });

  it('applies text-decoration flags and background', () => {
    host = mountContainer();
    const design = makeDesign(800, 600, [
      textbox({
        id: 'decorated',
        text: 'Hello',
        underline: true,
        linethrough: true,
        textBackgroundColor: '#000',
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('decorated');
    expect(el?.style.textDecoration).toContain('underline');
    expect(el?.style.textDecoration).toContain('line-through');
    expect(el?.style.backgroundColor).toBe('rgb(0, 0, 0)');
    handle.dispose();
  });

  it('matches Fabric line spacing (lineHeight × 1.13) so editor ≈ output', () => {
    host = mountContainer();
    const design = makeDesign(800, 600, [
      textbox({ id: 't-set', text: 'A\nB', lineHeight: 1.5 } as never),
      textbox({ id: 't-default', text: 'A\nB' }),
    ]);
    const handle = renderDesignToDOM(design, host);
    // Explicit lineHeight is scaled by Fabric's _fontSizeMult (1.13).
    expect(handle.getElementById('t-set')?.style.lineHeight).toBe(
      String(1.5 * 1.13),
    );
    // Unset falls back to the engine default (1.2) × 1.13.
    expect(handle.getElementById('t-default')?.style.lineHeight).toBe(
      String(1.2 * 1.13),
    );
    handle.dispose();
  });

  it('defaults font-family to the shared editor stack (multi-script) when unset', () => {
    host = mountContainer();
    const design = makeDesign(800, 600, [
      textbox({ id: 'nf', text: 'x', fontFamily: undefined } as never),
    ]);
    const handle = renderDesignToDOM(design, host);
    // jsdom normalises single quotes to double quotes in cssom; compare on
    // the normalised form so the assertion tracks the shared constant
    // rather than a hard-coded literal.
    const expected = DEFAULT_TEXT_FONT_STACK.replace(/'/g, '"');
    expect(handle.getElementById('nf')?.style.fontFamily).toBe(expected);
    // The default must cover Arabic (the script the operator named) so
    // unset / un-picked text degrades gracefully rather than rendering tofu.
    expect(handle.getElementById('nf')?.style.fontFamily).toContain(
      'Noto Sans Arabic',
    );
    handle.dispose();
  });
});
