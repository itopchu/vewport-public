import type { HtmlWidgetConfig } from '@vewport/shared-types';
import { shallowConfigKey } from './common';

const STORED_KEY = 'widgetHtmlKey';

export function applyHtmlWidget(el: HTMLElement, config: HtmlWidgetConfig): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];
  if (currentKey === nextKey) return;

  el.style.padding = '0';
  el.style.display = 'block';
  el.style.background = 'transparent';

  const iframe = document.createElement('iframe');
  iframe.dataset.htmlFrame = '1';
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.style.border = '0';
  iframe.style.display = 'block';
  iframe.setAttribute(
    'sandbox',
    config.allowScripts ? 'allow-scripts' : '',
  );
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.srcdoc = config.html ?? '';

  el.replaceChildren(iframe);
  el.dataset[STORED_KEY] = nextKey;
}
