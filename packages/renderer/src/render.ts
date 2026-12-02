import { ElementType, type DesignData } from '@vewport/shared-types';
import {
  patchGroupShell,
  renderGroupElement,
} from './elements/group';
import {
  disposeImageElement,
  patchImageElement,
  renderImageElement,
} from './elements/image';
import {
  isShapeType,
  patchShape,
  renderShape,
} from './elements/shape';
import {
  patchTextElement,
  renderTextElement,
} from './elements/text';
import { renderUnsupportedElement } from './elements/unsupported';
import {
  disposeVideoElement,
  patchVideoElement,
  renderVideoElement,
} from './elements/video';
import {
  disposeEmbedElement,
  patchEmbedElement,
  renderEmbedElement,
} from './elements/embed-element';
import {
  disposeWidgetElement,
  isWidgetElement,
  patchWidgetElement,
  renderWidgetElement,
} from './elements/widget';
import {
  disposeWidgetPluginElement,
  patchWidgetPluginElement,
  renderWidgetPluginElement,
} from './elements/widget-plugin';
import {
  type FabricCanvasJson,
  type FabricGroup,
  type FabricImage,
  type FabricObject,
  type FabricObjectBase,
  type FabricTextbox,
  normaliseFabricType,
  type RenderHandle,
  type RenderOptions,
} from './types';

const DEFAULT_FIT: NonNullable<RenderOptions['fitMode']> = 'contain';

interface ElementRecord {
  id: string;
  el: HTMLElement;
  kind: string;
  type: string;
}

function pickRendererKind(obj: FabricObjectBase): string {
  const t = normaliseFabricType(obj.type || '');
  // Widgets are serialised as Rect with data.elementType='widget_*'. Must run
  // before the shape branch because the authoring-side uses a Rect proxy.
  if (isWidgetElement(obj)) {
    return 'widget';
  }
  // Third-party widget plugins (ADR 183) serialise as a Rect proxy with
  // data.elementType='widget_plugin'. Detect before the shape branch, like the
  // built-in widgets above.
  if (obj.data?.elementType === ElementType.WIDGET_PLUGIN) {
    return 'widget_plugin';
  }
  // Video elements are serialised as Rect with data.videoConfig; detect that.
  if (obj.data?.elementType === ('video' as ElementType) || obj.data?.videoConfig) {
    // An embed-flagged video is framed as a sandboxed iframe, not a <video>.
    const cfg = obj.data?.videoConfig as { isEmbed?: unknown } | undefined;
    if (cfg?.isEmbed === true) {
      return 'embed';
    }
    return 'video';
  }
  if (t === 'textbox' || t === 'text' || t === 'itext') return 'text';
  if (t === 'image') return 'image';
  if (isShapeType(t)) return t === 'circle' ? 'ellipse' : t;
  if (t === 'group') return 'group';
  return 'unsupported';
}

function idOf(obj: FabricObjectBase): string {
  return obj.data?.id ?? '';
}

/**
 * Renders a single Fabric object into a fresh DOM node. Group recursion
 * goes back through this same dispatcher so nested children render with
 * the exact same rules as top-level ones.
 */
/**
 * Hard ceiling on DOM nodes one design may mount. A real signage design
 * is tens of elements; this is orders of magnitude beyond any legitimate
 * use. Its only job: stop a pathological or hostile design (tens of
 * thousands of objects / deeply nested groups) from synchronously
 * building a DOM bomb that freezes a 24/7 screen. Past the budget,
 * elements are skipped (empty placeholder) and one warning is logged —
 * the screen degrades, it never crashes. See docs/CAPACITY.md.
 */
const MAX_RENDER_ELEMENTS = 5000;
let renderBudget = MAX_RENDER_ELEMENTS;
let renderBudgetWarned = false;
// Single shared sentinel for the over-budget overflow. Past the budget we must
// NOT mount one DOM node per skipped element — that would still build a ~N-node
// DOM bomb (the exact failure the cap exists to prevent). Instead the first
// over-budget element mounts ONE empty `[data-sc-over-budget]` marker and every
// subsequent skipped element reuses it without appending, so total DOM stays
// bounded at ~MAX_RENDER_ELEMENTS regardless of how many elements were thrown at
// it. See packages/renderer/src/__tests__/render-overload.spec.ts + CAPACITY.md.
let overBudgetPlaceholder: HTMLElement | null = null;

function resetRenderBudget(): void {
  renderBudget = MAX_RENDER_ELEMENTS;
  renderBudgetWarned = false;
  overBudgetPlaceholder = null;
}

function createNode(
  obj: FabricObject,
  opts: RenderOptions,
  parent: HTMLElement,
): HTMLElement {
  if (renderBudget <= 0) {
    if (!renderBudgetWarned) {
      renderBudgetWarned = true;
      // eslint-disable-next-line no-console
      console.warn(
        '[sc-renderer] design exceeds ' +
          MAX_RENDER_ELEMENTS +
          ' elements — extra elements skipped to keep the screen alive',
      );
    }
    // Mount the overflow marker exactly once; every further skipped element
    // reuses it (no append) so the DOM node count stays bounded by the budget
    // rather than growing with the (hostile) input size.
    if (!overBudgetPlaceholder) {
      const ph = document.createElement('div');
      ph.dataset.scOverBudget = '1';
      parent.appendChild(ph);
      overBudgetPlaceholder = ph;
    }
    return overBudgetPlaceholder;
  }
  renderBudget -= 1;
  const kind = pickRendererKind(obj);
  let el: HTMLElement;
  switch (kind) {
    case 'text':
      el = renderTextElement(obj as FabricTextbox);
      break;
    case 'image':
      el = renderImageElement(obj as FabricImage, opts);
      break;
    case 'video':
      el = renderVideoElement(obj as FabricObjectBase, opts);
      break;
    case 'embed':
      el = renderEmbedElement(obj as FabricObjectBase, opts);
      break;
    case 'widget':
      el = renderWidgetElement(obj as FabricObjectBase, opts);
      break;
    case 'widget_plugin':
      el = renderWidgetPluginElement(obj as FabricObjectBase, opts);
      break;
    case 'rect':
    case 'ellipse':
    case 'triangle':
    case 'line':
    case 'polygon':
      el = renderShape(kind, obj as FabricObjectBase);
      break;
    case 'group':
      el = renderGroupElement(
        obj as FabricGroup,
        (child, grpEl) => {
          const node = createNode(child, opts, grpEl);
          return node;
        },
        opts,
      );
      break;
    default:
      el = renderUnsupportedElement(obj as FabricObjectBase, opts);
  }
  const id = idOf(obj as FabricObjectBase);
  if (id) {
    el.dataset.elementId = id;
  }
  parent.appendChild(el);
  return el;
}

function patchNode(el: HTMLElement, obj: FabricObject, opts: RenderOptions): void {
  const kind = pickRendererKind(obj);
  switch (kind) {
    case 'text':
      patchTextElement(el, obj as FabricTextbox);
      break;
    case 'image':
      patchImageElement(el, obj as FabricImage, opts);
      break;
    case 'video':
      patchVideoElement(el, obj as FabricObjectBase, opts);
      break;
    case 'embed':
      patchEmbedElement(el, obj as FabricObjectBase, opts);
      break;
    case 'widget':
      patchWidgetElement(el, obj as FabricObjectBase, opts);
      break;
    case 'widget_plugin':
      patchWidgetPluginElement(el, obj as FabricObjectBase, opts);
      break;
    case 'rect':
    case 'ellipse':
    case 'triangle':
    case 'line':
    case 'polygon':
      patchShape(kind, el, obj as FabricObjectBase);
      break;
    case 'group': {
      patchGroupShell(el, obj as FabricGroup);
      // For simplicity, nested groups fully re-render on update. Reconciling
      // group children would duplicate the top-level index; a group change
      // is rare and the cost is bounded by group size.
      while (el.firstChild) el.removeChild(el.firstChild);
      const children = (obj as FabricGroup).objects ?? [];
      for (const child of children) {
        createNode(child, opts, el);
      }
      break;
    }
    default:
      // Unsupported — leave whatever placeholder is there. Reconcile path
      // will replace the node if the type changed (handled in updateStage).
      break;
  }
}

function disposeNode(rec: ElementRecord): void {
  if (rec.kind === 'image') {
    disposeImageElement(rec.el);
  } else if (rec.kind === 'video') {
    disposeVideoElement(rec.el);
  } else if (rec.kind === 'embed') {
    disposeEmbedElement(rec.el);
  } else if (rec.kind === 'widget') {
    disposeWidgetElement(rec.el);
  } else if (rec.kind === 'widget_plugin') {
    disposeWidgetPluginElement(rec.el);
  } else if (rec.kind === 'group') {
    // Walk children and dispose media recursively. Each video goes through
    // the full disposer — it tears down a possible hls.js instance and ends
    // with load(), without which Chrome keeps the decoder alive even after
    // the src is cleared (a slow leak when grouped videos cycle in a loop).
    rec.el.querySelectorAll('video').forEach((v) => {
      disposeVideoElement(v);
    });
    rec.el.querySelectorAll('img').forEach((i) => {
      i.removeAttribute('src');
    });
  }
  rec.el.remove();
}

function computeFitScale(
  fit: NonNullable<RenderOptions['fitMode']>,
  designW: number,
  designH: number,
  containerW: number,
  containerH: number,
): { scale: number; offsetX: number; offsetY: number } {
  if (designW <= 0 || designH <= 0 || containerW <= 0 || containerH <= 0) {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }
  const sx = containerW / designW;
  const sy = containerH / designH;
  let scale = 1;
  if (fit === 'contain') scale = Math.min(sx, sy);
  else if (fit === 'cover') scale = Math.max(sx, sy);
  else if (fit === 'stretch') scale = 1; // handled via non-uniform scale below

  if (fit === 'stretch') {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }

  const renderedW = designW * scale;
  const renderedH = designH * scale;
  return {
    scale,
    offsetX: (containerW - renderedW) / 2,
    offsetY: (containerH - renderedH) / 2,
  };
}

function applyStageTransform(
  stage: HTMLElement,
  viewport: HTMLElement,
  design: DesignData,
  fit: NonNullable<RenderOptions['fitMode']>,
): void {
  const cw = viewport.clientWidth;
  const ch = viewport.clientHeight;
  if (fit === 'stretch') {
    const sx = cw / Math.max(1, design.width);
    const sy = ch / Math.max(1, design.height);
    stage.style.transform = `scale(${sx}, ${sy})`;
    stage.style.transformOrigin = '0 0';
    stage.style.left = '0px';
    stage.style.top = '0px';
    return;
  }
  const { scale, offsetX, offsetY } = computeFitScale(
    fit,
    design.width,
    design.height,
    cw,
    ch,
  );
  stage.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
  stage.style.transformOrigin = '0 0';
  stage.style.left = '0px';
  stage.style.top = '0px';
}

/**
 * Renders `design` into `container` and returns a handle for update/dispose.
 *
 * Layout:
 *
 * ```
 * container
 * └── .sc-viewport  (100% × 100%, overflow:hidden, position:relative)
 *     └── .sc-stage (design.width × design.height px, absolutely positioned
 *                    + transform: scale(k) translate(...))
 *         ├── element #1 (absolute L/T/W/H, rotation via transform)
 *         └── element #2 ...
 * ```
 */
export function renderDesignToDOM(
  design: DesignData,
  container: HTMLElement,
  opts: RenderOptions = {},
): RenderHandle {
  const fit = opts.fitMode ?? DEFAULT_FIT;
  container.innerHTML = '';

  const viewport = document.createElement('div');
  viewport.className = 'sc-viewport';
  viewport.style.position = 'relative';
  viewport.style.width = '100%';
  viewport.style.height = '100%';
  viewport.style.overflow = 'hidden';

  const stage = document.createElement('div');
  stage.className = 'sc-stage';
  stage.style.position = 'absolute';
  stage.style.width = `${design.width}px`;
  stage.style.height = `${design.height}px`;
  // The editor has a pasteboard where elements can sit outside the
  // artboard; a screen must only ever show what's on the canvas.
  stage.style.overflow = 'hidden';
  stage.style.backgroundColor = design.backgroundColor ?? '#ffffff';

  viewport.appendChild(stage);
  container.appendChild(viewport);

  const records = new Map<string, ElementRecord>();
  const anonKeys = new Map<number, ElementRecord>();

  function renderObjects(objects: FabricObject[]): void {
    stage.replaceChildren();
    records.clear();
    anonKeys.clear();
    // Fresh node budget per full draw — a huge/hostile design degrades
    // (first MAX_RENDER_ELEMENTS shown) instead of freezing the screen.
    resetRenderBudget();
    objects.forEach((obj, idx) => {
      const id = idOf(obj as FabricObjectBase);
      const kind = pickRendererKind(obj as FabricObjectBase);
      const el = createNode(obj, opts, stage);
      const rec: ElementRecord = {
        id: id || `__anon_${idx}`,
        el,
        kind,
        type: (obj as FabricObjectBase).type || '',
      };
      if (id) {
        records.set(id, rec);
      } else {
        anonKeys.set(idx, rec);
      }
    });
  }

  function initialDraw(): void {
    const canvasJson = design.canvasJSON as unknown as FabricCanvasJson;
    const objects = Array.isArray(canvasJson?.objects) ? canvasJson.objects : [];
    if (design.backgroundColor) {
      stage.style.backgroundColor = design.backgroundColor;
    } else if (canvasJson?.backgroundColor) {
      stage.style.backgroundColor = canvasJson.backgroundColor;
    }
    renderObjects(objects);
  }

  initialDraw();
  applyStageTransform(stage, viewport, design, fit);

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      applyStageTransform(stage, viewport, currentDesign, fit);
    });
    ro.observe(viewport);
  }

  let currentDesign: DesignData = design;

  function update(next: DesignData): void {
    currentDesign = next;
    stage.style.width = `${next.width}px`;
    stage.style.height = `${next.height}px`;
    if (next.backgroundColor) {
      stage.style.backgroundColor = next.backgroundColor;
    }
    const canvasJson = next.canvasJSON as unknown as FabricCanvasJson;
    const objects = Array.isArray(canvasJson?.objects) ? canvasJson.objects : [];

    // Reconcile by data.id when available; fall back to index keys.
    const nextIds = new Set<string>();
    const nextIdxIds = new Set<number>();

    objects.forEach((obj, idx) => {
      const id = idOf(obj as FabricObjectBase);
      const key = id || `__anon_${idx}`;
      const desiredKind = pickRendererKind(obj as FabricObjectBase);
      const existing = id ? records.get(id) : anonKeys.get(idx);

      if (existing && existing.kind === desiredKind) {
        patchNode(existing.el, obj, opts);
        // Move to the end to preserve order.
        stage.appendChild(existing.el);
        existing.type = (obj as FabricObjectBase).type || existing.type;
        if (id) nextIds.add(id);
        else nextIdxIds.add(idx);
      } else {
        if (existing) {
          disposeNode(existing);
          if (id) records.delete(id);
          else anonKeys.delete(idx);
        }
        const el = createNode(obj, opts, stage);
        const rec: ElementRecord = {
          id: key,
          el,
          kind: desiredKind,
          type: (obj as FabricObjectBase).type || '',
        };
        if (id) {
          records.set(id, rec);
          nextIds.add(id);
        } else {
          anonKeys.set(idx, rec);
          nextIdxIds.add(idx);
        }
      }
    });

    // Remove records whose ids no longer appear.
    for (const [id, rec] of records) {
      if (!nextIds.has(id)) {
        disposeNode(rec);
        records.delete(id);
      }
    }
    for (const [idx, rec] of anonKeys) {
      if (!nextIdxIds.has(idx)) {
        disposeNode(rec);
        anonKeys.delete(idx);
      }
    }

    applyStageTransform(stage, viewport, next, fit);
  }

  function dispose(): void {
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    for (const rec of records.values()) {
      disposeNode(rec);
    }
    records.clear();
    for (const rec of anonKeys.values()) {
      disposeNode(rec);
    }
    anonKeys.clear();
    // Also clean any orphaned media still on the stage.
    stage.querySelectorAll('video').forEach((v) => {
      try {
        v.pause();
      } catch {
        // ignore
      }
      v.removeAttribute('src');
    });
    stage.querySelectorAll('img').forEach((i) => {
      i.removeAttribute('src');
    });
    if (container.contains(viewport)) {
      container.removeChild(viewport);
    }
  }

  function getElementById(id: string): HTMLElement | null {
    return records.get(id)?.el ?? null;
  }

  return {
    stage,
    dispose,
    update,
    getElementById,
  };
}
