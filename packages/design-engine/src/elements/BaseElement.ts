import type { FabricObject } from 'fabric';
import type { ElementDataFields, ElementType } from '@vewport/shared-types';

import { newId } from '../ids';

/**
 * Shape stored on every fabric object's `data` field so the engine can
 * round-trip layer metadata (name / visibility / lock / id) without
 * shadowing fabric's own properties. Mirrors {@link ElementDataFields}
 * but lives next to the factory helpers that write it.
 */
export interface ElementData extends ElementDataFields {}

export interface AttachDataOptions {
  id?: string;
  name: string;
  elementType: ElementType;
  visible?: boolean;
  locked?: boolean;
}

/**
 * Assigns the engine's `data.*` metadata to a freshly constructed fabric
 * object. Every element MUST go through this helper so serialization
 * (which includes the `data` key via `canvas.toObject(['data'])`) is
 * complete.
 */
export function attachElementData(
  object: FabricObject,
  options: AttachDataOptions,
): string {
  const id = options.id ?? newId();
  const visible = options.visible ?? true;
  const locked = options.locked ?? false;

  const data: ElementData = {
    id,
    layerName: options.name,
    layerVisible: visible,
    layerLocked: locked,
    elementType: options.elementType,
  };
  object.set({ data, visible, selectable: !locked, evented: !locked });
  return id;
}

export function readElementData(object: FabricObject): ElementData | null {
  const raw = (object as FabricObject & { data?: unknown }).data;
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = raw as Partial<ElementData>;
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.layerName !== 'string' ||
    typeof candidate.layerVisible !== 'boolean' ||
    typeof candidate.layerLocked !== 'boolean' ||
    typeof candidate.elementType !== 'string'
  ) {
    return null;
  }
  return candidate as ElementData;
}

export function mustReadElementData(object: FabricObject): ElementData {
  const data = readElementData(object);
  if (!data) {
    throw new Error(
      'FabricObject is missing engine metadata (data.id / data.layerName). ' +
        'All engine-managed elements must be created via the element registry.',
    );
  }
  return data;
}
