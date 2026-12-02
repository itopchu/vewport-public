import type {
  CalendarEventData,
  CalendarFeedData,
  CalendarWidgetConfig,
} from '@vewport/shared-types';
import type { RenderOptions } from '../../types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';

const STORED_KEY = 'widgetCalendarKey';
const POLL_MS = 15 * 60 * 1000;
const MONTH_SHORT = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];

function baseUrl(opts: RenderOptions): string {
  const raw = opts.widgetsApiBaseUrl ?? '/v1';
  return raw.replace(/\/+$/, '');
}

interface LayoutRefs {
  listEl: HTMLElement;
  statusEl: HTMLElement;
}

function buildLayout(el: HTMLElement): LayoutRefs {
  ensureHostLayout(el);
  el.replaceChildren();
  el.style.display = 'flex';
  el.style.flexDirection = 'column';
  el.style.padding = '0.75rem';
  el.style.gap = '0.5rem';
  el.style.overflow = 'auto';
  el.style.boxSizing = 'border-box';
  el.style.color = '#f8fafc';
  el.style.fontFamily =
    '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  el.style.background = '#111827';

  const listEl = document.createElement('div');
  listEl.dataset.calendarField = 'list';
  listEl.style.display = 'flex';
  listEl.style.flexDirection = 'column';
  listEl.style.gap = '0.5rem';

  const statusEl = document.createElement('div');
  statusEl.dataset.calendarField = 'status';
  statusEl.style.fontSize = '0.75rem';
  statusEl.style.color = '#71717a';
  statusEl.style.padding = '0.25rem 0';

  el.append(listEl, statusEl);
  return { listEl, statusEl };
}

function formatTimeRange(start: string, end: string | null): string {
  const startDate = new Date(start);
  const endDate = end ? new Date(end) : null;
  const fmt = (d: Date): string => {
    const h = d.getHours();
    const m = d.getMinutes();
    const ampm = h >= 12 ? 'pm' : 'am';
    const hour12 = ((h + 11) % 12) + 1;
    const mm = m < 10 ? `0${m}` : String(m);
    return `${hour12}:${mm} ${ampm}`;
  };
  if (!endDate) return fmt(startDate);
  return `${fmt(startDate)} – ${fmt(endDate)}`;
}

function buildEventRow(event: CalendarEventData): HTMLElement {
  const row = document.createElement('div');
  row.dataset.calendarField = 'event';
  row.dataset.calendarEventUid = event.uid;
  row.style.display = 'flex';
  row.style.gap = '0.75rem';
  row.style.padding = '0.5rem 0.25rem';
  row.style.borderBottom = '1px solid rgba(255,255,255,0.06)';
  row.style.alignItems = 'center';

  const start = new Date(event.start);
  const day = String(start.getDate());
  const month = MONTH_SHORT[start.getMonth()] ?? '';

  const pill = document.createElement('div');
  pill.dataset.calendarField = 'date-pill';
  pill.style.display = 'flex';
  pill.style.flexDirection = 'column';
  pill.style.alignItems = 'center';
  pill.style.justifyContent = 'center';
  pill.style.minWidth = '48px';
  pill.style.padding = '0.35rem 0.5rem';
  pill.style.borderRadius = '0.5rem';
  pill.style.background = '#1f2937';
  pill.style.color = '#f8fafc';

  const dayEl = document.createElement('div');
  dayEl.style.fontSize = '1.25rem';
  dayEl.style.fontWeight = '700';
  dayEl.style.lineHeight = '1';
  dayEl.textContent = day;

  const monthEl = document.createElement('div');
  monthEl.style.fontSize = '0.65rem';
  monthEl.style.letterSpacing = '0.08em';
  monthEl.style.color = '#9ca3af';
  monthEl.textContent = month;

  pill.append(dayEl, monthEl);

  const text = document.createElement('div');
  text.style.display = 'flex';
  text.style.flexDirection = 'column';
  text.style.minWidth = '0';
  text.style.flex = '1';

  const title = document.createElement('div');
  title.dataset.calendarField = 'event-title';
  title.style.fontSize = '0.95rem';
  title.style.fontWeight = '600';
  title.style.color = '#f8fafc';
  title.style.overflow = 'hidden';
  title.style.textOverflow = 'ellipsis';
  title.style.whiteSpace = 'nowrap';
  title.textContent = event.summary || '(untitled event)';

  const time = document.createElement('div');
  time.dataset.calendarField = 'event-time';
  time.style.fontSize = '0.75rem';
  time.style.color = '#9ca3af';
  time.textContent = formatTimeRange(event.start, event.end);

  text.append(title, time);
  row.append(pill, text);
  return row;
}

function renderList(refs: LayoutRefs, data: CalendarFeedData): void {
  if (!data.events.length) {
    refs.listEl.replaceChildren();
    refs.statusEl.textContent = 'No upcoming events';
    return;
  }
  const rows = data.events.map(buildEventRow);
  refs.listEl.replaceChildren(...rows);
  const stamp = new Date(data.fetchedAt).toLocaleTimeString();
  refs.statusEl.textContent = `${data.events.length} upcoming · ${stamp}`;
}

export function applyCalendarWidget(
  el: HTMLElement,
  config: CalendarWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];
  const needsBuild =
    currentKey !== nextKey ||
    !el.querySelector('[data-calendar-field="list"]');
  if (needsBuild) {
    buildLayout(el);
    el.dataset[STORED_KEY] = nextKey;
  }

  const listEl = el.querySelector<HTMLElement>('[data-calendar-field="list"]');
  const statusEl = el.querySelector<HTMLElement>(
    '[data-calendar-field="status"]',
  );
  if (!listEl || !statusEl) return;
  const refs: LayoutRefs = { listEl, statusEl };

  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    listEl.replaceChildren();
    statusEl.textContent = 'Sign in required';
    return;
  }

  if (!needsBuild) return;

  let aborted = false;
  const controller = new AbortController();

  const fetchOnce = async (): Promise<void> => {
    const params = new URLSearchParams({
      url: config.icalUrl,
      count: String(Math.max(1, Math.min(20, config.upcomingCount))),
    });
    const url = `${baseUrl(opts)}/widgets/data/calendar?${params.toString()}`;
    try {
      const res = await fetch(url, {
        headers: auth,
        signal: controller.signal,
      });
      if (!res.ok) {
        statusEl.textContent = `Error ${res.status}`;
        listEl.replaceChildren();
        return;
      }
      const body = (await res.json()) as { data?: CalendarFeedData } | CalendarFeedData;
      const data = 'data' in body && body.data ? body.data : (body as CalendarFeedData);
      if (aborted) return;
      renderList(refs, data);
    } catch (err: unknown) {
      if ((err as { name?: string }).name === 'AbortError') return;
      statusEl.textContent = 'Offline';
      listEl.replaceChildren();
    }
  };

  void fetchOnce();
  const pollHandle = window.setInterval(() => {
    void fetchOnce();
  }, POLL_MS);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    window.clearInterval(pollHandle);
  });
}
