import type { FabricObjectBase, RenderOptions } from '../types';
import { applyBox, resolveBox } from '../box';
import { renderEmbedToDOM, type EmbedRenderHandle } from './embed';

/**
 * Design-canvas embed element. A "video" element authored with
 * `data.videoConfig.isEmbed === true` is an external embed (YouTube /
 * Vimeo / webpage) — at render time it becomes a sandboxed iframe via the
 * shared {@link renderEmbedToDOM} instead of the black `<video>`.
 *
 * The fabric proxy is a Rect, so we read the embed URL out of
 * `data.videoConfig.embedUrl` (falling back to `.src`) and box the iframe
 * to the same bounding rect every other element uses.
 */

// One handle per host element so patch/dispose can tear the iframe down.
const handles = new WeakMap<HTMLElement, EmbedRenderHandle>();

function embedUrlOf(obj: FabricObjectBase): string {
  const cfg = obj.data?.videoConfig as
    | { embedUrl?: unknown; src?: unknown }
    | undefined;
  const url =
    typeof cfg?.embedUrl === 'string' && cfg.embedUrl.length > 0
      ? cfg.embedUrl
      : typeof cfg?.src === 'string'
        ? cfg.src
        : '';
  return url;
}

export function renderEmbedElement(
  obj: FabricObjectBase,
  opts: RenderOptions,
): HTMLElement {
  // A positioned host the iframe fills (renderEmbedToDOM uses inset:0).
  const host = document.createElement('div');
  host.dataset.rendererType = 'embed-element';
  host.style.overflow = 'hidden';
  patchEmbedElement(host, obj, opts);
  return host;
}

export function patchEmbedElement(
  el: HTMLElement,
  obj: FabricObjectBase,
  _opts: RenderOptions,
): void {
  applyBox(el, resolveBox(obj));
  el.style.position = el.style.position || 'absolute';

  const url = embedUrlOf(obj);
  const existing = handles.get(el);

  // Re-mount only when the URL changed (avoids tearing a playing iframe on
  // an unrelated transform patch).
  const mountedUrl = el.dataset['embedUrl'];
  if (existing && mountedUrl === url) {
    return;
  }
  if (existing) {
    try {
      existing.dispose();
    } catch {
      // best-effort teardown
    }
    handles.delete(el);
  }
  if (url.length === 0) return;

  const handle = renderEmbedToDOM(url, el);
  handles.set(el, handle);
  el.dataset['embedUrl'] = url;
}

export function disposeEmbedElement(el: HTMLElement): void {
  const handle = handles.get(el);
  if (handle) {
    try {
      handle.dispose();
    } catch {
      // best-effort teardown
    }
    handles.delete(el);
  }
}
