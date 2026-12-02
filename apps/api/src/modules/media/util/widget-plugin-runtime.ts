import {
  WIDGET_PLUGIN_BRIDGE_CONTRACT,
  WIDGET_PLUGIN_RUNTIME_CSP,
  validateWidgetPluginBridgeMessage,
} from '@vewport/shared-types';

/** Platform-owned document. Customer bytes enter only as base64, never executable outer markup. */
export function buildWidgetPluginRuntime(prepared: Buffer): Buffer {
  const payload = prepared.toString('base64');
  const script = `
(() => {
  'use strict';
  const contract = ${JSON.stringify(WIDGET_PLUGIN_BRIDGE_CONTRACT)};
  const valid = (${validateWidgetPluginBridgeMessage.toString()});
  const child = document.createElement('iframe');
  child.setAttribute('sandbox', 'allow-scripts');
  child.setAttribute('referrerpolicy', 'no-referrer');
  child.setAttribute('allow', '');
  child.title = 'Widget content';
  let url = null, disposed = false, loaded = false, ready = false;
  let windowStart = performance.now(), received = 0;
  const send = message => parent.postMessage(message, '*');
  function cleanup() {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('message', onMessage);
    window.removeEventListener('pagehide', cleanup);
    child.removeEventListener('load', onLoad);
    child.remove();
    if (url !== null) { URL.revokeObjectURL(url); url = null; }
  }
  function fail(reason) {
    if (disposed) return;
    cleanup();
    send({channel:contract.channel,v:contract.version,type:'error',message:reason});
  }
  function onLoad() {
    if (loaded) fail('Widget navigation refused');
    loaded = true;
  }
  function onMessage(event) {
    if (disposed) return;
    if (event.source === parent) {
      if (!valid(event.data, 'host', contract)) return;
      if (event.data.type === 'dispose') { cleanup(); return; }
      if (ready) child.contentWindow?.postMessage(event.data, '*');
      return;
    }
    if (event.source !== child.contentWindow) return;
    const now = performance.now();
    if (now - windowStart >= 1000) { windowStart = now; received = 0; }
    if (++received > contract.maxFrameMessagesPerSecond) { fail('Widget message rate exceeded'); return; }
    if (!valid(event.data, 'frame', contract)) return;
    if (event.data.type === 'ready') {
      if (ready) return;
      ready = true;
    } else if (!ready && event.data.type !== 'error') return;
    if (event.data.type === 'error') { fail('Widget reported an error'); return; }
    send(event.data);
  }
  window.addEventListener('message', onMessage);
  window.addEventListener('pagehide', cleanup);
  child.addEventListener('load', onLoad);
  try {
    const bytes = Uint8Array.from(atob('${payload}'), char => char.charCodeAt(0));
    url = URL.createObjectURL(new Blob([bytes], {type:'text/html'}));
    child.src = url;
    document.body.append(child);
  } catch { fail('Widget content unavailable'); }
})();`;
  // The trusted source has no customer interpolation except base64; escape the
  // script delimiter defensively if the shared validator gains a literal later.
  const safeScript = script.replace(/<\/script/gi, '<\\/script');
  return Buffer.from('<!doctype html><html><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' + WIDGET_PLUGIN_RUNTIME_CSP + '">' +
    '<style>html,body,iframe{margin:0;width:100%;height:100%;border:0;overflow:hidden}</style>' +
    '</head><body><script>' + safeScript + '</script></body></html>');
}
