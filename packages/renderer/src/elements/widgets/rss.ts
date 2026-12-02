import type {
  RssFeedData,
  RssItem,
  RssWidgetConfig,
} from '@vewport/shared-types';
import type { RenderOptions } from '../../types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';

const STORED_KEY = 'widgetRssKey';

function baseUrl(opts: RenderOptions): string {
  const raw = opts.widgetsApiBaseUrl ?? '/v1';
  return raw.replace(/\/+$/, '');
}

function buildLayout(el: HTMLElement, config: RssWidgetConfig): {
  titleEl: HTMLElement;
  itemEl: HTMLElement;
  statusEl: HTMLElement;
} {
  ensureHostLayout(el);
  el.style.flexDirection = 'column';
  el.style.alignItems = 'stretch';
  el.style.justifyContent = 'space-between';
  el.style.padding = '24px';
  el.style.textAlign = 'left';
  if (config.color) el.style.color = config.color;

  const titleEl = document.createElement('div');
  titleEl.dataset.rssField = 'feedTitle';
  titleEl.style.fontSize = '14px';
  titleEl.style.opacity = '0.6';
  titleEl.style.letterSpacing = '0.08em';
  titleEl.style.textTransform = 'uppercase';

  const itemEl = document.createElement('div');
  itemEl.dataset.rssField = 'item';
  itemEl.style.display = 'flex';
  itemEl.style.flexDirection = 'column';
  itemEl.style.gap = '8px';
  itemEl.style.flex = '1';
  itemEl.style.justifyContent = 'center';
  itemEl.style.transition = 'opacity 200ms ease';

  const statusEl = document.createElement('div');
  statusEl.dataset.rssField = 'status';
  statusEl.style.fontSize = '12px';
  statusEl.style.opacity = '0.5';

  el.replaceChildren(titleEl, itemEl, statusEl);
  return { titleEl, itemEl, statusEl };
}

function renderItem(itemEl: HTMLElement, item: RssItem): void {
  const headline = document.createElement('div');
  headline.style.fontSize = '28px';
  headline.style.fontWeight = '600';
  headline.style.lineHeight = '1.2';
  headline.textContent = item.title;

  const snippet = document.createElement('div');
  snippet.style.fontSize = '16px';
  snippet.style.opacity = '0.75';
  snippet.style.lineHeight = '1.4';
  snippet.textContent = item.snippet;

  itemEl.replaceChildren(headline, snippet);
  // Brief fade cue via CSS transition — no rAF required; the style change
  // pair flushes on the next browser frame naturally.
  itemEl.style.opacity = '0';
  itemEl.style.opacity = '1';
}

export function applyRssWidget(
  el: HTMLElement,
  config: RssWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];

  const needsBuild =
    currentKey !== nextKey || !el.querySelector('[data-rss-field="item"]');
  if (needsBuild) {
    buildLayout(el, config);
    el.dataset[STORED_KEY] = nextKey;
  }

  const titleEl = el.querySelector<HTMLElement>('[data-rss-field="feedTitle"]');
  const itemEl = el.querySelector<HTMLElement>('[data-rss-field="item"]');
  const statusEl = el.querySelector<HTMLElement>('[data-rss-field="status"]');
  if (!titleEl || !itemEl || !statusEl) return;

  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    titleEl.textContent = '';
    itemEl.textContent = '';
    statusEl.textContent = 'Sign in required';
    return;
  }

  if (!needsBuild) return;

  let aborted = false;
  const controller = new AbortController();
  let items: RssItem[] = [];
  let rotationIndex = 0;
  let rotationHandle: number | null = null;

  const cycleItem = (): void => {
    if (aborted || items.length === 0) return;
    const next = items[rotationIndex % items.length];
    if (next) renderItem(itemEl, next);
    rotationIndex += 1;
  };

  const fetchOnce = async (): Promise<void> => {
    const params = new URLSearchParams({ url: config.feedUrl });
    const url = `${baseUrl(opts)}/widgets/data/rss?${params.toString()}`;
    try {
      const res = await fetch(url, {
        headers: auth,
        signal: controller.signal,
      });
      if (!res.ok) {
        statusEl.textContent = `Error ${res.status}`;
        return;
      }
      const body = (await res.json()) as { data?: RssFeedData } | RssFeedData;
      const data =
        'data' in body && body.data ? body.data : (body as RssFeedData);
      if (aborted) return;
      titleEl.textContent = data.feedTitle;
      items = (data.items ?? []).slice(0, Math.max(1, config.maxItems));
      rotationIndex = 0;
      statusEl.textContent = `${items.length} items · updated ${new Date(
        data.fetchedAt,
      ).toLocaleTimeString()}`;
      cycleItem();
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      statusEl.textContent = 'Offline';
    }
  };

  void fetchOnce();
  rotationHandle = window.setInterval(
    cycleItem,
    Math.max(1500, config.itemRotationMs),
  );
  const refreshHandle = window.setInterval(() => {
    void fetchOnce();
  }, config.refreshMs ?? 900_000);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    if (rotationHandle !== null) window.clearInterval(rotationHandle);
    window.clearInterval(refreshHandle);
  });
}
