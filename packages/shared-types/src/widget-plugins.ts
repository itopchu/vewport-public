/**
 * Third-party widget plugins (ADR 183).
 *
 * A widget plugin is an operator-installed, ORG-PRIVATE mini-app that renders
 * inside a locked-down `<iframe sandbox="allow-scripts">` on the player (see
 * SECURITY.md I-36) — or, in `declarative` mode, as a host-drawn template with
 * NO third-party JS at all. The plugin bundle is a `.zip` (manifest.json + an
 * entry `index.html` + assets) unpacked at ingest into content-addressed media
 * objects. A server-owned runtime at a stable `/m/<token>/…` gateway URL owns
 * the opaque customer child; original/unpacked customer documents never select
 * that runtime policy. Old unmarked delivery is refused until reimport.
 *
 * These types are the cross-boundary contract consumed by:
 *   - SW1 (api): validation + storage + CRUD + PlayerConfig projection.
 *   - SW2 (renderer/player/kiosk): the iframe host + versioned postMessage bridge.
 *   - SW3 (web/design-engine): the management surface + host-rendered config form.
 */

/** The manifest apiVersion this platform understands. Bump on a breaking change. */
export const WIDGET_PLUGIN_API_VERSION = 1 as const;

/** Customer-child policy. The trusted parent's frame-src also contains child navigation. */
export const WIDGET_PLUGIN_NO_EGRESS_CSP = [
  "default-src 'none'", "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'unsafe-inline'", 'img-src data: blob:', 'font-src data:',
  "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');

/** Applied ONLY to platform-authored runtime documents, never customer assets. */
export const WIDGET_PLUGIN_RUNTIME_CSP = WIDGET_PLUGIN_NO_EGRESS_CSP.replace("frame-src 'none'", 'frame-src blob:');
export const WIDGET_PLUGIN_RUNTIME_ENTRY = '__vewport__/isolated-v1.html';
export const WIDGET_PLUGIN_RUNTIME_KEY_SUFFIX = 'runtime/isolated-v1.html';
export type WidgetPluginDeliveryProfile = 'isolated-v1' | 'reinstall-required' | 'gateway-required';

/** How a plugin renders. */
export type WidgetPluginMode = 'sandboxed' | 'declarative';

/** Lifecycle of an installed plugin. Only `active` plugins ship to players. */
export type WidgetPluginStatus = 'draft' | 'active' | 'disabled';

/**
 * The kinds of live data a plugin may declare it needs. The HOST fetches these
 * (never the plugin) through the SSRF-guarded I-35 proxy and pushes the payload
 * over the bridge. Anything outside this allowlist is REJECTED at ingest.
 */
export type WidgetPluginDataKind =
  | 'weather'
  | 'rss'
  | 'calendar'
  | 'dataSource';

/** Every data kind the platform will proxy — the ingest-time allowlist. */
export const WIDGET_PLUGIN_DATA_KINDS: readonly WidgetPluginDataKind[] = [
  'weather',
  'rss',
  'calendar',
  'dataSource',
] as const;

/**
 * Optional capabilities a manifest may request. Deliberately tiny: the iframe
 * sandbox is the real control (I-36), so a permission is at most a UI hint, never
 * a grant of network/DOM access. Anything outside this set is REJECTED at ingest.
 */
export type WidgetPluginPermission = 'theme' | 'size';

/** Every permission the platform recognises — the ingest-time allowlist. */
export const WIDGET_PLUGIN_PERMISSIONS: readonly WidgetPluginPermission[] = [
  'theme',
  'size',
] as const;

/** A single form field the HOST renders in the designer config panel. */
export interface WidgetPluginConfigField {
  /** Config key this field writes into `WidgetPluginElementData.config`. */
  key: string;
  /** Human label shown next to the input. */
  label: string;
  /** Input kind the host renders (NO plugin JS runs in the dashboard). */
  type: 'text' | 'number' | 'boolean' | 'select' | 'color' | 'url';
  /** Optional default value seeded when the element is first placed. */
  default?: string | number | boolean;
  /** Options for a `select` field ({ value, label }); ignored otherwise. */
  options?: Array<{ value: string; label: string }>;
  /** Whether the field must be filled before the config is considered valid. */
  required?: boolean;
}

/** The manifest.json shipped inside a plugin bundle. */
export interface WidgetPluginManifest {
  /** Must equal {@link WIDGET_PLUGIN_API_VERSION}. */
  apiVersion: 1;
  /** Author-chosen stable id (slug source). */
  id: string;
  /** Display name. */
  name: string;
  /** Semver-ish version string. */
  version: string;
  /** Entry HTML file, relative to the bundle root (e.g. `index.html`). */
  entry: string;
  /** Natural pixel size of the plugin element. */
  size: { w: number; h: number };
  /** Render mode. `sandboxed` requires `entry`; `declarative` is host-drawn. */
  mode: WidgetPluginMode;
  /** Fields the host renders as the designer config form. */
  configSchema: WidgetPluginConfigField[];
  /** Live-data kinds the host must proxy to the plugin (allowlisted). */
  dataNeeds?: WidgetPluginDataKind[];
  /** Requested capabilities (allowlisted; advisory only — sandbox is the control). */
  permissions?: WidgetPluginPermission[];
}

/**
 * DTO returned by `/v1/widget-plugins` and used by the designer palette. The
 * `bundleUrl` is the entry HTML's stable token-gateway URL (empty for a
 * declarative plugin that has no bundle).
 */
export interface WidgetPlugin {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  version: string;
  status: WidgetPluginStatus;
  manifest: WidgetPluginManifest;
  bundleUrl: string;
  size: { w: number; h: number };
  mode: WidgetPluginMode;
  dataNeeds: WidgetPluginDataKind[];
  /** Absent on old API/cache entries; sandboxed execution then requires reimport. */
  deliveryProfile?: WidgetPluginDeliveryProfile;
  createdAt: string;
  updatedAt: string;
}

/**
 * The per-plugin projection carried on the player config (`orgWidgetPlugins`).
 * Deliberately NARROW: only what the player needs to mount + drive a plugin at
 * render time — NO `configSchema` (that is authoring-only). ETag-stable
 * (id + version + entryUrl), no presign churn (token `/m/` path).
 */
export interface PlayerWidgetPlugin {
  id: string;
  slug: string;
  version: string;
  /** Trusted runtime token-gateway URL; empty when reinstall/gateway setup is required. */
  entryUrl: string;
  mode: WidgetPluginMode;
  size: { w: number; h: number };
  dataNeeds: WidgetPluginDataKind[];
  /** Absent means legacy. The renderer must not execute a legacy sandboxed entry. */
  deliveryProfile?: WidgetPluginDeliveryProfile;
}

/**
 * Fabric element payload (persisted under `fabricObject.data.config`) for a
 * placed plugin element. Binds a canvas element to an installed plugin + its
 * operator-entered configuration.
 */
export interface WidgetPluginElementData {
  pluginId: string;
  version: string;
  config: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Versioned postMessage bridge (SW2 consumes these). Every message is tagged
// with a `channel` + `v` so the host and frame can reject anything foreign.
// ---------------------------------------------------------------------------

/** Channel tag stamped on every bridge message in BOTH directions. */
export const WIDGET_PLUGIN_BRIDGE_CHANNEL = 'vewport-widget-plugin' as const;

/** Bridge protocol version. */
export const WIDGET_PLUGIN_BRIDGE_VERSION = 1 as const;

/** Fields common to every bridge message. */
interface WidgetPluginBridgeEnvelope {
  channel: typeof WIDGET_PLUGIN_BRIDGE_CHANNEL;
  v: 1;
}

/** Messages the HOST (player/preview) sends INTO the plugin iframe. */
export type WidgetPluginHostMessage = WidgetPluginBridgeEnvelope &
  (
    | {
        type: 'init';
        config: Record<string, unknown>;
        size: { w: number; h: number };
        theme: 'light' | 'dark';
      }
    | {
        type: 'data';
        dataKind: WidgetPluginDataKind;
        payload: unknown;
      }
    | { type: 'ping' }
    | { type: 'dispose' }
  );

/** Messages the plugin iframe sends OUT to the host. */
export type WidgetPluginFrameMessage = WidgetPluginBridgeEnvelope &
  (
    | { type: 'ready' }
    | { type: 'pong' }
    | { type: 'error'; message: string }
  );

/** Fixed v1 transport contract; these bounds do not cap browser structured-clone cost. */
export const WIDGET_PLUGIN_BRIDGE_CONTRACT = {
  channel: WIDGET_PLUGIN_BRIDGE_CHANNEL,
  version: WIDGET_PLUGIN_BRIDGE_VERSION,
  dataKinds: WIDGET_PLUGIN_DATA_KINDS,
  maxBytes: 256 * 1024,
  maxNodes: 4096,
  maxDepth: 16,
  maxErrorLength: 1024,
  maxFrameMessagesPerSecond: 60,
} as const;

/**
 * Self-contained so the API can embed this exact validator in its trusted relay.
 * Keep imports/module globals outside the body: serialized runtime uses only the
 * explicit contract and standard JS globals. JSON-shaped payloads only.
 */
export function validateWidgetPluginBridgeMessage(
  value: unknown,
  direction: 'host' | 'frame',
  contract: typeof WIDGET_PLUGIN_BRIDGE_CONTRACT,
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  if (message.channel !== contract.channel || message.v !== contract.version) return false;
  let keys: readonly string[];
  if (direction === 'frame') {
    if (message.type === 'ready' || message.type === 'pong') keys = ['channel', 'v', 'type'];
    else if (message.type === 'error' && typeof message.message === 'string' && message.message.length <= contract.maxErrorLength) keys = ['channel', 'v', 'type', 'message'];
    else return false;
  } else if (message.type === 'ping' || message.type === 'dispose') keys = ['channel', 'v', 'type'];
  else if (message.type === 'init') {
    const size = message.size as Record<string, unknown> | null;
    if (!message.config || typeof message.config !== 'object' || Array.isArray(message.config) ||
        !size || typeof size !== 'object' || Array.isArray(size) || Object.keys(size).length !== 2 ||
        typeof size.w !== 'number' || !Number.isFinite(size.w) || size.w <= 0 ||
        typeof size.h !== 'number' || !Number.isFinite(size.h) || size.h <= 0 ||
        (message.theme !== 'light' && message.theme !== 'dark')) return false;
    keys = ['channel', 'v', 'type', 'config', 'size', 'theme'];
  } else if (message.type === 'data' && contract.dataKinds.some(kind => kind === message.dataKind) && 'payload' in message) keys = ['channel', 'v', 'type', 'dataKind', 'payload'];
  else return false;
  const actualKeys = Object.keys(message);
  if (actualKeys.length !== keys.length || actualKeys.some(key => !keys.includes(key))) return false;
  let bytes = 0;
  let nodes = 0;
  const ancestors = new Set<object>();
  const addString = (text: string): boolean => {
    if (text.length > contract.maxBytes) return false;
    bytes += new TextEncoder().encode(JSON.stringify(text)).length;
    return bytes <= contract.maxBytes;
  };
  const visit = (item: unknown, depth: number): boolean => {
    if (++nodes > contract.maxNodes || depth > contract.maxDepth || bytes > contract.maxBytes) return false;
    if (typeof item === 'string') return addString(item);
    if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) {
      bytes += String(item).length;
      return bytes <= contract.maxBytes;
    }
    if (!item || typeof item !== 'object' || ancestors.has(item)) return false;
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false;
    ancestors.add(item);
    bytes += 2;
    for (const key of Object.keys(item)) {
      if (++bytes > contract.maxBytes || (!Array.isArray(item) && (!addString(key) || ++bytes > contract.maxBytes)) ||
          !visit((item as Record<string, unknown>)[key], depth + 1)) return false;
    }
    ancestors.delete(item);
    return bytes <= contract.maxBytes;
  };
  return visit(message, 0);
}
