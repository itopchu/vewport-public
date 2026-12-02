import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

/**
 * P1c — Chart widget renderer parity. The chart is hand-drawn inline SVG so the
 * designer and the player produce an identical result; these tests assert the
 * SVG shape per chart type (bar/line/pie), the static inline-CSV path, and the
 * live data-source fetch path (auth gating + proxy URL + rendered series).
 */
describe('renderDesignToDOM — chart widget (static inline CSV)', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    host = mountContainer();
  });
  afterEach(() => {
    host?.remove();
  });

  const chartWith = (
    id: string,
    extra: Record<string, unknown>,
  ): ReturnType<typeof widget> =>
    widget({
      id,
      elementType: 'widget_chart',
      config: {
        kind: 'chart',
        csv: 'Quarter,Revenue\nQ1,42\nQ2,55\nQ3,61\nQ4,78',
        hasHeader: true,
        labelColumn: 0,
        valueColumn: 1,
        ...extra,
      },
    });

  it('renders one <rect> bar per data row for a bar chart', () => {
    const design = makeDesign(1920, 1080, [chartWith('chart-bar', { chartType: 'bar' })]);
    const handle = renderDesignToDOM(design, host);
    const svg = handle
      .getElementById('chart-bar')
      ?.querySelector('[data-renderer-type="widget-chart"]');
    expect(svg).toBeTruthy();
    expect(svg?.getAttribute('data-chart-type')).toBe('bar');
    // 4 data rows (header skipped) → 4 bar rects.
    expect(svg?.querySelectorAll('rect').length).toBe(4);
    handle.dispose();
  });

  it('renders a <polyline> for a line chart', () => {
    const design = makeDesign(1920, 1080, [chartWith('chart-line', { chartType: 'line' })]);
    const handle = renderDesignToDOM(design, host);
    const svg = handle.getElementById('chart-line')?.querySelector('svg');
    expect(svg?.getAttribute('data-chart-type')).toBe('line');
    expect(svg?.querySelectorAll('polyline').length).toBe(1);
    // One marker circle per point.
    expect(svg?.querySelectorAll('circle').length).toBe(4);
    handle.dispose();
  });

  it('renders one <path> slice per data row for a pie chart', () => {
    const design = makeDesign(1920, 1080, [chartWith('chart-pie', { chartType: 'pie' })]);
    const handle = renderDesignToDOM(design, host);
    const svg = handle.getElementById('chart-pie')?.querySelector('svg');
    expect(svg?.getAttribute('data-chart-type')).toBe('pie');
    expect(svg?.querySelectorAll('path').length).toBe(4);
    handle.dispose();
  });

  it('skips rows whose value column is non-numeric', () => {
    const design = makeDesign(1920, 1080, [
      chartWith('chart-skip', {
        chartType: 'bar',
        csv: 'k,v\nA,10\nB,not-a-number\nC,30',
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const svg = handle.getElementById('chart-skip')?.querySelector('svg');
    // 2 numeric rows → 2 bars (the non-numeric middle row is dropped).
    expect(svg?.querySelectorAll('rect').length).toBe(2);
    handle.dispose();
  });
});

describe('renderDesignToDOM — chart widget (live data source)', () => {
  let host: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          columns: ['Region', 'Sales'],
          rows: [
            ['North', '120'],
            ['South', '90'],
            ['East', '150'],
          ],
          fetchedAt: '2026-06-10T19:00:00.000Z',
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

  it('renders "Sign in required" with no auth headers and does not fetch', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'chart-live-noauth',
        elementType: 'widget_chart',
        config: {
          kind: 'chart',
          chartType: 'bar',
          dataSource: { kind: 'sheet', url: 'https://docs.google.com/x/pub?output=csv' },
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const text = handle.getElementById('chart-live-noauth')?.textContent ?? '';
    expect(text).toContain('Sign in required');
    expect(fetchSpy).not.toHaveBeenCalled();
    handle.dispose();
  });

  it('fetches /v1/widgets/data/data-source with a base64 spec and charts the rows', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'chart-live',
        elementType: 'widget_chart',
        config: {
          kind: 'chart',
          chartType: 'bar',
          labelColumn: 0,
          valueColumn: 1,
          dataSource: {
            kind: 'sheet',
            url: 'https://docs.google.com/spreadsheets/d/abc/pub?output=csv',
          },
          refreshMs: 60_000,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer screen-token' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const url = fetchSpy.mock.calls[0]?.[0] as string;
    expect(url).toContain('/v1/widgets/data/data-source?spec=');
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)?.Authorization).toBe(
      'Bearer screen-token',
    );

    await vi.waitFor(() => {
      const svg = handle.getElementById('chart-live')?.querySelector('svg');
      // 3 live rows (columns header is separate) → 3 bars.
      expect(svg?.querySelectorAll('rect').length).toBe(3);
    });
    handle.dispose();
  });
});
