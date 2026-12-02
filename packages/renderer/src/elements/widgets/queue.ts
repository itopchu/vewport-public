import type { QueueWidgetConfig } from '@vewport/shared-types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';
import type { RenderOptions } from '../../types';
import { fetchDataSource } from './data-source';

/**
 * Queue / "now serving" widget renderer.
 *
 * Mirrors the table widget's two-mode lifecycle:
 *   - **Static** (inline CSV): renders the board synchronously, no timers.
 *   - **Live** ({@link QueueWidgetConfig.dataSource}): fetches the normalised
 *     grid from the SSRF-guarded widget data proxy on a fast cadence (queues
 *     move quickly) and re-renders, flashing the current call when the ticket
 *     changes.
 *
 * Convention: the FIRST data row is the current call; the rest are recent
 * calls. TICKET-ONLY by design — only the ticket + destination columns are
 * read, so a clinic board never displays a patient name.
 */
const DEFAULT_TEXT = '#e4e4e7';
const DEFAULT_ACCENT = '#10b981';
const MUTED = '#a1a1aa';
const FONT =
  '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const STORED_KEY = 'widgetQueueKey';
const TICKET_KEY = 'widgetQueueTicket';

interface Call {
  ticket: string;
  destination: string;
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
  div.dataset.rendererType = 'widget-queue-status';
  div.textContent = message;
  div.style.color = color;
  div.style.fontFamily = FONT;
  div.style.fontSize = '0.875rem';
  div.style.padding = '0.75rem';
  return div;
}

function rowsToCalls(
  rows: string[][],
  config: QueueWidgetConfig,
  header: boolean,
): Call[] {
  const start = header ? 1 : 0;
  const tcol = config.ticketColumn ?? 0;
  const dcol = config.destinationColumn ?? 1;
  const calls: Call[] = [];
  for (let i = start; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    const ticket = (row[tcol] ?? '').trim();
    if (!ticket) continue;
    calls.push({ ticket, destination: (row[dcol] ?? '').trim() });
  }
  return calls;
}

function buildBoard(
  el: HTMLElement,
  config: QueueWidgetConfig,
  calls: Call[],
): void {
  const text = config.textColor ?? DEFAULT_TEXT;
  const accent = config.accentColor ?? DEFAULT_ACCENT;
  const recentCount = Math.max(0, config.recentCount ?? 4);

  const wrap = document.createElement('div');
  wrap.dataset.rendererType = 'widget-queue';
  wrap.style.cssText = `display:flex;flex-direction:column;width:100%;height:100%;font-family:${FONT};color:${text};gap:0.5rem;overflow:hidden;`;

  const title = document.createElement('div');
  title.textContent = config.title ?? 'Now serving';
  title.style.cssText = `font-size:1rem;font-weight:600;color:${MUTED};text-transform:uppercase;letter-spacing:0.05em;`;
  wrap.appendChild(title);

  const current = calls[0];
  const cur = document.createElement('div');
  cur.dataset.rendererType = 'widget-queue-current';
  cur.style.cssText = 'display:flex;align-items:baseline;gap:0.75rem;flex-wrap:wrap;';
  if (current) {
    const ticket = document.createElement('span');
    ticket.textContent = current.ticket;
    ticket.style.cssText = `font-size:3.5rem;font-weight:800;line-height:1;color:${accent};`;
    cur.appendChild(ticket);
    if (current.destination) {
      const arrow = document.createElement('span');
      arrow.textContent = '→';
      arrow.style.cssText = `font-size:2rem;color:${MUTED};`;
      const dest = document.createElement('span');
      dest.textContent = current.destination;
      dest.style.cssText = 'font-size:2rem;font-weight:600;';
      cur.append(arrow, dest);
    }
  } else {
    cur.textContent = '—';
    cur.style.fontSize = '2rem';
    cur.style.color = MUTED;
  }
  wrap.appendChild(cur);

  if (recentCount > 0 && calls.length > 1) {
    const recent = document.createElement('div');
    recent.style.cssText = 'display:flex;flex-direction:column;gap:0.25rem;margin-top:0.25rem;';
    for (const call of calls.slice(1, 1 + recentCount)) {
      const row = document.createElement('div');
      row.style.cssText = `display:flex;gap:0.5rem;font-size:1rem;color:${MUTED};`;
      const ticket = document.createElement('span');
      ticket.textContent = call.ticket;
      ticket.style.cssText = 'font-weight:600;min-width:3rem;';
      const dest = document.createElement('span');
      dest.textContent = call.destination;
      row.append(ticket, dest);
      recent.appendChild(row);
    }
    wrap.appendChild(recent);
  }

  el.replaceChildren(wrap);
}

/**
 * One scale pulse on the current call when the ticket changes. Pure transform
 * (no opacity strobe) and gated on reduced-motion, so it stays well clear of
 * the WCAG 2.3.1 flash threshold.
 */
function flashCurrent(el: HTMLElement): void {
  const cur = el.querySelector('[data-renderer-type="widget-queue-current"]');
  if (!(cur instanceof HTMLElement) || !cur.animate) return;
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }
  cur.animate(
    [
      { transform: 'scale(1)' },
      { transform: 'scale(1.06)' },
      { transform: 'scale(1)' },
    ],
    { duration: 500, easing: 'ease-out' },
  );
}

function applyHostStyles(el: HTMLElement): void {
  ensureHostLayout(el);
  el.style.alignItems = 'stretch';
  el.style.justifyContent = 'flex-start';
  el.style.padding = '1rem';
  el.style.textAlign = 'left';
  el.style.overflow = 'hidden';
}

export function renderQueueWidget(
  el: HTMLElement,
  config: QueueWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  applyHostStyles(el);

  const renderCalls = (rows: string[][], header: boolean): void => {
    const calls = rowsToCalls(rows, config, header);
    const prevTicket = el.dataset[TICKET_KEY];
    buildBoard(el, config, calls);
    const nextTicket = calls[0]?.ticket ?? '';
    if (
      (config.flashOnChange ?? true) &&
      prevTicket !== undefined &&
      prevTicket !== nextTicket
    ) {
      flashCurrent(el);
    }
    el.dataset[TICKET_KEY] = nextTicket;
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
    delete el.dataset[TICKET_KEY];
    renderCalls(parseCsv(config.csv ?? ''), config.hasHeader ?? true);
    return;
  }

  // Live mode — fetch on a fast cadence and flash on change.
  const nextKey = shallowConfigKey(config);
  if (el.dataset[STORED_KEY] === nextKey && el.firstChild) {
    return;
  }
  el.dataset[STORED_KEY] = nextKey;
  delete el.dataset[TICKET_KEY];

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
      renderCalls(rows, data.columns.length > 0);
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      if (aborted) return;
      if (el.querySelector('[data-renderer-type="widget-queue"]') == null) {
        el.replaceChildren(statusEl('Data unavailable', MUTED));
      }
    }
  };

  void fetchOnce();
  const refreshMs = Math.max(5_000, config.refreshMs ?? 15_000);
  const handle = window.setInterval(() => {
    void fetchOnce();
  }, refreshMs);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    window.clearInterval(handle);
  });
}
