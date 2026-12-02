import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — weather widget', () => {
  let host: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          temperature: 21,
          windSpeed: 7,
          weatherCode: 1,
          weatherLabel: 'Mainly clear',
          observedAt: '2026-04-22T19:00:00.000Z',
          location: 'Istanbul',
          units: 'metric',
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

  it('fetches from /v1/widgets/data/weather with auth headers and renders the payload', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'w-1',
        elementType: 'widget_weather',
        config: {
          latitude: 41.0082,
          longitude: 28.9784,
          units: 'metric',
          locationLabel: 'Istanbul',
          refreshMs: 600_000,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test', 'X-Org-Id': 'org-1' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const url = fetchSpy.mock.calls[0]?.[0] as string;
    expect(url).toContain('/v1/widgets/data/weather?');
    expect(url).toContain('latitude=41.0082');
    expect(url).toContain('longitude=28.9784');
    expect(url).toContain('units=metric');
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)?.Authorization).toBe('Bearer test');
    expect((init.headers as Record<string, string>)?.['X-Org-Id']).toBe('org-1');

    await vi.waitFor(() => {
      const tempEl = handle
        .getElementById('w-1')
        ?.querySelector<HTMLElement>('[data-weather-field="temp"]');
      expect(tempEl?.textContent).toBe('21°C');
    });
    const labelEl = handle
      .getElementById('w-1')
      ?.querySelector<HTMLElement>('[data-weather-field="label"]');
    expect(labelEl?.textContent).toBe('Mainly clear');

    handle.dispose();
  });

  it('renders Sign in required when getAuthHeaders is absent', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'w-2',
        elementType: 'widget_weather',
        config: {
          latitude: 0,
          longitude: 0,
          units: 'metric',
          locationLabel: 'Equator',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const statusEl = handle
      .getElementById('w-2')
      ?.querySelector<HTMLElement>('[data-weather-field="status"]');
    expect(statusEl?.textContent).toBe('Sign in required');
    expect(fetchSpy).not.toHaveBeenCalled();
    handle.dispose();
  });
});
