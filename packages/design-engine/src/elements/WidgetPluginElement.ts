import * as fabric from 'fabric';
import {
  ElementType,
  type WidgetPluginConfigField,
  type WidgetPluginElementData,
} from '@vewport/shared-types';

import { attachElementData } from './BaseElement';

/**
 * ADR 183 — third-party widget plugin element (SW3, authoring side).
 *
 * Unlike the 15 built-in widget kinds (whose box size + `defaultConfig` are
 * static literals in `WIDGET_DESCRIPTORS`), a plugin element is DATA-DRIVEN:
 * its size comes from the plugin manifest and its config seed from the
 * manifest `configSchema` defaults. So it does NOT join the closed `WidgetKind`
 * registry — it has its own factory + a dedicated `DesignEngine` method.
 *
 * In the designer the element is a plain placeholder box (no third-party JS
 * ever runs in the dashboard); the real sandboxed iframe render happens only on
 * the player/preview (SW2). The binding to the installed plugin + operator
 * config lives on `fabricObject.data.config` as {@link WidgetPluginElementData}.
 */

/** Fallback box when a manifest omits/zeroes a dimension. */
const DEFAULT_PLUGIN_SIZE = { w: 320, h: 240 } as const;

/** Neutral placeholder fill (a token-derived surface — never a live render). */
const PLUGIN_PLACEHOLDER_FILL = 'rgba(120, 120, 135, 0.18)';

export interface CreateWidgetPluginElementParams {
  pluginId: string;
  version: string;
  /** Natural size from the plugin manifest. */
  size: { w: number; h: number };
  /** The manifest's config schema — used to seed defaults (optional override). */
  configSchema?: WidgetPluginConfigField[];
  /** Display name (defaults to a generic label). */
  name?: string;
  /** Explicit initial config; when omitted, seeded from `configSchema` defaults. */
  config?: Record<string, unknown>;
  x?: number;
  y?: number;
  id?: string;
}

/**
 * Build the initial `config` map for a placed plugin element from its manifest
 * `configSchema` — every field with a `default` is seeded; the rest are left
 * unset so the host config form shows placeholders.
 */
export function seedWidgetPluginConfig(
  configSchema: WidgetPluginConfigField[] | undefined,
): Record<string, unknown> {
  const seed: Record<string, unknown> = {};
  for (const field of configSchema ?? []) {
    if (field.default !== undefined) {
      seed[field.key] = field.default;
    }
  }
  return seed;
}

export function createWidgetPluginElement(
  params: CreateWidgetPluginElementParams,
): { object: fabric.Rect; id: string } {
  const width = params.size.w > 0 ? params.size.w : DEFAULT_PLUGIN_SIZE.w;
  const height = params.size.h > 0 ? params.size.h : DEFAULT_PLUGIN_SIZE.h;
  const config =
    params.config ?? seedWidgetPluginConfig(params.configSchema);

  const object = new fabric.Rect({
    left: params.x ?? 160,
    top: params.y ?? 160,
    width,
    height,
    fill: PLUGIN_PLACEHOLDER_FILL,
    selectable: true,
    evented: true,
  });

  const id = attachElementData(object, {
    id: params.id,
    name: params.name ?? 'Widget plugin',
    elementType: ElementType.WIDGET_PLUGIN,
  });

  const elementData: WidgetPluginElementData = {
    pluginId: params.pluginId,
    version: params.version,
    config,
  };
  const current = (object as fabric.Rect & { data?: Record<string, unknown> })
    .data ?? {};
  object.set({ data: { ...current, config: elementData } });

  return { object, id };
}
