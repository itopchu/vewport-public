import type { MenuBoardWidgetConfig } from '@vewport/shared-types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';
import type { RenderOptions } from '../../types';
import { fetchDataSource } from './data-source';

/**
 * Menu-board widget renderer. Mirrors the table/queue two-mode lifecycle:
 *   - **Static** (inline CSV): renders synchronously, no timers.
 *   - **Live** ({@link MenuBoardWidgetConfig.dataSource}): fetches the
 *     normalised grid from the SSRF-guarded widget data proxy on a cadence.
 *
 * Rows are grouped under section headers and laid out as a styled board
 * (item name left, price right) — distinct from the plain grid the table
 * widget draws. A non-empty cell in the sold-out column strikes the item
 * through and tags it "86".
 */
const DEFAULT_TEXT = '#f8fafc';
const DEFAULT_ACCENT = '#f59e0b';
const MUTED = '#a1a1aa';
const FONT =
  '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const STORED_KEY = 'widgetMenuKey';

interface MenuItem {
  name: string;
  price: string;
  description: string;
  soldOut: boolean;
}

function parseCsv(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(',').map((cell) => cell.trim()));
}

function statusEl(message: string, color: string): HTMLElement {
  const div = document.createElement('div');
  div.dataset.rendererType = 'widget-menu-status';
  div.textContent = message;
  div.style.color = color;
  div.style.fontFamily = FONT;
  div.style.fontSize = '0.875rem';
  div.style.padding = '0.75rem';
  return div;
}

/**
 * Group resolved rows into ordered sections of items. Negative/absent column
 * indices disable that field (no sections, no price, etc.). A row with no item
 * name is skipped.
 */
function rowsToSections(
  rows: string[][],
  config: MenuBoardWidgetConfig,
  header: boolean,
): { section: string; items: MenuItem[] }[] {
  const start = header ? 1 : 0;
  const secCol = config.sectionColumn ?? 0;
  const nameCol = config.nameColumn ?? 1;
  const priceCol = config.priceColumn ?? 2;
  const descCol = config.descriptionColumn ?? 3;
  const soldCol = config.soldOutColumn ?? 4;

  const order: string[] = [];
  const bySection = new Map<string, MenuItem[]>();

  for (let i = start; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    const name = (row[nameCol] ?? '').trim();
    if (!name) continue;
    const section = secCol >= 0 ? (row[secCol] ?? '').trim() : '';
    if (!bySection.has(section)) {
      bySection.set(section, []);
      order.push(section);
    }
    bySection.get(section)!.push({
      name,
      price: priceCol >= 0 ? (row[priceCol] ?? '').trim() : '',
      description: descCol >= 0 ? (row[descCol] ?? '').trim() : '',
      soldOut: soldCol >= 0 ? (row[soldCol] ?? '').trim().length > 0 : false,
    });
  }

  return order.map((section) => ({
    section,
    items: bySection.get(section) ?? [],
  }));
}

function buildItemRow(
  item: MenuItem,
  config: MenuBoardWidgetConfig,
  accent: string,
): HTMLElement {
  const row = document.createElement('div');
  row.dataset.rendererType = 'widget-menu-item';
  row.style.cssText =
    'display:flex;align-items:baseline;justify-content:space-between;gap:0.75rem;';
  if (item.soldOut) row.style.opacity = '0.5';

  const left = document.createElement('div');
  left.style.cssText = 'display:flex;flex-direction:column;min-width:0;';

  const nameLine = document.createElement('div');
  nameLine.style.cssText =
    'display:flex;align-items:baseline;gap:0.5rem;font-size:1.25rem;font-weight:600;';
  const name = document.createElement('span');
  name.textContent = item.name;
  if (item.soldOut) name.style.textDecoration = 'line-through';
  nameLine.appendChild(name);
  if (item.soldOut) {
    const tag = document.createElement('span');
    tag.dataset.rendererType = 'widget-menu-soldout';
    tag.textContent = '86';
    tag.style.cssText = `font-size:0.7rem;font-weight:700;letter-spacing:0.05em;border:1px solid ${MUTED};border-radius:0.25rem;padding:0 0.25rem;color:${MUTED};`;
    nameLine.appendChild(tag);
  }
  left.appendChild(nameLine);

  if (item.description) {
    const desc = document.createElement('div');
    desc.textContent = item.description;
    desc.style.cssText = `font-size:0.875rem;color:${MUTED};`;
    left.appendChild(desc);
  }
  row.appendChild(left);

  if (item.price) {
    const price = document.createElement('span');
    price.dataset.rendererType = 'widget-menu-price';
    price.textContent = `${config.currency ?? ''}${item.price}`;
    price.style.cssText = `flex:none;font-size:1.25rem;font-weight:700;color:${accent};`;
    if (item.soldOut) price.style.textDecoration = 'line-through';
    row.appendChild(price);
  }

  return row;
}

function buildBoard(
  el: HTMLElement,
  config: MenuBoardWidgetConfig,
  sections: { section: string; items: MenuItem[] }[],
): void {
  const text = config.textColor ?? DEFAULT_TEXT;
  const accent = config.accentColor ?? DEFAULT_ACCENT;

  const wrap = document.createElement('div');
  wrap.dataset.rendererType = 'widget-menu';
  wrap.style.cssText = `display:flex;flex-direction:column;width:100%;height:100%;font-family:${FONT};color:${text};gap:0.75rem;overflow:hidden;`;

  if (config.title) {
    const title = document.createElement('div');
    title.textContent = config.title;
    title.style.cssText = `font-size:1.5rem;font-weight:800;letter-spacing:0.02em;`;
    wrap.appendChild(title);
  }

  if (sections.length === 0) {
    const empty = document.createElement('div');
    empty.textContent = '—';
    empty.style.cssText = `color:${MUTED};font-size:1.25rem;`;
    wrap.appendChild(empty);
    el.replaceChildren(wrap);
    return;
  }

  for (const { section, items } of sections) {
    const group = document.createElement('div');
    group.style.cssText = 'display:flex;flex-direction:column;gap:0.4rem;';
    if (section) {
      const head = document.createElement('div');
      head.dataset.rendererType = 'widget-menu-section';
      head.textContent = section;
      head.style.cssText = `font-size:0.8rem;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:${accent};border-bottom:1px solid ${accent};padding-bottom:0.2rem;`;
      group.appendChild(head);
    }
    for (const item of items) {
      group.appendChild(buildItemRow(item, config, accent));
    }
    wrap.appendChild(group);
  }

  el.replaceChildren(wrap);
}

function applyHostStyles(el: HTMLElement): void {
  ensureHostLayout(el);
  el.style.alignItems = 'stretch';
  el.style.justifyContent = 'flex-start';
  el.style.padding = '1.25rem';
  el.style.textAlign = 'left';
  el.style.overflow = 'hidden';
}

export function renderMenuWidget(
  el: HTMLElement,
  config: MenuBoardWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  applyHostStyles(el);

  const render = (rows: string[][], header: boolean): void => {
    buildBoard(el, config, rowsToSections(rows, config, header));
  };

  // Static (inline CSV) mode — synchronous, no timers.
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
    render(parseCsv(config.csv ?? ''), config.hasHeader ?? true);
    return;
  }

  // Live mode — fetch on a cadence and re-render.
  const nextKey = shallowConfigKey(config);
  if (el.dataset[STORED_KEY] === nextKey && el.firstChild) {
    return;
  }
  el.dataset[STORED_KEY] = nextKey;

  const dataSource = config.dataSource;
  el.replaceChildren(statusEl('Loading…', MUTED));

  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    el.replaceChildren(statusEl('Sign in required', MUTED));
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
      render(rows, data.columns.length > 0);
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      if (aborted) return;
      if (el.querySelector('[data-renderer-type="widget-menu"]') == null) {
        el.replaceChildren(statusEl('Data unavailable', MUTED));
      }
    }
  };

  void fetchOnce();
  const refreshMs = Math.max(30_000, config.refreshMs ?? 300_000);
  const handle = window.setInterval(() => {
    void fetchOnce();
  }, refreshMs);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    window.clearInterval(handle);
  });
}
