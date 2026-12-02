import type {
  WeatherData,
  WeatherWidgetConfig,
} from '@vewport/shared-types';
import type { RenderOptions } from '../../types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';

const STORED_KEY = 'widgetWeatherKey';

function baseUrl(opts: RenderOptions): string {
  const raw = opts.widgetsApiBaseUrl ?? '/v1';
  return raw.replace(/\/+$/, '');
}

function buildLayout(el: HTMLElement, config: WeatherWidgetConfig): {
  tempEl: HTMLElement;
  labelEl: HTMLElement;
  locationEl: HTMLElement;
  statusEl: HTMLElement;
} {
  ensureHostLayout(el);
  el.style.flexDirection = 'column';
  el.style.gap = '4px';
  if (config.color) el.style.color = config.color;

  const locationEl = document.createElement('div');
  locationEl.dataset.weatherField = 'location';
  locationEl.style.fontSize = '14px';
  locationEl.style.opacity = '0.7';
  locationEl.style.letterSpacing = '0.08em';
  locationEl.style.textTransform = 'uppercase';
  locationEl.textContent = config.locationLabel;

  const tempEl = document.createElement('div');
  tempEl.dataset.weatherField = 'temp';
  tempEl.style.fontSize = '56px';
  tempEl.style.fontWeight = '700';
  tempEl.style.lineHeight = '1';
  tempEl.textContent = '—';

  const labelEl = document.createElement('div');
  labelEl.dataset.weatherField = 'label';
  labelEl.style.fontSize = '16px';
  labelEl.style.opacity = '0.85';

  const statusEl = document.createElement('div');
  statusEl.dataset.weatherField = 'status';
  statusEl.style.fontSize = '12px';
  statusEl.style.opacity = '0.5';

  el.replaceChildren(locationEl, tempEl, labelEl, statusEl);
  return { tempEl, labelEl, locationEl, statusEl };
}

export function applyWeatherWidget(
  el: HTMLElement,
  config: WeatherWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];

  const needsBuild =
    currentKey !== nextKey ||
    !el.querySelector('[data-weather-field="temp"]');
  if (needsBuild) {
    buildLayout(el, config);
    el.dataset[STORED_KEY] = nextKey;
  }

  const tempEl = el.querySelector<HTMLElement>('[data-weather-field="temp"]');
  const labelEl = el.querySelector<HTMLElement>('[data-weather-field="label"]');
  const statusEl = el.querySelector<HTMLElement>('[data-weather-field="status"]');
  const locationEl = el.querySelector<HTMLElement>('[data-weather-field="location"]');
  if (!tempEl || !labelEl || !statusEl || !locationEl) return;

  locationEl.textContent = config.locationLabel;

  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    tempEl.textContent = '—';
    labelEl.textContent = '';
    statusEl.textContent = 'Sign in required';
    return;
  }

  let aborted = false;
  const controller = new AbortController();

  const fetchOnce = async (): Promise<void> => {
    const params = new URLSearchParams({
      latitude: String(config.latitude),
      longitude: String(config.longitude),
      units: config.units,
    });
    const url = `${baseUrl(opts)}/widgets/data/weather?${params.toString()}`;
    try {
      const res = await fetch(url, {
        headers: auth,
        signal: controller.signal,
      });
      if (!res.ok) {
        statusEl.textContent = `Error ${res.status}`;
        return;
      }
      const body = (await res.json()) as { data?: WeatherData } | WeatherData;
      const data =
        'data' in body && body.data ? body.data : (body as WeatherData);
      if (aborted) return;
      const unit = config.units === 'imperial' ? '°F' : '°C';
      tempEl.textContent = `${Math.round(data.temperature)}${unit}`;
      labelEl.textContent = data.weatherLabel;
      const stamp = new Date(data.observedAt).toLocaleTimeString();
      statusEl.textContent = `Updated ${stamp}`;
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      statusEl.textContent = 'Offline';
    }
  };

  if (!needsBuild) return;

  void fetchOnce();
  const refreshMs = config.refreshMs ?? 600_000;
  const handle = window.setInterval(() => {
    void fetchOnce();
  }, refreshMs);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    window.clearInterval(handle);
  });
}
