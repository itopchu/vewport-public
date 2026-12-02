import type {
  SocialCardData,
  SocialWidgetConfig,
} from '@vewport/shared-types';
import type { RenderOptions } from '../../types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';

const STORED_KEY = 'widgetSocialKey';
const POLL_MS = 15 * 60 * 1000;

function baseUrl(opts: RenderOptions): string {
  const raw = opts.widgetsApiBaseUrl ?? '/v1';
  return raw.replace(/\/+$/, '');
}

interface LayoutRefs {
  imageEl: HTMLImageElement;
  titleEl: HTMLElement;
  descriptionEl: HTMLElement;
  siteEl: HTMLElement;
  statusEl: HTMLElement;
  root: HTMLElement;
}

function buildLayout(
  el: HTMLElement,
  config: SocialWidgetConfig,
): LayoutRefs {
  ensureHostLayout(el);
  el.replaceChildren();
  el.style.padding = '0';
  el.style.color = '#f8fafc';
  el.style.fontFamily =
    '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  const compact = config.style === 'compact';

  const root = document.createElement('div');
  root.dataset.socialField = 'card';
  root.style.display = 'flex';
  root.style.flexDirection = compact ? 'row' : 'column';
  root.style.alignItems = 'stretch';
  root.style.background = '#18181b';
  root.style.border = '1px solid #27272a';
  root.style.borderRadius = '0.75rem';
  root.style.overflow = 'hidden';
  root.style.height = '100%';
  root.style.width = '100%';
  root.style.boxSizing = 'border-box';

  const imageEl = document.createElement('img');
  imageEl.dataset.socialField = 'image';
  imageEl.alt = '';
  imageEl.style.display = 'none';
  imageEl.style.objectFit = 'cover';
  if (compact) {
    imageEl.style.width = '96px';
    imageEl.style.height = '96px';
    imageEl.style.flex = '0 0 96px';
  } else {
    imageEl.style.width = '100%';
    imageEl.style.aspectRatio = '16 / 9';
  }

  const textWrap = document.createElement('div');
  textWrap.style.display = 'flex';
  textWrap.style.flexDirection = 'column';
  textWrap.style.gap = '0.35rem';
  textWrap.style.padding = compact ? '0.75rem 1rem' : '1rem 1.25rem';
  textWrap.style.flex = '1';
  textWrap.style.minWidth = '0';

  const titleEl = document.createElement('div');
  titleEl.dataset.socialField = 'title';
  titleEl.style.fontSize = '1.25rem';
  titleEl.style.fontWeight = '600';
  titleEl.style.lineHeight = '1.25';
  titleEl.style.color = '#fafafa';
  titleEl.style.overflow = 'hidden';
  titleEl.style.textOverflow = 'ellipsis';

  const descriptionEl = document.createElement('div');
  descriptionEl.dataset.socialField = 'description';
  descriptionEl.style.fontSize = '0.875rem';
  descriptionEl.style.color = '#a1a1aa';
  descriptionEl.style.display = '-webkit-box';
  descriptionEl.style.setProperty('-webkit-line-clamp', '3');
  descriptionEl.style.setProperty('-webkit-box-orient', 'vertical');
  descriptionEl.style.overflow = 'hidden';
  descriptionEl.style.lineHeight = '1.4';

  const siteEl = document.createElement('div');
  siteEl.dataset.socialField = 'site';
  siteEl.style.fontSize = '0.75rem';
  siteEl.style.color = '#71717a';
  siteEl.style.marginTop = 'auto';
  siteEl.style.textTransform = 'uppercase';
  siteEl.style.letterSpacing = '0.08em';

  const statusEl = document.createElement('div');
  statusEl.dataset.socialField = 'status';
  statusEl.style.padding = '0.75rem';
  statusEl.style.fontSize = '0.875rem';
  statusEl.style.color = '#a1a1aa';
  statusEl.style.display = 'none';
  statusEl.style.alignSelf = 'center';
  statusEl.style.textAlign = 'center';

  textWrap.append(titleEl, descriptionEl, siteEl);
  root.append(imageEl, textWrap, statusEl);
  el.appendChild(root);

  return { imageEl, titleEl, descriptionEl, siteEl, statusEl, root };
}

function showStatus(refs: LayoutRefs, message: string, tooltip?: string): void {
  refs.imageEl.style.display = 'none';
  refs.titleEl.textContent = '';
  refs.descriptionEl.textContent = '';
  refs.siteEl.textContent = '';
  refs.statusEl.style.display = 'block';
  refs.statusEl.textContent = message;
  if (tooltip) refs.statusEl.title = tooltip;
  else refs.statusEl.removeAttribute('title');
}

function renderCard(refs: LayoutRefs, data: SocialCardData): void {
  refs.statusEl.style.display = 'none';
  if (data.imageUrl) {
    refs.imageEl.src = data.imageUrl;
    refs.imageEl.style.display = 'block';
  } else {
    refs.imageEl.removeAttribute('src');
    refs.imageEl.style.display = 'none';
  }
  refs.titleEl.textContent = data.title ?? data.url;
  refs.descriptionEl.textContent = data.description ?? '';
  refs.siteEl.textContent = data.siteName ?? new URL(data.url).hostname;
}

export function applySocialWidget(
  el: HTMLElement,
  config: SocialWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];
  const needsBuild =
    currentKey !== nextKey ||
    !el.querySelector('[data-social-field="card"]');
  if (needsBuild) {
    buildLayout(el, config);
    el.dataset[STORED_KEY] = nextKey;
  }

  const root = el.querySelector<HTMLElement>('[data-social-field="card"]');
  const imageEl = el.querySelector<HTMLImageElement>('[data-social-field="image"]');
  const titleEl = el.querySelector<HTMLElement>('[data-social-field="title"]');
  const descriptionEl = el.querySelector<HTMLElement>(
    '[data-social-field="description"]',
  );
  const siteEl = el.querySelector<HTMLElement>('[data-social-field="site"]');
  const statusEl = el.querySelector<HTMLElement>('[data-social-field="status"]');
  if (!root || !imageEl || !titleEl || !descriptionEl || !siteEl || !statusEl) return;
  const refs: LayoutRefs = { root, imageEl, titleEl, descriptionEl, siteEl, statusEl };

  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    showStatus(refs, 'Sign in required');
    return;
  }

  if (!needsBuild) return;

  let aborted = false;
  const controller = new AbortController();

  const fetchOnce = async (): Promise<void> => {
    const params = new URLSearchParams({ url: config.url });
    const url = `${baseUrl(opts)}/widgets/data/social?${params.toString()}`;
    try {
      const res = await fetch(url, {
        headers: auth,
        signal: controller.signal,
      });
      if (!res.ok) {
        showStatus(refs, 'Could not load social card', `HTTP ${res.status}`);
        return;
      }
      const body = (await res.json()) as { data?: SocialCardData } | SocialCardData;
      const data = 'data' in body && body.data ? body.data : (body as SocialCardData);
      if (aborted) return;
      renderCard(refs, data);
    } catch (err: unknown) {
      if ((err as { name?: string }).name === 'AbortError') return;
      const message = err instanceof Error ? err.message : String(err);
      showStatus(refs, 'Could not load social card', message);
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
