import type { CountdownWidgetConfig } from '@vewport/shared-types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';

const STORED_KEY = 'widgetCountdownKey';

interface Parts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

function computeParts(targetMs: number): Parts | null {
  const deltaMs = targetMs - Date.now();
  if (deltaMs <= 0) return null;
  const totalSeconds = Math.floor(deltaMs / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return { days, hours, minutes, seconds };
}

function formatParts(parts: Parts, config: CountdownWidgetConfig): string {
  const chunks: string[] = [];
  if (config.showDays) chunks.push(`${parts.days}d`);
  if (config.showHours) chunks.push(`${String(parts.hours).padStart(2, '0')}h`);
  if (config.showMinutes) chunks.push(`${String(parts.minutes).padStart(2, '0')}m`);
  if (config.showSeconds) chunks.push(`${String(parts.seconds).padStart(2, '0')}s`);
  return chunks.join(' ');
}

function buildLayout(el: HTMLElement, config: CountdownWidgetConfig): {
  labelEl: HTMLElement;
  valueEl: HTMLElement;
} {
  ensureHostLayout(el);
  el.style.flexDirection = 'column';
  el.style.gap = '6px';
  if (config.color) el.style.color = config.color;

  const labelEl = document.createElement('div');
  labelEl.dataset.countdownField = 'label';
  labelEl.style.fontSize = '14px';
  labelEl.style.opacity = '0.7';
  labelEl.style.letterSpacing = '0.08em';
  labelEl.style.textTransform = 'uppercase';
  labelEl.textContent = config.label ?? '';
  labelEl.style.display = config.label ? 'block' : 'none';

  const valueEl = document.createElement('div');
  valueEl.dataset.countdownField = 'value';
  valueEl.style.fontSize = '56px';
  valueEl.style.fontWeight = '700';
  valueEl.style.fontVariantNumeric = 'tabular-nums';
  valueEl.style.lineHeight = '1';

  el.replaceChildren(labelEl, valueEl);
  return { labelEl, valueEl };
}

export function applyCountdownWidget(
  el: HTMLElement,
  config: CountdownWidgetConfig,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];

  const needsBuild = currentKey !== nextKey;
  if (needsBuild) {
    buildLayout(el, config);
    el.dataset[STORED_KEY] = nextKey;
  }

  const valueEl = el.querySelector<HTMLElement>('[data-countdown-field="value"]');
  if (!valueEl) return;

  const targetMs = new Date(config.targetDate).getTime();
  let intervalHandle: number | null = null;

  const render = (): void => {
    const parts = computeParts(targetMs);
    if (!parts) {
      valueEl.textContent = config.expiredMessage;
      valueEl.dataset.expired = '1';
      if (intervalHandle !== null) {
        window.clearInterval(intervalHandle);
        intervalHandle = null;
      }
      return;
    }
    valueEl.dataset.expired = '0';
    valueEl.textContent = formatParts(parts, config);
  };
  render();

  if (!needsBuild) return;

  if (valueEl.dataset.expired !== '1') {
    intervalHandle = window.setInterval(render, 1000);
  }
  setCleanup(cleanups, el, () => {
    if (intervalHandle !== null) window.clearInterval(intervalHandle);
  });
}
