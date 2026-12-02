import type { FxRateData, FxWidgetConfig } from '@vewport/shared-types';
import type { RenderOptions } from '../../types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';

const STORED_KEY = 'widgetFxKey';

function baseUrl(opts: RenderOptions): string {
  const raw = opts.widgetsApiBaseUrl ?? '/v1';
  return raw.replace(/\/+$/, '');
}

/** A rate around or above 100 (e.g. JPY) reads better with 2 decimals. */
function formatRate(rate: number): string {
  return rate >= 100 ? rate.toFixed(2) : rate.toFixed(4);
}

function buildLayout(
  el: HTMLElement,
  config: FxWidgetConfig,
): {
  rateEl: HTMLElement;
  pairLabelEl: HTMLElement;
  detailEl: HTMLElement;
  statusEl: HTMLElement;
} {
  ensureHostLayout(el);
  el.style.flexDirection = 'column';
  el.style.gap = '4px';
  if (config.color) el.style.color = config.color;

  const base = config.baseCurrency.toUpperCase();
  const quote = config.quoteCurrency.toUpperCase();

  const pairLabelEl = document.createElement('div');
  pairLabelEl.dataset.fxField = 'pair';
  pairLabelEl.style.fontSize = '14px';
  pairLabelEl.style.opacity = '0.7';
  pairLabelEl.style.letterSpacing = '0.08em';
  pairLabelEl.style.textTransform = 'uppercase';
  pairLabelEl.textContent = config.label?.trim()
    ? config.label
    : `${base} → ${quote}`;

  const rateEl = document.createElement('div');
  rateEl.dataset.fxField = 'rate';
  rateEl.style.fontSize = '56px';
  rateEl.style.fontWeight = '700';
  rateEl.style.lineHeight = '1';
  rateEl.textContent = '—';

  const detailEl = document.createElement('div');
  detailEl.dataset.fxField = 'detail';
  detailEl.style.fontSize = '16px';
  detailEl.style.opacity = '0.85';

  const statusEl = document.createElement('div');
  statusEl.dataset.fxField = 'status';
  statusEl.style.fontSize = '12px';
  statusEl.style.opacity = '0.5';

  el.replaceChildren(pairLabelEl, rateEl, detailEl, statusEl);
  return { rateEl, pairLabelEl, detailEl, statusEl };
}

/**
 * FX / exchange-rate widget. Polls the API's `/widgets/data/fx` proxy
 * (which caches a free exchange-rate provider per pair) and renders the
 * current rate. Mirrors the weather widget: build once, reconcile in
 * place on config change, poll on an interval, clean up on dispose.
 */
export function applyFxWidget(
  el: HTMLElement,
  config: FxWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];

  const needsBuild =
    currentKey !== nextKey || !el.querySelector('[data-fx-field="rate"]');
  if (needsBuild) {
    buildLayout(el, config);
    el.dataset[STORED_KEY] = nextKey;
  }

  const rateEl = el.querySelector<HTMLElement>('[data-fx-field="rate"]');
  const detailEl = el.querySelector<HTMLElement>('[data-fx-field="detail"]');
  const statusEl = el.querySelector<HTMLElement>('[data-fx-field="status"]');
  if (!rateEl || !detailEl || !statusEl) return;

  const base = config.baseCurrency.toUpperCase();
  const quote = config.quoteCurrency.toUpperCase();

  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    rateEl.textContent = '—';
    detailEl.textContent = '';
    statusEl.textContent = 'Sign in required';
    return;
  }

  // Only the fresh-build pass starts a fetch + interval; a reconcile
  // pass that did not rebuild keeps the existing poll running.
  if (!needsBuild) return;

  let aborted = false;
  const controller = new AbortController();

  const fetchOnce = async (): Promise<void> => {
    const params = new URLSearchParams({ base, quote });
    const url = `${baseUrl(opts)}/widgets/data/fx?${params.toString()}`;
    try {
      const res = await fetch(url, {
        headers: auth,
        signal: controller.signal,
      });
      if (!res.ok) {
        statusEl.textContent = `Error ${res.status}`;
        return;
      }
      const body = (await res.json()) as { data?: FxRateData } | FxRateData;
      const data =
        'data' in body && body.data ? body.data : (body as FxRateData);
      if (aborted) return;
      rateEl.textContent = formatRate(data.rate);
      detailEl.textContent = `1 ${data.base} = ${formatRate(data.rate)} ${data.quote}`;
      const stamp = new Date(data.observedAt).toLocaleDateString();
      statusEl.textContent = `As of ${stamp}`;
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      statusEl.textContent = 'Offline';
    }
  };

  void fetchOnce();
  const refreshMs = config.refreshMs ?? 3_600_000;
  const handle = window.setInterval(() => {
    void fetchOnce();
  }, refreshMs);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    window.clearInterval(handle);
  });
}
