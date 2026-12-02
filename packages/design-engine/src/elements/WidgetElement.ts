import * as fabric from 'fabric';
import {
  WIDGET_DESCRIPTORS,
  type WidgetConfig,
  type WidgetElementProperties,
  type WidgetKind,
} from '@vewport/shared-types';

import { attachElementData } from './BaseElement';

/**
 * A widget element type. Alias of the shared canonical {@link WidgetKind} —
 * the single source of truth for which widgets exist lives in shared-types.
 */
export type WidgetElementType = WidgetKind;

export interface WidgetPreset {
  width: number;
  height: number;
  name: string;
  fill: string;
  config: WidgetConfig;
}

/**
 * Resolve a widget's design-time preset (box size, placeholder fill, default
 * name + config) from the shared {@link WIDGET_DESCRIPTORS} so these values
 * can never drift from shared-types. Returns a fresh object each call — the
 * config is spread into a new element on insert, so callers never mutate the
 * shared default.
 */
export function getWidgetPreset(type: WidgetElementType): WidgetPreset {
  const descriptor = WIDGET_DESCRIPTORS[type];
  return {
    width: descriptor.width,
    height: descriptor.height,
    name: descriptor.name,
    fill: descriptor.fill,
    config: descriptor.defaultConfig,
  };
}

export function createWidgetElement(
  widgetType: WidgetElementType,
  overrides: Partial<WidgetElementProperties> & { id?: string } = {},
): { object: fabric.Rect; id: string; props: WidgetElementProperties } {
  const preset = getWidgetPreset(widgetType);
  const mergedConfig: Record<string, unknown> = {
    ...(preset.config as unknown as Record<string, unknown>),
    ...((overrides.config as Record<string, unknown> | undefined) ?? {}),
  };

  const props: WidgetElementProperties = {
    name: overrides.name ?? preset.name,
    x: overrides.x ?? 160,
    y: overrides.y ?? 160,
    width: overrides.width ?? preset.width,
    height: overrides.height ?? preset.height,
    rotation: overrides.rotation ?? 0,
    opacity: overrides.opacity ?? 1,
    visible: overrides.visible ?? true,
    locked: overrides.locked ?? false,
    config: mergedConfig,
  };

  const object = new fabric.Rect({
    left: props.x,
    top: props.y,
    width: props.width,
    height: props.height,
    angle: props.rotation,
    opacity: props.opacity,
    fill: preset.fill,
    selectable: true,
    evented: true,
  });

  const id = attachElementData(object, {
    id: overrides.id,
    name: props.name,
    elementType: widgetType,
    visible: props.visible,
    locked: props.locked,
  });

  const current = (object as fabric.Rect & { data?: Record<string, unknown> }).data ?? {};
  object.set({ data: { ...current, config: props.config } });

  return { object, id, props };
}
