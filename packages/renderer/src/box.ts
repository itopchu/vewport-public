import type { FabricObjectBase } from './types';

/**
 * Resolved absolute-positioning box for a single Fabric object on the stage.
 * Fabric v6 default origin is top-left; angle rotates around that origin.
 * We replicate that with `transform-origin: 0 0` + `transform: rotate()`.
 */
export interface ElementBox {
  left: number;
  top: number;
  width: number;
  height: number;
  angle: number;
  opacity: number;
  visible: boolean;
}

/**
 * Reads common layout fields, applying Fabric defaults for missing keys.
 */
export function resolveBox(obj: FabricObjectBase): ElementBox {
  const scaleX = obj.scaleX ?? 1;
  const scaleY = obj.scaleY ?? 1;
  const width = (obj.width ?? 0) * scaleX;
  const height = (obj.height ?? 0) * scaleY;
  return {
    left: obj.left ?? 0,
    top: obj.top ?? 0,
    width,
    height,
    angle: obj.angle ?? 0,
    opacity: obj.opacity ?? 1,
    visible: obj.visible !== false,
  };
}

/**
 * Applies the box + rotation to a DOM element. Uses `transform-origin: 0 0`
 * so the rotation pivot matches Fabric's top-left origin exactly.
 */
export function applyBox(el: HTMLElement, box: ElementBox): void {
  el.style.position = 'absolute';
  el.style.left = `${box.left}px`;
  el.style.top = `${box.top}px`;
  el.style.width = `${box.width}px`;
  el.style.height = `${box.height}px`;
  el.style.opacity = String(box.opacity);
  el.style.transformOrigin = '0 0';
  el.style.transform = box.angle ? `rotate(${box.angle}deg)` : '';
  el.style.display = box.visible ? '' : 'none';
  // Record the authored rotation so the animation engine can COMPOSE it into a
  // transform preset's keyframes (R-005). WAAPI runs with `fill: 'both'`, so a
  // transform preset (flip/zoom/slide) whose final frame is identity-ish would
  // otherwise replace-and-hold this base `rotate()` and silently un-rotate the
  // element on the live screen after the animation finishes.
  if (box.angle) {
    el.setAttribute('data-base-rotate', String(box.angle));
  } else {
    el.removeAttribute('data-base-rotate');
  }
}
