import { shapePolygonPoints, type ShapeKind } from '@vewport/shared-types';
import { applyBox, resolveBox } from '../box';
import { resolveFill, resolveSvgFill, type RendererFill } from '../fill';
import type {
  FabricEllipse,
  FabricLine,
  FabricPolygon,
  FabricRect,
  FabricTriangle,
  FabricObjectBase,
} from '../types';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Paints a `<div>` shape's fill. A solid colour goes on `background-color`
 * exactly as before; a gradient (from `resolveFill`) is a CSS gradient
 * function, which `background-color` rejects — it must live on `background-image`
 * — so we branch on the resolved value. The `background-color` is always reset
 * first so reconciling a previously-gradient element back to a solid colour
 * cannot leave a stale image behind.
 */
function applyDivFill(el: HTMLElement, fill: RendererFill): void {
  const resolved = resolveFill(fill, 'transparent');
  if (resolved.startsWith('linear-gradient(') || resolved.startsWith('radial-gradient(')) {
    el.style.backgroundColor = 'transparent';
    el.style.backgroundImage = resolved;
  } else {
    el.style.backgroundImage = '';
    el.style.backgroundColor = resolved;
  }
}

export function renderRectElement(obj: FabricRect): HTMLElement {
  const el = document.createElement('div');
  el.dataset.rendererType = 'rect';
  patchRectElement(el, obj);
  return el;
}

export function patchRectElement(el: HTMLElement, obj: FabricRect): void {
  const box = resolveBox(obj);
  applyBox(el, box);
  applyDivFill(el, obj.fill);
  const stroke = obj.stroke && obj.stroke !== 'transparent' ? obj.stroke : null;
  const strokeWidth = obj.strokeWidth ?? 0;
  el.style.border = stroke && strokeWidth > 0 ? `${strokeWidth}px solid ${stroke}` : 'none';
  el.style.boxSizing = 'border-box';
  const radius = Math.max(obj.rx ?? 0, obj.ry ?? 0);
  el.style.borderRadius = radius ? `${radius}px` : '0';
}

export function renderEllipseElement(obj: FabricEllipse): HTMLElement {
  const el = document.createElement('div');
  el.dataset.rendererType = 'ellipse';
  patchEllipseElement(el, obj);
  return el;
}

export function patchEllipseElement(el: HTMLElement, obj: FabricEllipse): void {
  const box = resolveBox(obj);
  applyBox(el, box);
  applyDivFill(el, obj.fill);
  const stroke = obj.stroke && obj.stroke !== 'transparent' ? obj.stroke : null;
  const strokeWidth = obj.strokeWidth ?? 0;
  el.style.border = stroke && strokeWidth > 0 ? `${strokeWidth}px solid ${stroke}` : 'none';
  el.style.boxSizing = 'border-box';
  el.style.borderRadius = '50%';
}

export function renderTriangleElement(obj: FabricTriangle): HTMLElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const el = svg as unknown as HTMLElement;
  el.dataset.rendererType = 'triangle';
  const polygon = document.createElementNS(SVG_NS, 'polygon');
  svg.appendChild(polygon);
  patchTriangleElement(el, obj);
  return el;
}

export function patchTriangleElement(el: HTMLElement, obj: FabricTriangle): void {
  const box = resolveBox(obj);
  applyBox(el, box);
  const svg = el as unknown as SVGSVGElement;
  svg.setAttribute('viewBox', `0 0 ${Math.max(1, box.width)} ${Math.max(1, box.height)}`);
  svg.setAttribute('width', `${box.width}`);
  svg.setAttribute('height', `${box.height}`);
  svg.style.overflow = 'visible';
  const polygon = svg.querySelector('polygon');
  if (polygon) {
    const w = box.width;
    const h = box.height;
    polygon.setAttribute('points', `${w / 2},0 ${w},${h} 0,${h}`);
    polygon.setAttribute('fill', resolveSvgFill(obj.fill, 'transparent'));
    polygon.setAttribute('stroke', obj.stroke ?? 'transparent');
    polygon.setAttribute('stroke-width', String(obj.strokeWidth ?? 0));
  }
}

export function renderLineElement(obj: FabricLine): HTMLElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const el = svg as unknown as HTMLElement;
  el.dataset.rendererType = 'line';
  const line = document.createElementNS(SVG_NS, 'line');
  svg.appendChild(line);
  patchLineElement(el, obj);
  return el;
}

export function patchLineElement(el: HTMLElement, obj: FabricLine): void {
  const box = resolveBox(obj);
  applyBox(el, box);
  const svg = el as unknown as SVGSVGElement;
  const w = Math.max(1, box.width);
  const h = Math.max(1, box.height);
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', `${w}`);
  svg.setAttribute('height', `${h}`);
  svg.style.overflow = 'visible';
  const line = svg.querySelector('line');
  if (line) {
    line.setAttribute('x1', '0');
    line.setAttribute('y1', '0');
    line.setAttribute('x2', `${w}`);
    line.setAttribute('y2', `${h}`);
    const stroke =
      obj.stroke && obj.stroke !== 'transparent'
        ? obj.stroke
        : resolveSvgFill(obj.fill, '#000');
    line.setAttribute('stroke', stroke);
    line.setAttribute('stroke-width', String(Math.max(1, obj.strokeWidth ?? 1)));
    line.setAttribute('stroke-linecap', 'round');
  }
}

export function renderPolygonElement(obj: FabricPolygon): HTMLElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const el = svg as unknown as HTMLElement;
  el.dataset.rendererType = 'polygon';
  const polygon = document.createElementNS(SVG_NS, 'polygon');
  svg.appendChild(polygon);
  patchPolygonElement(el, obj);
  return el;
}

export function patchPolygonElement(el: HTMLElement, obj: FabricPolygon): void {
  const box = resolveBox(obj);
  applyBox(el, box);
  const svg = el as unknown as SVGSVGElement;
  const w = Math.max(1, box.width);
  const h = Math.max(1, box.height);
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', `${w}`);
  svg.setAttribute('height', `${h}`);
  svg.style.overflow = 'visible';
  const polygon = svg.querySelector('polygon');
  if (polygon) {
    // Recompute the outline from the (scaled) box via the SAME shared formula
    // the designer used — so the player draws an identical arrow / star.
    const kind = (obj.data?.shapeKind ?? 'star') as ShapeKind;
    const pts = shapePolygonPoints(kind, w, h) ?? [];
    polygon.setAttribute('points', pts.map((p) => `${p.x},${p.y}`).join(' '));
    polygon.setAttribute('fill', resolveSvgFill(obj.fill, 'transparent'));
    polygon.setAttribute('stroke', obj.stroke ?? 'transparent');
    polygon.setAttribute('stroke-width', String(obj.strokeWidth ?? 0));
  }
}

/**
 * Convenience: decide which shape renderer to use when the Fabric type is
 * one of the built-in shape classes.
 */
export function isShapeType(normalisedType: string): boolean {
  return (
    normalisedType === 'rect' ||
    normalisedType === 'ellipse' ||
    normalisedType === 'triangle' ||
    normalisedType === 'line' ||
    normalisedType === 'polygon' ||
    normalisedType === 'circle'
  );
}

export function renderShape(
  normalisedType: string,
  obj: FabricObjectBase,
): HTMLElement {
  switch (normalisedType) {
    case 'rect':
      return renderRectElement(obj as FabricRect);
    case 'ellipse':
    case 'circle':
      return renderEllipseElement(obj as FabricEllipse);
    case 'triangle':
      return renderTriangleElement(obj as FabricTriangle);
    case 'line':
      return renderLineElement(obj as FabricLine);
    case 'polygon':
      return renderPolygonElement(obj as FabricPolygon);
    default:
      throw new Error('renderShape called with non-shape type: ' + normalisedType);
  }
}

export function patchShape(
  normalisedType: string,
  el: HTMLElement,
  obj: FabricObjectBase,
): void {
  switch (normalisedType) {
    case 'rect':
      patchRectElement(el, obj as FabricRect);
      break;
    case 'ellipse':
    case 'circle':
      patchEllipseElement(el, obj as FabricEllipse);
      break;
    case 'triangle':
      patchTriangleElement(el, obj as FabricTriangle);
      break;
    case 'line':
      patchLineElement(el, obj as FabricLine);
      break;
    case 'polygon':
      patchPolygonElement(el, obj as FabricPolygon);
      break;
  }
}
