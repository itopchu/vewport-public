import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

const SOCIAL_FIXTURE = {
  url: 'https://example.com/post',
  title: 'Welcome Post',
  description: 'A short description',
  imageUrl: 'https://example.com/og.png',
  siteName: 'Example',
  author: '@example',
  fetchedAt: '2026-04-22T19:00:00.000Z',
};

describe('renderDesignToDOM — social widget', () => {
  let host: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: SOCIAL_FIXTURE }),
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    host?.remove();
  });

  it('renders card with image + title + description on fetch success', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 's-1',
        elementType: 'widget_social',
        config: {
          kind: 'social',
          url: 'https://example.com/post',
          style: 'full',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    await vi.waitFor(() => {
      const title = handle
        .getElementById('s-1')
        ?.querySelector<HTMLElement>('[data-social-field="title"]');
      expect(title?.textContent).toBe('Welcome Post');
    });
    const img = handle
      .getElementById('s-1')
      ?.querySelector<HTMLImageElement>('[data-social-field="image"]');
    expect(img?.src).toBe('https://example.com/og.png');
    expect(img?.style.display).toBe('block');
    const desc = handle
      .getElementById('s-1')
      ?.querySelector<HTMLElement>('[data-social-field="description"]');
    expect(desc?.textContent).toBe('A short description');
    handle.dispose();
  });

  it('renders muted placeholder on fetch error', async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 's-err',
        elementType: 'widget_social',
        config: {
          kind: 'social',
          url: 'https://example.com/post',
          style: 'full',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    await vi.waitFor(() => {
      const status = handle
        .getElementById('s-err')
        ?.querySelector<HTMLElement>('[data-social-field="status"]');
      expect(status?.textContent).toBe('Could not load social card');
      expect(status?.title).toContain('500');
    });
    handle.dispose();
  });

  it('clears interval on dispose so no further fetches fire', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 's-clean',
        elementType: 'widget_social',
        config: {
          kind: 'social',
          url: 'https://example.com/post',
          style: 'full',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    handle.dispose();
    const callsAtDispose = fetchSpy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000 + 100);
    expect(fetchSpy.mock.calls.length).toBe(callsAtDispose);
  });

  it('polls every 15 minutes', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 's-poll',
        elementType: 'widget_social',
        config: {
          kind: 'social',
          url: 'https://example.com/post',
          style: 'full',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000 + 10);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    handle.dispose();
  });

  it('passes auth headers from opts.getAuthHeaders', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 's-auth',
        elementType: 'widget_social',
        config: {
          kind: 'social',
          url: 'https://example.com/post',
          style: 'full',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer xyz', 'X-Org-Id': 'org-1' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)?.Authorization).toBe('Bearer xyz');
    expect((init.headers as Record<string, string>)?.['X-Org-Id']).toBe('org-1');
    const url = fetchSpy.mock.calls[0]?.[0] as string;
    expect(url).toContain('/v1/widgets/data/social');
    expect(url).toContain(encodeURIComponent('https://example.com/post'));
    handle.dispose();
  });

  it('compact style arranges image to the left (row flex direction)', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 's-compact',
        elementType: 'widget_social',
        config: {
          kind: 'social',
          url: 'https://example.com/post',
          style: 'compact',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    const card = handle
      .getElementById('s-compact')
      ?.querySelector<HTMLElement>('[data-social-field="card"]');
    expect(card?.style.flexDirection).toBe('row');
    const img = handle
      .getElementById('s-compact')
      ?.querySelector<HTMLImageElement>('[data-social-field="image"]');
    expect(img?.style.width).toBe('96px');
    handle.dispose();
  });
});
