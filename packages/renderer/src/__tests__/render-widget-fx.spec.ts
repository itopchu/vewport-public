import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — fx widget', () => {
  let host: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          base: 'USD',
          quote: 'EUR',
          rate: 0.9234,
          observedAt: '2026-05-21',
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

  it('fetches from /v1/widgets/data/fx with auth headers and renders the rate', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'fx-1',
        elementType: 'widget_fx',
        config: {
          baseCurrency: 'USD',
          quoteCurrency: 'EUR',
          refreshMs: 3_600_000,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test', 'X-Org-Id': 'org-1' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const url = fetchSpy.mock.calls[0]?.[0] as string;
    expect(url).toContain('/v1/widgets/data/fx?');
    expect(url).toContain('base=USD');
    expect(url).toContain('quote=EUR');
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)?.Authorization).toBe('Bearer test');

    await vi.waitFor(() => {
      const rateEl = handle
        .getElementById('fx-1')
        ?.querySelector<HTMLElement>('[data-fx-field="rate"]');
      expect(rateEl?.textContent).toBe('0.9234');
    });
    const detailEl = handle
      .getElementById('fx-1')
      ?.querySelector<HTMLElement>('[data-fx-field="detail"]');
    expect(detailEl?.textContent).toBe('1 USD = 0.9234 EUR');

    handle.dispose();
  });

  it('renders Sign in required when getAuthHeaders is absent', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'fx-2',
        elementType: 'widget_fx',
        config: { baseCurrency: 'GBP', quoteCurrency: 'JPY' },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const statusEl = handle
      .getElementById('fx-2')
      ?.querySelector<HTMLElement>('[data-fx-field="status"]');
    expect(statusEl?.textContent).toBe('Sign in required');
    expect(fetchSpy).not.toHaveBeenCalled();
    handle.dispose();
  });
});
