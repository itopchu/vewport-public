import { applyBox, resolveBox } from '../box';
import type { FabricObjectBase, RenderOptions } from '../types';

const warned = new Set<string>();

/**
 * Placeholder DOM node for Fabric types the renderer does not yet decode
 * (widgets, filters, unknown classes). Invisible in prod so a mis-rendered
 * canvas at least shows the remaining elements; in debug mode draws a
 * dashed outline so authors can spot what's missing.
 */
export function renderUnsupportedElement(
  obj: FabricObjectBase,
  opts: RenderOptions,
): HTMLElement {
  const el = document.createElement('div');
  el.dataset.rendererType = 'unsupported';
  el.dataset.unsupported = obj.type || 'unknown';
  const box = resolveBox(obj);
  applyBox(el, box);
  if (opts.debug) {
    el.style.outline = '2px dashed #38bdf8';
    el.style.color = '#38bdf8';
    el.style.fontFamily = 'monospace';
    el.style.fontSize = '12px';
    el.textContent = `unsupported: ${obj.type ?? 'unknown'}`;
  }
  if (!warned.has(obj.type)) {
    warned.add(obj.type);
    opts.onAssetError?.(obj.data?.id ?? '', new Error('unsupported fabric type: ' + obj.type));
  }
  return el;
}
