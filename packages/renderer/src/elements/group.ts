import { applyBox, resolveBox } from '../box';
import type { FabricGroup, FabricObject, RenderOptions } from '../types';

/**
 * Renders a `fabric.Group` as a nested absolute-positioning stage. Child
 * coordinates are relative to the group's top-left origin, so we just
 * position children inside the group's `<div>` using their own `left/top`
 * fields as-is — Fabric already nests them in group-local space.
 *
 * We delegate single-child rendering to a caller-provided factory so this
 * module stays independent of the main dispatcher in `render.ts`.
 */
export function renderGroupElement(
  obj: FabricGroup,
  renderChild: (child: FabricObject, parent: HTMLElement) => HTMLElement,
  _opts: RenderOptions,
): HTMLElement {
  const el = document.createElement('div');
  el.dataset.rendererType = 'group';
  patchGroupShell(el, obj);
  const children = obj.objects ?? [];
  for (const child of children) {
    renderChild(child, el);
  }
  return el;
}

export function patchGroupShell(el: HTMLElement, obj: FabricGroup): void {
  const box = resolveBox(obj);
  applyBox(el, box);
  el.style.overflow = 'visible';
  el.style.pointerEvents = 'none';
}
