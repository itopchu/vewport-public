import type { TableWidgetConfig } from '@vewport/shared-types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';
import type { RenderOptions } from '../../types';
import { fetchDataSource } from './data-source';

/**
 * Track B (Session 6.1) — Table widget renderer.
 *
 * Two modes:
 *   - **Static** (legacy, unchanged): renders a styled HTML `<table>` from the
 *     inline CSV string with a naive split-on-commas parse (quoted cells with
 *     embedded commas/newlines are out of scope — the live path handles those
 *     server-side).
 *   - **Live** (P1c): when `config.dataSource` is set, fetches the normalized
 *     grid from the SSRF-guarded widget data proxy on `refreshMs` cadence and
 *     renders that, ignoring `csv`. Mirrors the weather widget's fetch /
 *     interval / cleanup lifecycle so it works in the designer and the player.
 */
export function parseCsv(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(',').map((cell) => cell.trim()));
}

const DEFAULT_TEXT_COLOR = '#e4e4e7';
const DEFAULT_HEADER_BG = '#27272a';
const HEADER_BORDER = '#3f3f46';
const ROW_BORDER = '#27272a';
const ALT_ROW_BG = '#18181b';
const MUTED_COLOR = '#a1a1aa';
const STORED_KEY = 'widgetTableKey';

function cell(text: string, styles: Partial<CSSStyleDeclaration>): HTMLTableCellElement {
  const td = document.createElement('td');
  Object.assign(td.style, styles);
  td.textContent = text;
  return td;
}

function headerCell(text: string, bg: string): HTMLTableCellElement {
  const th = document.createElement('th');
  th.textContent = text;
  th.style.background = bg;
  th.style.fontWeight = '600';
  th.style.padding = '0.5rem';
  th.style.textAlign = 'left';
  th.style.borderBottom = `1px solid ${HEADER_BORDER}`;
  return th;
}

function statusEl(message: string, color: string): HTMLElement {
  const div = document.createElement('div');
  div.dataset.rendererType = 'widget-table-status';
  div.textContent = message;
  div.style.color = color;
  div.style.fontFamily =
    '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  div.style.fontSize = '0.875rem';
  div.style.padding = '0.75rem';
  return div;
}

/**
 * Build the `<table>` DOM from a parsed grid. `header` indicates whether the
 * first row is a header (driven by `config.hasHeader` in static mode, or by
 * the proxy supplying columns in live mode).
 */
function buildTable(
  el: HTMLElement,
  config: TableWidgetConfig,
  rows: string[][],
  header: boolean,
): void {
  const textColor = config.textColor ?? DEFAULT_TEXT_COLOR;
  const headerBg = config.headerBackground ?? DEFAULT_HEADER_BG;
  const totalRows = rows.length;
  const fontSize = totalRows > 20 ? '0.875rem' : '1rem';

  const table = document.createElement('table');
  table.dataset.rendererType = 'widget-table';
  table.style.width = '100%';
  table.style.height = '100%';
  table.style.borderCollapse = 'collapse';
  table.style.fontFamily =
    '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  table.style.color = textColor;
  table.style.fontSize = fontSize;
  table.style.tableLayout = 'fixed';

  let bodyStart = 0;
  if (header && rows.length > 0) {
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    const headerRow = rows[0] ?? [];
    for (const text of headerRow) {
      tr.appendChild(headerCell(text, headerBg));
    }
    thead.appendChild(tr);
    table.appendChild(thead);
    bodyStart = 1;
  }

  const tbody = document.createElement('tbody');
  for (let i = bodyStart; i < rows.length; i += 1) {
    const bodyIdx = i - bodyStart;
    const rowCells = rows[i] ?? [];
    const tr = document.createElement('tr');
    const isAlt = config.alternateRowBackground && bodyIdx % 2 === 1;
    if (isAlt) {
      tr.style.background = ALT_ROW_BG;
    }
    for (const text of rowCells) {
      tr.appendChild(
        cell(text, {
          padding: '0.5rem',
          borderBottom: `1px solid ${ROW_BORDER}`,
          verticalAlign: 'top',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }),
      );
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  el.replaceChildren(table);
}

function applyHostStyles(el: HTMLElement): void {
  ensureHostLayout(el);
  // ensureHostLayout centers content; a table fills the host instead.
  el.style.alignItems = 'stretch';
  el.style.justifyContent = 'flex-start';
  el.style.padding = '0';
  el.style.textAlign = 'left';
  el.style.overflow = 'auto';
}

export function renderTableWidget(
  el: HTMLElement,
  config: TableWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  applyHostStyles(el);

  // Static (inline CSV) mode — synchronous, no timers. Clear any prior live
  // cleanup left over from a config that previously had a data source.
  if (!config.dataSource) {
    const prior = cleanups.get(el);
    if (prior) {
      try {
        prior();
      } catch {
        // ignore
      }
      cleanups.delete(el);
    }
    delete el.dataset[STORED_KEY];
    buildTable(el, config, parseCsv(config.csv ?? ''), config.hasHeader);
    return;
  }

  // Live mode — fetch the grid from the data-source proxy on a cadence.
  const nextKey = shallowConfigKey(config);
  if (el.dataset[STORED_KEY] === nextKey && el.firstChild) {
    // Unchanged config with a running timer — leave the interval in place.
    return;
  }
  el.dataset[STORED_KEY] = nextKey;

  const dataSource = config.dataSource;
  el.replaceChildren(statusEl('Loading data…', MUTED_COLOR));

  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    el.replaceChildren(statusEl('Sign in required', MUTED_COLOR));
    return;
  }

  let aborted = false;
  const controller = new AbortController();
  const fetchOnce = async (): Promise<void> => {
    try {
      const data = await fetchDataSource(opts, dataSource, controller.signal);
      if (aborted) return;
      const rows =
        data.columns.length > 0 ? [data.columns, ...data.rows] : data.rows;
      buildTable(el, config, rows, data.columns.length > 0);
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      if (aborted) return;
      if (el.querySelector('[data-renderer-type="widget-table"]') == null) {
        el.replaceChildren(statusEl('Data unavailable', MUTED_COLOR));
      }
    }
  };

  void fetchOnce();
  const refreshMs = Math.max(15_000, config.refreshMs ?? 300_000);
  const handle = window.setInterval(() => {
    void fetchOnce();
  }, refreshMs);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    window.clearInterval(handle);
  });
}
