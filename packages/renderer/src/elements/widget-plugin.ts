import {
  WIDGET_PLUGIN_DATA_KINDS,
  WIDGET_PLUGIN_RUNTIME_CSP,
  type PlayerWidgetPlugin,
  type WidgetPluginDataKind,
  type WidgetPluginElementData,
} from '@vewport/shared-types';
import { applyBox, resolveBox } from '../box';
import type { FabricObjectBase, RenderOptions } from '../types';
import { getRegisteredWidgetPlugin, subscribeWidgetPluginRegistry } from '../widget-plugin-registry';
import {
  createWidgetPluginHostBridge,
  type WidgetPluginHostBridge,
} from '../widget-plugin-bridge';

/**
 * Third-party widget-plugin element arm (ADR 183 / SW2). A placed plugin element
 * serialises as a Rect proxy with `data.elementType = 'widget_plugin'` and
 * `data.config = { pluginId, version, config }`. Two render modes resolved from
 * the installed plugin's manifest:
 *
 *  - `sandboxed`  — mount a trusted outer document owning an opaque customer
 *    child (SECURITY.md I-36 / R-9 runtime gates), driven over the versioned
 *    postMessage bridge. A frame that never comes up or dies falls to a
 *    host-drawn placeholder (fail-to-placeholder, never a blank box).
 *  - `declarative` — NO iframe, NO third-party JS: the host draws a fixed
 *    template (titled card + key/value list) straight from the element config.
 */

/**
 * The ONLY sandbox tokens a plugin frame ever gets. Deliberately just
 * `allow-scripts`: NO `allow-same-origin` (⇒ opaque origin — the frame cannot
 * read the screen token, cookies, `localStorage`, or the parent DOM), NO
 * `allow-popups`/`allow-forms`/`allow-modals`/`allow-top-navigation`. Changing
 * this string weakens I-36 — do not add tokens.
 */
export const WIDGET_PLUGIN_IFRAME_SANDBOX = 'allow-scripts';

/**
 * Customer-child policy retained as a public export. Its trusted parent uses
 * WIDGET_PLUGIN_RUNTIME_CSP, including frame-src blob: to govern child navigation.
 * Gateway and early meta supply the policies; embedded CSP is best-effort only.
 */
export { WIDGET_PLUGIN_NO_EGRESS_CSP } from '@vewport/shared-types';

interface PluginMount {
  bridge: WidgetPluginHostBridge | null;
  abort: AbortController | null;
  /** Identity of what is currently mounted, so a patch can no-op on no change. */
  key: string;
}

const mounts = new WeakMap<HTMLElement, PluginMount>();
const registryBindings = new WeakMap<HTMLElement, { obj: FabricObjectBase; opts: RenderOptions; unsubscribe: () => void }>();

function readElementData(
  obj: FabricObjectBase,
): WidgetPluginElementData | null {
  const raw = obj.data?.config as Partial<WidgetPluginElementData> | undefined;
  if (!raw || typeof raw.pluginId !== 'string' || raw.pluginId.length === 0) {
    return null;
  }
  return {
    pluginId: raw.pluginId,
    version: typeof raw.version === 'string' ? raw.version : '',
    config:
      raw.config && typeof raw.config === 'object'
        ? (raw.config as Record<string, unknown>)
        : {},
  };
}

function resolvePlugin(
  pluginId: string,
  opts: RenderOptions,
): PlayerWidgetPlugin | undefined {
  if (opts.orgWidgetPlugins !== undefined) return opts.orgWidgetPlugins.find((p) => p.id === pluginId);
  return getRegisteredWidgetPlugin(pluginId);
}

/** Stable identity for the current mount — remount only when it changes. */
function mountKey(
  data: WidgetPluginElementData,
  plugin: PlayerWidgetPlugin | undefined,
): string {
  return [
    data.pluginId,
    data.version,
    plugin?.entryUrl ?? '',
    plugin?.mode ?? 'missing',
    plugin?.deliveryProfile ?? 'legacy',
    JSON.stringify(plugin?.size),
    JSON.stringify(plugin?.dataNeeds),
    JSON.stringify(data.config),
  ].join('|');
}

function styleHostBase(el: HTMLElement): void {
  el.style.boxSizing = 'border-box';
  el.style.overflow = 'hidden';
  el.style.position = el.style.position || 'absolute';
}

/**
 * Host-drawn placeholder. Used for: an unresolved / missing plugin, and (the
 * fail-closed path) a sandboxed frame that never came up. NEVER a blank box.
 */
function drawPlaceholder(el: HTMLElement, title: string, note: string): void {
  el.replaceChildren();
  el.style.display = 'flex';
  el.style.flexDirection = 'column';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.gap = '6px';
  el.style.padding = '12px';
  el.style.textAlign = 'center';
  el.style.color = 'currentColor';
  el.style.border = '1px dashed';
  el.style.borderColor = 'currentColor';
  el.style.borderRadius = '8px';
  el.dataset.pluginState = 'placeholder';

  const titleEl = document.createElement('div');
  titleEl.style.fontSize = '14px';
  titleEl.style.fontWeight = '600';
  titleEl.style.opacity = '0.85';
  titleEl.textContent = title;

  const noteEl = document.createElement('div');
  noteEl.style.fontSize = '12px';
  noteEl.style.opacity = '0.55';
  noteEl.textContent = note;

  el.replaceChildren(titleEl, noteEl);
}

/**
 * Declarative render: a titled card with the element config as a key/value
 * list. No iframe, no plugin JS. `title` comes from a `title`/`name`/`heading`
 * config key when present, else the plugin slug.
 */
function drawDeclarative(
  el: HTMLElement,
  plugin: PlayerWidgetPlugin,
  config: Record<string, unknown>,
): void {
  el.replaceChildren();
  el.style.display = 'flex';
  el.style.flexDirection = 'column';
  el.style.gap = '6px';
  el.style.padding = '12px';
  el.style.color = 'currentColor';
  el.dataset.pluginState = 'declarative';

  const titleRaw =
    config.title ?? config.name ?? config.heading ?? plugin.slug;
  const title = document.createElement('div');
  title.dataset.pluginField = 'title';
  title.style.fontSize = '16px';
  title.style.fontWeight = '700';
  title.textContent = String(titleRaw);
  el.appendChild(title);

  for (const [key, value] of Object.entries(config)) {
    if (key === 'title' || key === 'name' || key === 'heading') continue;
    if (value === null || value === undefined || typeof value === 'object') {
      continue;
    }
    const row = document.createElement('div');
    row.dataset.pluginField = key;
    row.style.display = 'flex';
    row.style.justifyContent = 'space-between';
    row.style.gap = '12px';
    row.style.fontSize = '13px';

    const k = document.createElement('span');
    k.style.opacity = '0.6';
    k.textContent = key;
    const v = document.createElement('span');
    v.style.fontWeight = '500';
    v.textContent = String(value);

    row.append(k, v);
    el.appendChild(row);
  }
}

/**
 * Builds the host-side, SSRF-guarded data fetcher the bridge uses to push
 * `data` messages. Reuses the SAME widget-data route the built-in weather/rss
 * widgets use (`<base>/widgets/data/<kind>`, screen-token authed on the player,
 * user-JWT in the designer). The PLUGIN never fetches. Gated to the platform's
 * allowlisted data kinds. Returns undefined when the plugin declares no data
 * needs or the host has no auth (nothing to push).
 */
function buildDataFetcher(
  opts: RenderOptions,
  config: Record<string, unknown>,
  dataNeeds: readonly WidgetPluginDataKind[],
  signal: AbortSignal,
): ((dataKind: WidgetPluginDataKind) => Promise<unknown>) | undefined {
  if (dataNeeds.length === 0) return undefined;
  if (!opts.getAuthHeaders) return undefined;
  const base = (opts.widgetsApiBaseUrl ?? '/v1').replace(/\/+$/, '');

  return async (dataKind: WidgetPluginDataKind): Promise<unknown> => {
    const auth = opts.getAuthHeaders?.();
    if (!auth || Object.keys(auth).length === 0) throw new Error('Widget data authority is unavailable');
    // Gate: never fetch a kind outside the platform allowlist.
    if (!WIDGET_PLUGIN_DATA_KINDS.includes(dataKind)) {
      throw new Error('unsupported data kind: ' + dataKind);
    }
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(config)) {
      if (v === null || v === undefined || typeof v === 'object') continue;
      params.set(k, String(v));
    }
    const qs = params.toString();
    const url =
      base + '/widgets/data/' + (dataKind === 'dataSource' ? 'data-source' : dataKind) + (qs.length > 0 ? '?' + qs : '');
    signal.throwIfAborted();
    const res = await fetch(url, { headers: auth, signal });
    if (!res.ok) throw new Error('data fetch ' + String(res.status));
    const body = (await res.json()) as { data?: unknown };
    return body && typeof body === 'object' && 'data' in body
      ? body.data
      : body;
  };
}

function teardownMount(el: HTMLElement): void {
  const current = mounts.get(el);
  current?.abort?.abort();
  if (current?.bridge) {
    try {
      current.bridge.dispose();
    } catch {
      // best-effort
    }
  }
  mounts.delete(el);
}

function mountSandboxed(
  el: HTMLElement,
  plugin: PlayerWidgetPlugin,
  data: WidgetPluginElementData,
  opts: RenderOptions,
  key: string,
): void {
  el.replaceChildren();
  el.dataset.pluginState = 'sandboxed';

  const iframe = document.createElement('iframe');
  // The locked-down security surface — see I-36. Order matters only for
  // readability; the browser treats the token set as a set.
  iframe.setAttribute('sandbox', WIDGET_PLUGIN_IFRAME_SANDBOX);
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  // Best-effort backup; the dedicated gateway runtime policy and early meta
  // permit the blob child. The customer's own policy still denies nested frames.
  iframe.setAttribute('csp', WIDGET_PLUGIN_RUNTIME_CSP);
  // No explicit Permissions Policy feature grant.
  iframe.setAttribute('allow', '');
  iframe.style.position = 'absolute';
  iframe.style.inset = '0';
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.style.border = '0';
  iframe.title = plugin.slug;
  iframe.src = plugin.entryUrl;
  el.appendChild(iframe);

  const dataNeeds = plugin.dataNeeds ?? [];
  const abort = new AbortController();
  const bridge = createWidgetPluginHostBridge({
    iframe,
    config: data.config,
    size: plugin.size,
    theme: 'dark',
    dataNeeds,
    fetchData: buildDataFetcher(opts, data.config, dataNeeds, abort.signal),
    onReady: () => {
      el.dataset.pluginState = 'ready';
    },
    onFailure: (reason) => {
      // Fail-to-placeholder: blank the frame, draw a host placeholder.
      teardownMount(el);
      drawPlaceholder(el, plugin.slug, 'Widget unavailable');
      el.dataset.pluginState = 'failed';
      el.dataset.pluginFailReason = reason;
      opts.onAssetError?.(el.dataset.elementId ?? '', new Error(reason));
      // Re-establish an (empty) mount record keyed to the current identity so a
      // later identical patch does not thrash re-mounting the failed frame.
      mounts.set(el, { bridge: null, abort: null, key });
    },
  });

  mounts.set(el, { bridge, abort, key });
}

export function renderWidgetPluginElement(
  obj: FabricObjectBase,
  opts: RenderOptions,
): HTMLElement {
  const el = document.createElement('div');
  el.dataset.rendererType = 'widget-plugin';
  styleHostBase(el);
  patchWidgetPluginElement(el, obj, opts);
  return el;
}

export function patchWidgetPluginElement(
  el: HTMLElement,
  obj: FabricObjectBase,
  opts: RenderOptions,
): void {
  const binding = registryBindings.get(el);
  if (opts.orgWidgetPlugins === undefined) {
    if (binding) { binding.obj = obj; binding.opts = opts; }
    else {
      const unsubscribe = subscribeWidgetPluginRegistry(() => {
        const current = registryBindings.get(el);
        if (current) patchWidgetPluginElement(el, current.obj, current.opts);
      });
      registryBindings.set(el, { obj, opts, unsubscribe });
    }
  } else if (binding) {
    binding.unsubscribe();
    registryBindings.delete(el);
  }
  applyBox(el, resolveBox(obj));
  styleHostBase(el);

  const data = readElementData(obj);
  if (!data) {
    teardownMount(el);
    drawPlaceholder(el, 'Widget plugin', 'Not configured');
    return;
  }

  const plugin = resolvePlugin(data.pluginId, opts);
  const key = mountKey(data, plugin);
  const current = mounts.get(el);

  // No change since the last render — leave the live frame alone (remounting a
  // sandboxed frame on an unrelated transform patch would restart the plugin).
  if (current && current.key === key && el.dataset.pluginState) {
    return;
  }

  teardownMount(el);

  if (!plugin) {
    drawPlaceholder(el, data.pluginId, 'Plugin not installed');
    mounts.set(el, { bridge: null, abort: null, key });
    return;
  }

  if (plugin.mode === 'declarative') {
    drawDeclarative(el, plugin, data.config);
    mounts.set(el, { bridge: null, abort: null, key });
    return;
  }

  if (plugin.deliveryProfile !== 'isolated-v1') {
    drawPlaceholder(el, plugin.slug, plugin.deliveryProfile === 'gateway-required' ? 'Widget gateway required' : 'Re-import widget ZIP');
    mounts.set(el, { bridge: null, abort: null, key });
    return;
  }

  let runtimeUrl: URL;
  try { runtimeUrl = new URL(plugin.entryUrl); }
  catch {
    drawPlaceholder(el, plugin.slug, 'Widget delivery unavailable');
    mounts.set(el, { bridge: null, abort: null, key });
    return;
  }
  const secure = runtimeUrl.protocol === 'https:' || (runtimeUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(runtimeUrl.hostname));
  if (!secure || runtimeUrl.username || runtimeUrl.password || runtimeUrl.search || runtimeUrl.hash ||
      !/^\/m\/[A-Za-z0-9_-]+\/org\/[A-Za-z0-9_-]+\/widget-plugins\/[0-9a-f-]{36}\/runtime\/isolated-v1\.html$/.test(runtimeUrl.pathname)) {
    drawPlaceholder(el, plugin.slug, 'Widget delivery unavailable');
    mounts.set(el, { bridge: null, abort: null, key });
    return;
  }

  mountSandboxed(el, plugin, data, opts, key);
}

export function disposeWidgetPluginElement(el: HTMLElement): void {
  registryBindings.get(el)?.unsubscribe();
  registryBindings.delete(el);
  teardownMount(el);
  el.replaceChildren();
}
