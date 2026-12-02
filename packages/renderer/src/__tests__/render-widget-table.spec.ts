import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { parseCsv } from '../elements/widgets/table';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('parseCsv (table widget)', () => {
  it('handles a simple CSV with header + 2 rows', () => {
    const rows = parseCsv('a,b,c\n1,2,3\n4,5,6');
    expect(rows).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
      ['4', '5', '6'],
    ]);
  });

  it('preserves empty cells produced by consecutive commas', () => {
    const rows = parseCsv(',a,,b');
    expect(rows).toEqual([['', 'a', '', 'b']]);
  });

  it('filters out empty lines from consecutive newlines', () => {
    const rows = parseCsv('a,b\n\n\n\nc,d\n');
    expect(rows).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });
});

describe('renderDesignToDOM — Table widget', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    host = mountContainer();
  });

  afterEach(() => {
    host?.remove();
  });

  it('renders a <thead> row when hasHeader is true', () => {
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'tbl-1',
        elementType: 'widget_table',
        config: {
          kind: 'table',
          csv: 'name,team\nAlice,A\nBob,B',
          hasHeader: true,
          alternateRowBackground: false,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const root = handle.getElementById('tbl-1');
    const thead = root?.querySelector('thead');
    const theadCells = thead?.querySelectorAll('th');
    expect(thead).toBeTruthy();
    expect(theadCells?.length).toBe(2);
    expect(theadCells?.[0]?.textContent).toBe('name');
    expect(theadCells?.[1]?.textContent).toBe('team');
    const bodyRows = root?.querySelectorAll('tbody tr');
    expect(bodyRows?.length).toBe(2);
    handle.dispose();
  });

  it('applies alternateRowBackground to odd-indexed body rows only', () => {
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'tbl-2',
        elementType: 'widget_table',
        config: {
          kind: 'table',
          csv: 'h1,h2\nr0-c0,r0-c1\nr1-c0,r1-c1\nr2-c0,r2-c1\nr3-c0,r3-c1',
          hasHeader: true,
          alternateRowBackground: true,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const root = handle.getElementById('tbl-2');
    const bodyRows = root?.querySelectorAll<HTMLTableRowElement>('tbody tr');
    expect(bodyRows?.length).toBe(4);
    // bodyIdx 0, 2 → no alt bg. bodyIdx 1, 3 → ALT_ROW_BG applied.
    expect(bodyRows?.[0]?.style.background).toBe('');
    expect(bodyRows?.[1]?.style.background).not.toBe('');
    expect(bodyRows?.[2]?.style.background).toBe('');
    expect(bodyRows?.[3]?.style.background).not.toBe('');
    handle.dispose();
  });

  it('applies custom textColor and headerBackground overrides', () => {
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'tbl-3',
        elementType: 'widget_table',
        config: {
          kind: 'table',
          csv: 'a,b\n1,2',
          hasHeader: true,
          alternateRowBackground: false,
          textColor: '#ff00ff',
          headerBackground: '#123456',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const root = handle.getElementById('tbl-3');
    const table = root?.querySelector<HTMLTableElement>('table');
    // jsdom normalises hex colours to rgb(...) strings on read.
    expect(table?.style.color).toMatch(/#ff00ff|rgb\(\s*255,\s*0,\s*255\s*\)/i);
    const th = root?.querySelector<HTMLTableCellElement>('thead th');
    expect(th?.style.background).toMatch(
      /#123456|rgb\(\s*18,\s*52,\s*86\s*\)/i,
    );
    handle.dispose();
  });
});

describe('renderDesignToDOM — Table widget (live data source)', () => {
  let host: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          columns: ['Name', 'Score'],
          rows: [
            ['Alice', '42'],
            ['Bob', '37'],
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

  it('shows "Sign in required" with no auth and does not fetch', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'tbl-live-noauth',
        elementType: 'widget_table',
        config: {
          kind: 'table',
          csv: '',
          hasHeader: true,
          alternateRowBackground: false,
          dataSource: { kind: 'csv', url: 'https://example.com/data.csv' },
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    expect(handle.getElementById('tbl-live-noauth')?.textContent).toContain(
      'Sign in required',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    handle.dispose();
  });

  it('fetches the data-source proxy and renders the returned grid', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'tbl-live',
        elementType: 'widget_table',
        config: {
          kind: 'table',
          csv: 'ignored,inline',
          hasHeader: true,
          alternateRowBackground: false,
          dataSource: { kind: 'csv', url: 'https://example.com/data.csv' },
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

    await vi.waitFor(() => {
      const root = handle.getElementById('tbl-live');
      const headers = root?.querySelectorAll('thead th');
      expect(headers?.[0]?.textContent).toBe('Name');
      expect(headers?.[1]?.textContent).toBe('Score');
      expect(root?.querySelectorAll('tbody tr').length).toBe(2);
    });
    handle.dispose();
  });
});
