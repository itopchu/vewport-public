import {
  WIDGET_PLUGIN_BRIDGE_CHANNEL,
  WIDGET_PLUGIN_BRIDGE_VERSION,
  WIDGET_PLUGIN_BRIDGE_CONTRACT,
  validateWidgetPluginBridgeMessage,
  type WidgetPluginDataKind,
  type WidgetPluginFrameMessage,
  type WidgetPluginHostMessage,
} from '@vewport/shared-types';

/**
 * Host side of the versioned `postMessage` bridge to a third-party widget-plugin
 * iframe (ADR 183 / SW2). Reused by both the player and the kiosk — never fork.
 *
 * Security (see SECURITY.md I-36): the iframe runs `sandbox="allow-scripts"`
 * (NO `allow-same-origin`), so it has an OPAQUE origin. `event.origin` is
 * therefore `"null"` and useless for authenticating a message — instead EVERY
 * inbound message is verified by SOURCE IDENTITY (`event.source ===
 * iframe.contentWindow`) plus the channel tag + protocol version. Anything else
 * is ignored. The host only ever SENDS non-secret data (the operator-entered
 * config + host-proxied data); the screen token never crosses the bridge.
 *
 * Fail-to-placeholder: if the frame never signals `ready` within
 * `readyTimeoutMs`, misses a heartbeat `pong`, or sends `error`, `onFailure`
 * fires exactly once and the host blanks the iframe for a drawn placeholder —
 * never a blank box.
 */
export interface WidgetPluginHostBridgeOptions {
  /** The sandboxed plugin iframe. Must already be in the DOM (or about to be). */
  iframe: HTMLIFrameElement;
  /** Operator-entered plugin config, sent verbatim in `init`. */
  config: Record<string, unknown>;
  /** Natural plugin size, sent in `init`. */
  size: { w: number; h: number };
  /** Host theme, sent in `init`. */
  theme: 'light' | 'dark';
  /**
   * Called at most once when the frame fails to come up or dies: no `ready`
   * in time, a missed heartbeat, or an `error` message. The host swaps to a
   * placeholder. The reason string is diagnostic only.
   */
  onFailure: (reason: string) => void;
  /** Fired once when the frame reports `ready` (before `init` is sent). */
  onReady?: () => void;
  /**
   * Live-data kinds this plugin declared (allowlisted upstream). The host
   * fetches each via {@link WidgetPluginHostBridgeOptions.fetchData} and pushes
   * a `data` message on the cadence — the plugin NEVER fetches (I-36).
   */
  dataNeeds?: readonly WidgetPluginDataKind[];
  /**
   * Host-side, SSRF-guarded fetch for one data kind. Resolves the payload the
   * host pushes to the plugin; rejects/throws are swallowed (the plugin simply
   * gets no update this tick). Absent ⇒ no data is pushed.
   */
  fetchData?: (dataKind: WidgetPluginDataKind) => Promise<unknown>;
  /** ms to wait for `ready` before failing. Default 3000. */
  readyTimeoutMs?: number;
  /** Heartbeat `ping` interval ms. Default 5000. */
  heartbeatMs?: number;
  /** Live-data refresh cadence ms. Default 600000 (10 min). */
  dataRefreshMs?: number;
}

export interface WidgetPluginHostBridge {
  /** Detach the listener + all timers. Safe to call more than once. */
  dispose(): void;
}

const DEFAULT_READY_TIMEOUT_MS = 3000;
const DEFAULT_HEARTBEAT_MS = 5000;
const DEFAULT_DATA_REFRESH_MS = 600_000;

function isFrameMessage(value: unknown): value is WidgetPluginFrameMessage {
  return validateWidgetPluginBridgeMessage(value, 'frame', WIDGET_PLUGIN_BRIDGE_CONTRACT);
}

export function createWidgetPluginHostBridge(
  opts: WidgetPluginHostBridgeOptions,
): WidgetPluginHostBridge {
  const {
    iframe,
    config,
    size,
    theme,
    onFailure,
    onReady,
    dataNeeds,
    fetchData,
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    dataRefreshMs = DEFAULT_DATA_REFRESH_MS,
  } = opts;

  let disposed = false;
  let ready = false;
  let failed = false;
  let readyTimer: number | null = null;
  let heartbeatTimer: number | null = null;
  let dataTimer: number | null = null;
  let awaitingPong = false;

  function clearTimers(): void {
    if (readyTimer !== null) window.clearTimeout(readyTimer);
    if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
    if (dataTimer !== null) window.clearInterval(dataTimer);
    readyTimer = null;
    heartbeatTimer = null;
    dataTimer = null;
  }

  function post(message: WidgetPluginHostMessage): void {
    if (disposed) return;
    if (!validateWidgetPluginBridgeMessage(message, 'host', WIDGET_PLUGIN_BRIDGE_CONTRACT)) {
      fail('Widget message exceeds the v1 shape or size limit');
      return;
    }
    const target = iframe.contentWindow;
    if (!target) return;
    // Opaque-origin sandbox: the frame has no nameable origin, so targetOrigin
    // must be '*'. Safe — we never send a secret over the bridge (I-36).
    target.postMessage(message, '*');
  }

  function fail(reason: string): void {
    if (failed || disposed) return;
    failed = true;
    clearTimers();
    onFailure(reason);
  }

  function pushData(): void {
    if (!fetchData || !dataNeeds || dataNeeds.length === 0) return;
    for (const dataKind of dataNeeds) {
      void fetchData(dataKind)
        .then((payload) => {
          if (disposed || failed || !ready) return;
          post({
            channel: WIDGET_PLUGIN_BRIDGE_CHANNEL,
            v: WIDGET_PLUGIN_BRIDGE_VERSION,
            type: 'data',
            dataKind,
            payload,
          });
        })
        .catch(() => {
          // A failed proxy fetch is non-fatal: the plugin keeps its last data.
        });
    }
  }

  function onFrameReady(): void {
    if (ready || failed || disposed) return;
    ready = true;
    if (readyTimer !== null) {
      window.clearTimeout(readyTimer);
      readyTimer = null;
    }
    onReady?.();
    post({
      channel: WIDGET_PLUGIN_BRIDGE_CHANNEL,
      v: WIDGET_PLUGIN_BRIDGE_VERSION,
      type: 'init',
      config,
      size,
      theme,
    });
    if (disposed || failed) return;

    // Heartbeat: every tick we require the previous ping to have been answered.
    awaitingPong = false;
    heartbeatTimer = window.setInterval(() => {
      if (disposed || failed) return;
      if (awaitingPong) {
        fail('heartbeat missed (no pong)');
        return;
      }
      awaitingPong = true;
      post({
        channel: WIDGET_PLUGIN_BRIDGE_CHANNEL,
        v: WIDGET_PLUGIN_BRIDGE_VERSION,
        type: 'ping',
      });
    }, heartbeatMs);

    // Live data: push immediately, then on cadence.
    if (fetchData && dataNeeds && dataNeeds.length > 0) {
      pushData();
      dataTimer = window.setInterval(() => {
        pushData();
      }, dataRefreshMs);
    }
  }

  function onMessage(event: MessageEvent): void {
    if (disposed || failed) return;
    // SOURCE-IDENTITY check — the opaque sandbox makes `event.origin` unusable,
    // so we bind trust to the exact frame window we created.
    if (event.source !== iframe.contentWindow) return;
    if (!isFrameMessage(event.data)) return;
    const msg = event.data;
    switch (msg.type) {
      case 'ready':
        onFrameReady();
        break;
      case 'pong':
        awaitingPong = false;
        break;
      case 'error':
        fail('plugin error: ' + (msg.message || 'unknown'));
        break;
      default:
        break;
    }
  }

  window.addEventListener('message', onMessage);
  readyTimer = window.setTimeout(() => {
    if (!ready) fail('no ready within ' + String(readyTimeoutMs) + 'ms');
  }, readyTimeoutMs);

  return {
    dispose(): void {
      if (disposed) return;
      post({ channel: WIDGET_PLUGIN_BRIDGE_CHANNEL, v: WIDGET_PLUGIN_BRIDGE_VERSION, type: 'dispose' });
      disposed = true;
      clearTimers();
      window.removeEventListener('message', onMessage);
    },
  };
}
