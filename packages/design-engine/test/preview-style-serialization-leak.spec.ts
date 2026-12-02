import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElementType } from '@vewport/shared-types';

import { DesignEngine } from '../src/DesignEngine';
import { createCanvasElement } from './helpers/canvas';

/**
 * Regression: preview opacity + previewStyle sidecar must not leak into
 * the saved design when serialize() fires mid-scrub.
 *
 * `previewElementStyle` mutates the live Fabric `object.opacity` and
 * stashes a `previewStyle` sidecar on `object.data` so DOM renderers can
 * show mid-animation state. Autosave can call serialize() while a preview
 * is active; the saved blob must contain neither the transient opacity
 * nor the sidecar, and the live preview must survive the serialize() call.
 */

interface Harness {
  engine: DesignEngine;
  element: HTMLCanvasElement;
}

function setup(width = 1920, height = 1080): Harness {
  const element = createCanvasElement(width, height);
  const engine = new DesignEngine(element, {
    width,
    height,
    historyDebounceMs: 10,
  });
  return { engine, element };
}

interface SerializedObject {
  opacity?: number;
  data?: { previewStyle?: unknown; id?: string };
  objects?: SerializedObject[];
}

function serializedObjects(engine: DesignEngine): SerializedObject[] {
  const data = engine.serialize();
  const canvasJSON = data.canvasJSON as { objects?: SerializedObject[] };
  return canvasJSON.objects ?? [];
}

describe('preview-style serialization leak', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('previewStyle sidecar never appears in the serialized blob', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle' as const,
    });
    harness.engine.previewElementStyle(id, {
      opacity: 0.25,
      transform: 'translateX(40px)',
      filter: 'blur(4px)',
    });

    const objects = serializedObjects(harness.engine);
    expect(objects).toHaveLength(1);
    expect(objects[0]!.data).toBeTruthy();
    expect(objects[0]!.data).not.toHaveProperty('previewStyle');
    // The id (and other load-bearing data) must still be present.
    expect(objects[0]!.data!.id).toBe(id);
  });

  it('previewed opacity is not persisted (saved blob keeps full opacity)', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle' as const,
    });
    harness.engine.previewElementStyle(id, { opacity: 0.1 });

    const objects = serializedObjects(harness.engine);
    expect(objects).toHaveLength(1);
    // The element was authored at full opacity; the 0.1 is a transient
    // preview value and must not be saved.
    expect(objects[0]!.opacity).toBe(1);
  });

  it('serialize() leaves the live preview intact (still scrubbing afterwards)', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle' as const,
    });
    harness.engine.previewElementStyle(id, { opacity: 0.3 });

    // Autosave fires mid-scrub.
    harness.engine.serialize();

    // The on-canvas preview must survive: the sidecar reader still
    // reports the previewed style, and the live object opacity is intact.
    const style = harness.engine.getElementPreviewStyle(id);
    expect(style).not.toBeNull();
    expect(style!.opacity).toBe(0.3);
    const obj = harness.engine.getElement(id) as unknown as { opacity?: number };
    expect(obj.opacity).toBe(0.3);
  });

  it('a real (non-preview) opacity is still persisted', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle' as const,
    });
    // Author a real opacity directly on the object (no preview sidecar).
    const obj = harness.engine.getElement(id) as unknown as { opacity?: number };
    obj!.opacity = 0.5;

    const objects = serializedObjects(harness.engine);
    expect(objects).toHaveLength(1);
    // No preview is active → the authored 0.5 must be saved verbatim.
    expect(objects[0]!.opacity).toBe(0.5);
  });

  it('reset clears the sidecar and serialize stays clean', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle' as const,
    });
    harness.engine.previewElementStyle(id, { opacity: 0.2 });
    harness.engine.previewElementStyleReset(id);

    const objects = serializedObjects(harness.engine);
    expect(objects).toHaveLength(1);
    expect(objects[0]!.data).not.toHaveProperty('previewStyle');
    expect(objects[0]!.opacity).toBe(1);
    expect(harness.engine.getElementPreviewStyle(id)).toBeNull();
  });
});
