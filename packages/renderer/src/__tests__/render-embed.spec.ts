import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderEmbedToDOM } from '../elements/embed';

/**
 * External embed renderer — sandboxed iframe for YouTube / Vimeo / generic
 * webpage URLs. Mirrors `render-livestream.spec.ts`'s embed-branch coverage
 * but for the standalone `renderEmbedToDOM`:
 *
 *   - YouTube → iframe with the privacy-preserving youtube-nocookie src.
 *   - Generic webpage → framed as-is.
 *   - Non-http URL → framed raw (sandbox keeps it inert; no throw).
 *   - `dispose()` blanks the src and detaches from the mount.
 */

describe('renderEmbedToDOM', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('mounts a sandboxed iframe with the youtube-nocookie src for a YouTube URL', () => {
    const handle = renderEmbedToDOM(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      mount,
    );

    const iframe = mount.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.dataset['rendererType']).toBe('embed');
    expect(iframe?.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1&autoplay=1&mute=1&loop=1&playlist=dQw4w9WgXcQ',
    );
    expect(iframe?.getAttribute('allow')).toContain('autoplay');
    expect(iframe?.getAttribute('sandbox')).toContain('allow-scripts');

    handle.dispose();
    expect(iframe?.getAttribute('src')).toBe('about:blank');
    expect(mount.querySelector('[data-sc-role="embed"]')).toBeNull();
  });

  it('frames a generic webpage URL unchanged', () => {
    const handle = renderEmbedToDOM('https://example.com/board', mount);
    const iframe = mount.querySelector('iframe');
    expect(iframe?.getAttribute('src')).toBe('https://example.com/board');
    handle.dispose();
    expect(mount.querySelector('[data-sc-role="embed"]')).toBeNull();
  });

  it('frames a non-http(s) URL raw without throwing (sandbox keeps it inert)', () => {
    const handle = renderEmbedToDOM('not-a-real-url', mount);
    const iframe = mount.querySelector('iframe');
    expect(iframe).not.toBeNull();
    // detectEmbed returns null → falls back to the raw url.
    expect(iframe?.getAttribute('src')).toBe('not-a-real-url');
    handle.dispose();
  });

  it('is idempotent on dispose()', () => {
    const handle = renderEmbedToDOM('https://example.com/x', mount);
    handle.dispose();
    expect(() => handle.dispose()).not.toThrow();
  });

  it('frames an auto-advancing Slides "publish to web" deck (gslides)', () => {
    const handle = renderEmbedToDOM(
      'https://docs.google.com/presentation/d/e/ABC123/pub?start=true&loop=true&delayms=3000',
      mount,
    );
    const iframe = mount.querySelector('iframe');
    const src = iframe?.getAttribute('src') ?? '';
    expect(src).toContain('/presentation/d/e/ABC123/embed');
    expect(src).toContain('start=true');
    expect(src).toContain('loop=true');
    expect(src).toContain('delayms=3000');
    handle.dispose();
  });

  it('frames a Power BI publish-to-web report unchanged (powerbi)', () => {
    const url = 'https://app.powerbi.com/view?r=eyJrIjoiABC';
    const handle = renderEmbedToDOM(url, mount);
    expect(mount.querySelector('iframe')?.getAttribute('src')).toBe(url);
    handle.dispose();
  });

  it('reloads the iframe on the refreshMs cadence (cache-busted) and stops on dispose', () => {
    vi.useFakeTimers();
    try {
      const handle = renderEmbedToDOM('https://app.powerbi.com/view?r=xyz', mount, {
        refreshMs: 60_000,
      });
      const iframe = mount.querySelector('iframe');
      expect(iframe?.getAttribute('src')).toBe('https://app.powerbi.com/view?r=xyz');
      vi.advanceTimersByTime(60_000);
      // Reloaded with a cache-bust param appended.
      expect(iframe?.getAttribute('src')).toBe(
        'https://app.powerbi.com/view?r=xyz&_vwr=1',
      );
      vi.advanceTimersByTime(60_000);
      expect(iframe?.getAttribute('src')).toBe(
        'https://app.powerbi.com/view?r=xyz&_vwr=2',
      );
      handle.dispose();
      // No further reloads after dispose.
      vi.advanceTimersByTime(120_000);
      expect(iframe?.getAttribute('src')).toBe('about:blank');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not start a reload timer below the 30s floor', () => {
    vi.useFakeTimers();
    try {
      const handle = renderEmbedToDOM('https://example.com/x', mount, {
        refreshMs: 5_000,
      });
      const iframe = mount.querySelector('iframe');
      vi.advanceTimersByTime(60_000);
      expect(iframe?.getAttribute('src')).toBe('https://example.com/x');
      handle.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
