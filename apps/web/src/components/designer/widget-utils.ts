import type { DesignEngine } from '@vewport/design-engine';

/**
 * Reads the widget config blob from the Fabric object's `data` field.
 * Returns an empty object when the shape is not yet populated (e.g. just
 * after drop, before the registry factory attached defaults — shouldn't
 * happen in practice but keeps the form resilient).
 */
export function readWidgetConfig<T extends object>(
  fabricObject: unknown,
): Partial<T> {
  const data = (fabricObject as { data?: Record<string, unknown> }).data ?? {};
  const raw = data.config;
  if (!raw || typeof raw !== 'object') return {} as Partial<T>;
  return raw as Partial<T>;
}

/**
 * Merges a partial patch into the widget's `data.config` and commits via
 * the engine's property updater. Preserves other `data.*` fields.
 */
export function updateWidgetConfig(
  engine: DesignEngine,
  id: string,
  fabricObject: unknown,
  patch: Record<string, unknown>,
): void {
  const data = (fabricObject as { data?: Record<string, unknown> }).data ?? {};
  const config = (data.config as Record<string, unknown> | undefined) ?? {};
  engine.updateElementProperties(id, {
    data: { ...data, config: { ...config, ...patch } },
  });
}
