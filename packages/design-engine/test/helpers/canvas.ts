import * as fabric from 'fabric';

/**
 * Shared helper for tests that need a raw Fabric canvas (no DesignEngine
 * wrapper). Appends a <canvas> element to the DOM so jsdom + Fabric can
 * wire mouse handlers; the global `afterEach` in test/setup.ts clears
 * document.body between tests.
 */
export function createRawCanvas(width = 800, height = 600): {
  canvas: fabric.Canvas;
  element: HTMLCanvasElement;
} {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  document.body.appendChild(element);
  const canvas = new fabric.Canvas(element, {
    width,
    height,
    preserveObjectStacking: true,
  });
  return { canvas, element };
}

export function createCanvasElement(width = 800, height = 600): HTMLCanvasElement {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  document.body.appendChild(element);
  return element;
}
