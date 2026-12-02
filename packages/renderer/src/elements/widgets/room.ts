import type { CalendarFeedData, RoomStatusWidgetConfig } from '@vewport/shared-types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';
import type { RenderOptions } from '../../types';

/**
 * Room-status door-panel widget. Answers "is this room free right now, and
 * until when?" from a live iCalendar feed (fetched through the SSRF-guarded
 * calendar proxy with `includeOngoing=true`, so a meeting happening NOW is
 * known) or an inline list of today's bookings.
 *
 * The status computation is a pure function ({@link computeRoomStatus}) so it
 * is unit-tested directly without a network or a fake clock baked into the DOM.
 */
const DEFAULT_TEXT = '#f8fafc';
const DEFAULT_FREE = '#22c55e';
const DEFAULT_BUSY = '#ef4444';
const MUTED = '#94a3b8';
const FONT =
  '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const STORED_KEY = 'widgetRoomKey';

export interface RoomEvent {
  startMs: number;
  endMs: number;
  title: string;
}

export interface RoomStatus {
  busy: boolean;
  current: RoomEvent | null;
  next: RoomEvent | null;
}

/**
 * Pure status resolver: given the room's events and the current epoch ms,
 * report whether the room is busy now (an event covers `now`), the covering
 * event, and the next future event. Exported for unit tests.
 */
export function computeRoomStatus(events: RoomEvent[], now: number): RoomStatus {
  const sorted = [...events]
    .filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs))
    .sort((a, b) => a.startMs - b.startMs);
  const current =
    sorted.find((e) => e.startMs <= now && now < e.endMs) ?? null;
  const next = sorted.find((e) => e.startMs > now) ?? null;
  return { busy: current !== null, current, next };
}

function fmtClock(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? 'pm' : 'am';
  const hour12 = ((h + 11) % 12) + 1;
  const mm = m < 10 ? `0${m}` : String(m);
  return `${hour12}:${mm} ${ampm}`;
}

/** Parse one booking time cell: `HH:MM` (today, local) or an ISO datetime. */
function parseTimeCell(cell: string): number {
  const trimmed = cell.trim();
  if (/^\d{1,2}:\d{2}$/.test(trimmed)) {
    const [h, m] = trimmed.split(':').map((x) => Number(x));
    const d = new Date();
    d.setHours(h ?? 0, m ?? 0, 0, 0);
    return d.getTime();
  }
  const ts = Date.parse(trimmed);
  return Number.isFinite(ts) ? ts : NaN;
}

function parseInlineBookings(
  csv: string,
  hasHeader: boolean,
): RoomEvent[] {
  const rows = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(',').map((cell) => cell.trim()));
  const start = hasHeader ? 1 : 0;
  const events: RoomEvent[] = [];
  for (let i = start; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    const startMs = parseTimeCell(row[0] ?? '');
    const endMs = parseTimeCell(row[1] ?? '');
    const title = (row[2] ?? '').trim();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    events.push({ startMs, endMs, title });
  }
  return events;
}

function feedToEvents(data: CalendarFeedData): RoomEvent[] {
  return data.events.map((e) => {
    const startMs = Date.parse(e.start);
    const endMs = e.end ? Date.parse(e.end) : startMs;
    return {
      startMs,
      endMs: Number.isFinite(endMs) ? endMs : startMs,
      title: e.summary || '(untitled)',
    };
  });
}

function statusEl(message: string, color: string): HTMLElement {
  const div = document.createElement('div');
  div.dataset.rendererType = 'widget-room-message';
  div.textContent = message;
  div.style.color = color;
  div.style.fontFamily = FONT;
  div.style.fontSize = '0.875rem';
  return div;
}

function buildPanel(
  el: HTMLElement,
  config: RoomStatusWidgetConfig,
  status: RoomStatus,
): void {
  const text = config.textColor ?? DEFAULT_TEXT;
  const freeColor = config.freeColor ?? DEFAULT_FREE;
  const busyColor = config.busyColor ?? DEFAULT_BUSY;
  const accent = status.busy ? busyColor : freeColor;

  const wrap = document.createElement('div');
  wrap.dataset.rendererType = 'widget-room';
  wrap.dataset.roomBusy = status.busy ? '1' : '0';
  wrap.style.cssText = `display:flex;flex-direction:column;gap:0.75rem;width:100%;height:100%;font-family:${FONT};color:${text};overflow:hidden;`;

  if (config.roomName) {
    const name = document.createElement('div');
    name.dataset.rendererType = 'widget-room-name';
    name.textContent = config.roomName;
    name.style.cssText = `font-size:1.25rem;font-weight:600;color:${MUTED};`;
    wrap.appendChild(name);
  }

  const statusWord = document.createElement('div');
  statusWord.dataset.rendererType = 'widget-room-status';
  statusWord.textContent = status.busy
    ? config.busyLabel ?? 'In use'
    : config.freeLabel ?? 'Available';
  statusWord.style.cssText = `font-size:3rem;font-weight:800;line-height:1.05;color:${accent};`;
  wrap.appendChild(statusWord);

  const detail = document.createElement('div');
  detail.dataset.rendererType = 'widget-room-detail';
  detail.style.cssText = 'display:flex;flex-direction:column;gap:0.35rem;';

  if (status.busy && status.current) {
    const cur = document.createElement('div');
    cur.style.cssText = 'font-size:1.5rem;font-weight:600;';
    cur.textContent = status.current.title;
    const until = document.createElement('div');
    until.style.cssText = `font-size:1.1rem;color:${MUTED};`;
    until.textContent = `until ${fmtClock(status.current.endMs)}`;
    detail.append(cur, until);
    if (status.next) {
      const nxt = document.createElement('div');
      nxt.style.cssText = `font-size:1rem;color:${MUTED};margin-top:0.25rem;`;
      nxt.textContent = `Next: ${status.next.title} · ${fmtClock(status.next.startMs)}`;
      detail.appendChild(nxt);
    }
  } else if (status.next) {
    const free = document.createElement('div');
    free.style.cssText = 'font-size:1.5rem;font-weight:600;';
    free.textContent = `Free until ${fmtClock(status.next.startMs)}`;
    const nxt = document.createElement('div');
    nxt.style.cssText = `font-size:1.1rem;color:${MUTED};`;
    nxt.textContent = `Next: ${status.next.title}`;
    detail.append(free, nxt);
  } else {
    const free = document.createElement('div');
    free.style.cssText = `font-size:1.25rem;color:${MUTED};`;
    free.textContent = 'Free for the rest of the day';
    detail.appendChild(free);
  }

  wrap.appendChild(detail);
  el.replaceChildren(wrap);
}

function baseUrl(opts: RenderOptions): string {
  const raw = opts.widgetsApiBaseUrl ?? '/v1';
  return raw.replace(/\/+$/, '');
}

function applyHostStyles(el: HTMLElement): void {
  ensureHostLayout(el);
  el.style.alignItems = 'stretch';
  el.style.justifyContent = 'center';
  el.style.padding = '1.5rem';
  el.style.textAlign = 'left';
  el.style.overflow = 'hidden';
}

export function renderRoomWidget(
  el: HTMLElement,
  config: RoomStatusWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  applyHostStyles(el);

  const live = Boolean(config.icalUrl && config.icalUrl.trim());

  // Inline mode — synchronous, no network. Recomputes against the current
  // time on each patch (and the player re-patches periodically).
  if (!live) {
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
    const events = parseInlineBookings(
      config.bookings ?? '',
      config.hasHeader ?? true,
    );
    buildPanel(el, config, computeRoomStatus(events, Date.now()));
    return;
  }

  // Live mode — fetch the calendar feed (ongoing + upcoming) on a cadence.
  const nextKey = shallowConfigKey(config);
  if (el.dataset[STORED_KEY] === nextKey && el.firstChild) {
    return;
  }
  el.dataset[STORED_KEY] = nextKey;

  el.replaceChildren(statusEl('Loading…', MUTED));
  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    el.replaceChildren(statusEl('Sign in required', MUTED));
    return;
  }

  let aborted = false;
  const controller = new AbortController();
  const fetchOnce = async (): Promise<void> => {
    const params = new URLSearchParams({
      url: config.icalUrl ?? '',
      count: '20',
      includeOngoing: 'true',
    });
    const url = `${baseUrl(opts)}/widgets/data/calendar?${params.toString()}`;
    try {
      const res = await fetch(url, { headers: auth, signal: controller.signal });
      if (!res.ok) {
        if (el.querySelector('[data-renderer-type="widget-room"]') == null) {
          el.replaceChildren(statusEl(`Error ${res.status}`, MUTED));
        }
        return;
      }
      const body = (await res.json()) as
        | { data?: CalendarFeedData }
        | CalendarFeedData;
      const data =
        'data' in body && body.data ? body.data : (body as CalendarFeedData);
      if (aborted) return;
      buildPanel(el, config, computeRoomStatus(feedToEvents(data), Date.now()));
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      if (aborted) return;
      if (el.querySelector('[data-renderer-type="widget-room"]') == null) {
        el.replaceChildren(statusEl('Offline', MUTED));
      }
    }
  };

  void fetchOnce();
  const refreshMs = Math.max(30_000, config.refreshMs ?? 60_000);
  const handle = window.setInterval(() => {
    void fetchOnce();
  }, refreshMs);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    window.clearInterval(handle);
  });
}
