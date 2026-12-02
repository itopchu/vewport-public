import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — RSS widget', () => {
  let host: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          feedTitle: 'Hacker News',
          feedUrl: 'https://hnrss.org/frontpage',
          items: [
            { title: 'A', link: 'https://a', snippet: 'a snippet', pubDate: null, imageUrl: null },
            { title: 'B', link: 'https://b', snippet: 'b snippet', pubDate: null, imageUrl: null },
            { title: 'C', link: 'https://c', snippet: 'c snippet', pubDate: null, imageUrl: null },
          ],
          fetchedAt: '2026-04-22T19:00:00.000Z',
        },
      }),
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    host?.remove();
  });

  it('renders first item then rotates on the configured interval', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'rss-1',
        elementType: 'widget_rss',
        config: {
          feedUrl: 'https://hnrss.org/frontpage',
          maxItems: 3,
          itemRotationMs: 2000,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer x' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
    await vi.waitFor(() => {
      const itemEl = handle
        .getElementById('rss-1')
        ?.querySelector<HTMLElement>('[data-rss-field="item"]');
      expect(itemEl?.textContent).toContain('A');
    });

    // Advance past the rotation interval, flushing async resolutions between ticks.
    await vi.advanceTimersByTimeAsync(2000);
    const itemEl = handle
      .getElementById('rss-1')
      ?.querySelector<HTMLElement>('[data-rss-field="item"]');
    expect(itemEl?.textContent).toContain('B');

    handle.dispose();
  });

  it('renders Sign in required when getAuthHeaders is absent', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'rss-2',
        elementType: 'widget_rss',
        config: {
          feedUrl: 'https://hnrss.org/frontpage',
          maxItems: 5,
          itemRotationMs: 5000,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const statusEl = handle
      .getElementById('rss-2')
      ?.querySelector<HTMLElement>('[data-rss-field="status"]');
    expect(statusEl?.textContent).toBe('Sign in required');
    expect(fetchSpy).not.toHaveBeenCalled();
    handle.dispose();
  });
});
