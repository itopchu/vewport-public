import type { PlayerWidgetPlugin } from '@vewport/shared-types';

/**
 * Process-level registry of the org's installed widget plugins (ADR 183 / SW2).
 *
 * Mirrors the org-fonts model (`registerOrgFonts` in `./fonts`): the player
 * pushes the active plugins from its `PlayerConfig` ONCE (and again on every
 * config refresh) and the renderer's `WIDGET_PLUGIN` element arm resolves a
 * placed element's `pluginId` against this map at render time — so the plumbing
 * between `PlayerEngine` → `ContentRenderer` → `DesignRenderer` → renderer does
 * NOT have to thread a per-render array through every constructor.
 *
 * A caller that CAN thread the plugins explicitly (tests, the designer preview)
 * may instead pass them on `RenderOptions.orgWidgetPlugins`, which the element
 * arm prefers over this registry.
 */
const registry = new Map<string, PlayerWidgetPlugin>();
const listeners = new Set<() => void>();
let identity = '[]';

/** Live player mounts subscribe; explicit preview catalogues never use this. */
export function subscribeWidgetPluginRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Replace the registry with the given active plugins. Idempotent — the player
 * calls this on first config and on every `config:updated`, so a disabled /
 * removed plugin disappears from the map on the next refresh.
 */
export function registerWidgetPlugins(
  plugins: readonly PlayerWidgetPlugin[] | undefined | null,
): void {
  const next = Array.isArray(plugins) ? plugins.filter(p => p && typeof p.id === 'string' && p.id.length > 0) : [];
  const nextIdentity = JSON.stringify([...next].sort((a, b) => a.id.localeCompare(b.id)));
  if (identity === nextIdentity) return;
  registry.clear();
  for (const p of next) registry.set(p.id, p);
  identity = nextIdentity;
  for (const listener of [...listeners]) listener();
}

/** Resolve a plugin by id from the process registry (undefined if unknown). */
export function getRegisteredWidgetPlugin(
  pluginId: string,
): PlayerWidgetPlugin | undefined {
  return registry.get(pluginId);
}

/** Test hook — drop every registered plugin. */
export function __resetWidgetPluginsForTests(): void {
  registry.clear();
  listeners.clear();
  identity = '[]';
}
