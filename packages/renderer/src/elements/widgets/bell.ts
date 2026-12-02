import type { BellCountdownWidgetConfig } from '@vewport/shared-types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';

/**
 * Bell-countdown widget. Counts down to the next bell on an inline daily
 * schedule (school periods / gym blocks), showing the current period and a
 * live MM:SS (or H:MM:SS) count-down. Once the last bell has passed it rolls
 * over to tomorrow's first bell, so the board always shows a live countdown.
 *
 * The schedule resolver is a pure function ({@link computeBellState}) so it is
 * unit-tested directly with an explicit clock.
 */
const STORED_KEY = 'widgetBellKey';
const DEFAULT_TEXT = '#f8fafc';
const DEFAULT_ACCENT = '#6366f1';
const MUTED = '#94a3b8';
const FONT =
  '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const DAY_MS = 86_400_000;

export interface BellBoundary {
  ms: number;
  label: string;
}

export interface BellState {
  currentLabel: string | null;
  nextLabel: string;
  nextMs: number;
}

/**
 * Resolve the current period + the next bell from the day's boundaries and the
 * current epoch ms. When every boundary is already past, roll over: the next
 * bell is the first boundary tomorrow and the current period is the last one of
 * today. Returns null when there are no boundaries. Exported for unit tests.
 */
export function computeBellState(
  boundaries: BellBoundary[],
  now: number,
): BellState | null {
  const sorted = [...boundaries]
    .filter((b) => Number.isFinite(b.ms))
    .sort((a, b) => a.ms - b.ms);
  if (sorted.length === 0) return null;

  const futureIdx = sorted.findIndex((b) => b.ms > now);
  if (futureIdx >= 0) {
    const next = sorted[futureIdx]!;
    const current = futureIdx > 0 ? sorted[futureIdx - 1]! : null;
    return {
      currentLabel: current?.label ?? null,
      nextLabel: next.label,
      nextMs: next.ms,
    };
  }
  // All past today → tomorrow's first bell; current = last bell of today.
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  return { currentLabel: last.label, nextLabel: first.label, nextMs: first.ms + DAY_MS };
}

function parseTimeToday(cell: string): number {
  const t = cell.trim();
  if (/^\d{1,2}:\d{2}$/.test(t)) {
    const [h, m] = t.split(':').map((x) => Number(x));
    const d = new Date();
    d.setHours(h ?? 0, m ?? 0, 0, 0);
    return d.getTime();
  }
  const ts = Date.parse(t);
  return Number.isFinite(ts) ? ts : NaN;
}

export function parseSchedule(
  csv: string,
  hasHeader: boolean,
): BellBoundary[] {
  const rows = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(',').map((cell) => cell.trim()));
  const start = hasHeader ? 1 : 0;
  const out: BellBoundary[] = [];
  for (let i = start; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    const ms = parseTimeToday(row[0] ?? '');
    if (!Number.isFinite(ms)) continue;
    out.push({ ms, label: (row[1] ?? '').trim() });
  }
  return out;
}

function formatCountdown(deltaMs: number): string {
  const total = Math.max(0, Math.floor(deltaMs / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

interface LayoutRefs {
  currentEl: HTMLElement;
  valueEl: HTMLElement;
  nextEl: HTMLElement;
}

function buildLayout(
  el: HTMLElement,
  config: BellCountdownWidgetConfig,
): LayoutRefs {
  ensureHostLayout(el);
  el.style.flexDirection = 'column';
  el.style.gap = '0.4rem';
  el.style.color = config.textColor ?? DEFAULT_TEXT;
  el.style.fontFamily = FONT;

  const children: HTMLElement[] = [];
  if (config.title) {
    const title = document.createElement('div');
    title.dataset.bellField = 'title';
    title.textContent = config.title;
    title.style.cssText = `font-size:0.85rem;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:${MUTED};`;
    children.push(title);
  }

  const currentEl = document.createElement('div');
  currentEl.dataset.bellField = 'current';
  currentEl.style.cssText = `font-size:1.1rem;color:${MUTED};`;

  const valueEl = document.createElement('div');
  valueEl.dataset.bellField = 'value';
  valueEl.style.cssText = `font-size:3.5rem;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;color:${config.accentColor ?? DEFAULT_ACCENT};`;

  const nextEl = document.createElement('div');
  nextEl.dataset.bellField = 'next';
  nextEl.style.cssText = `font-size:1.1rem;color:${MUTED};`;

  children.push(currentEl, valueEl, nextEl);
  el.replaceChildren(...children);
  return { currentEl, valueEl, nextEl };
}

export function applyBellWidget(
  el: HTMLElement,
  config: BellCountdownWidgetConfig,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  const nextKey = shallowConfigKey(config);
  const needsBuild =
    el.dataset[STORED_KEY] !== nextKey ||
    !el.querySelector('[data-bell-field="value"]');
  if (needsBuild) {
    buildLayout(el, config);
    el.dataset[STORED_KEY] = nextKey;
  }

  const valueEl = el.querySelector<HTMLElement>('[data-bell-field="value"]');
  const currentEl = el.querySelector<HTMLElement>('[data-bell-field="current"]');
  const nextEl = el.querySelector<HTMLElement>('[data-bell-field="next"]');
  if (!valueEl || !currentEl || !nextEl) return;

  const boundaries = parseSchedule(config.schedule ?? '', config.hasHeader ?? true);
  const nowPrefix = config.nowPrefix ?? 'Now';
  const untilPrefix = config.untilPrefix ?? 'until';

  const render = (): void => {
    const state = computeBellState(boundaries, Date.now());
    if (!state) {
      currentEl.style.display = 'none';
      valueEl.textContent = '—';
      nextEl.textContent = 'No schedule';
      return;
    }
    if (state.currentLabel) {
      currentEl.style.display = 'block';
      currentEl.textContent = `${nowPrefix}: ${state.currentLabel}`;
    } else {
      currentEl.style.display = 'none';
    }
    valueEl.textContent = formatCountdown(state.nextMs - Date.now());
    nextEl.textContent = `${untilPrefix} ${state.nextLabel}`;
  };
  render();

  if (!needsBuild) return;

  const handle = window.setInterval(render, 1000);
  setCleanup(cleanups, el, () => window.clearInterval(handle));
}
