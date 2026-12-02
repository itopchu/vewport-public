import type { ClockWidgetConfig } from '@vewport/shared-types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';

const STORED_KEY = 'widgetClockKey';

function resolveTimezone(tz: string): string | undefined {
  if (!tz || tz === 'local') return undefined;
  return tz;
}

function formatNow(config: ClockWidgetConfig): { time: string; date: string } {
  const timezone = resolveTimezone(config.timezone);
  const timeOpts: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    hour12: config.timeFormat === '12h',
  };
  if (config.showSeconds) timeOpts.second = '2-digit';
  if (timezone) timeOpts.timeZone = timezone;
  const time = new Intl.DateTimeFormat(undefined, timeOpts).format(new Date());

  let date = '';
  if (config.showDate) {
    const dateOpts: Intl.DateTimeFormatOptions = {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    };
    if (timezone) dateOpts.timeZone = timezone;
    date = new Intl.DateTimeFormat(undefined, dateOpts).format(new Date());
  }
  return { time, date };
}

function buildLayout(el: HTMLElement, config: ClockWidgetConfig): {
  timeEl: HTMLElement;
  dateEl: HTMLElement;
} {
  ensureHostLayout(el);
  el.style.flexDirection = 'column';
  el.style.gap = '4px';
  if (config.color) el.style.color = config.color;
  if (config.fontFamily) el.style.fontFamily = config.fontFamily;

  const timeEl = document.createElement('div');
  timeEl.dataset.clockField = 'time';
  timeEl.style.fontSize = '48px';
  timeEl.style.fontWeight = '600';
  timeEl.style.lineHeight = '1.1';
  timeEl.style.letterSpacing = '0.02em';

  const dateEl = document.createElement('div');
  dateEl.dataset.clockField = 'date';
  dateEl.style.fontSize = '16px';
  dateEl.style.opacity = '0.75';
  dateEl.style.display = config.showDate ? 'block' : 'none';

  el.replaceChildren(timeEl, dateEl);
  return { timeEl, dateEl };
}

export function applyClockWidget(
  el: HTMLElement,
  config: ClockWidgetConfig,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];

  let timeEl = el.querySelector<HTMLElement>('[data-clock-field="time"]');
  let dateEl = el.querySelector<HTMLElement>('[data-clock-field="date"]');

  if (!timeEl || !dateEl || currentKey !== nextKey) {
    const built = buildLayout(el, config);
    timeEl = built.timeEl;
    dateEl = built.dateEl;
    el.dataset[STORED_KEY] = nextKey;
  }

  const render = (): void => {
    const { time, date } = formatNow(config);
    if (timeEl) timeEl.textContent = time;
    if (dateEl) dateEl.textContent = date;
  };
  render();

  if (currentKey === nextKey) return;

  const handle = window.setInterval(render, 1000);
  setCleanup(cleanups, el, () => {
    window.clearInterval(handle);
  });
}
