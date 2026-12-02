import type { ElementDataFields } from '@vewport/shared-types';

interface FabricLike {
  data?: unknown;
  [k: string]: unknown;
}

export function readEngineId(obj: unknown): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const data = (obj as FabricLike).data;
  if (!data || typeof data !== 'object') return null;
  const id = (data as Partial<ElementDataFields>).id;
  return typeof id === 'string' ? id : null;
}

export function readEngineData(obj: unknown): ElementDataFields | null {
  if (!obj || typeof obj !== 'object') return null;
  const data = (obj as FabricLike).data;
  if (!data || typeof data !== 'object') return null;
  const candidate = data as Partial<ElementDataFields>;
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.layerName !== 'string' ||
    typeof candidate.layerVisible !== 'boolean' ||
    typeof candidate.layerLocked !== 'boolean' ||
    typeof candidate.elementType !== 'string'
  ) {
    return null;
  }
  return candidate as ElementDataFields;
}

export function readFabricNumber(obj: unknown, key: string): number | null {
  if (!obj || typeof obj !== 'object') return null;
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function readFabricString(obj: unknown, key: string): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}
