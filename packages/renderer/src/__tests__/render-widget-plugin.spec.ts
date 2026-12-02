import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WIDGET_PLUGIN_BRIDGE_CHANNEL,
  WIDGET_PLUGIN_BRIDGE_VERSION,
  type PlayerWidgetPlugin,
} from '@vewport/shared-types';
import type { FabricObject } from '../types';
import { renderDesignToDOM } from '../render';
import {
  createWidgetPluginHostBridge,
  WIDGET_PLUGIN_IFRAME_SANDBOX,
} from '../index';
import {
  __resetWidgetPluginsForTests,
  registerWidgetPlugins,
} from '../widget-plugin-registry';
import { makeDesign, mountContainer } from './fixtures';

/**
 * ADR 183 / SW2 — the third-party widget-plugin render arm + host bridge.
 * The sandbox + no-egress iframe is the load-bearing security control
 * (SECURITY.md I-36); these tests pin the exact locked-down surface, the
 * source-identity message verification, the fail-to-placeholder watchdog, and
 * the declarative (no-iframe) fast path.
 */

function pluginElement(
  overrides: {
    id: string;
    pluginId: string;
    version?: string;
    config?: Record<string, unknown>;
  },
): FabricObject {
  return {
    type: 'Rect',
    left: 0,
    top: 0,
    width: 300,
    height: 200,
    angle: 0,
    opacity: 1,
    data: {
      id: overrides.id,
      elementType: 'widget_plugin' as never,
      config: {
        pluginId: overrides.pluginId,
        version: overrides.version ?? '1.0.0',
        config: overrides.config ?? {},
      },
    },
  } as FabricObject;
}

const sandboxedPlugin: PlayerWidgetPlugin = {
  id: 'plg-1',
  slug: 'ticker',
  version: '1.0.0',
  entryUrl: 'https://cdn.example.com/m/tok/org/fixture-org/widget-plugins/00000000-0000-4000-8000-000000000001/runtime/isolated-v1.html',
  deliveryProfile: 'isolated-v1',
  mode: 'sandboxed',
  size: { w: 300, h: 200 },
  dataNeeds: [],
};

const declarativePlugin: PlayerWidgetPlugin = {
  id: 'plg-2',
  slug: 'kv-card',
  version: '1.0.0',
  entryUrl: '',
  mode: 'declarative',
  size: { w: 300, h: 200 },
  dataNeeds: [],
};

describe('Widget catalogue and proxy scope', () => {
  it('does not execute legacy, unmarked, unavailable or forged runtime URLs', () => {
    const invalid: PlayerWidgetPlugin[] = [
      { ...sandboxedPlugin, deliveryProfile: undefined },
      { ...sandboxedPlugin, deliveryProfile: 'reinstall-required' },
      { ...sandboxedPlugin, deliveryProfile: 'gateway-required', entryUrl: '' },
      { ...sandboxedPlugin, entryUrl: sandboxedPlugin.entryUrl.replace('/runtime/', '/assets/runtime/') },
      { ...sandboxedPlugin, entryUrl: 'data:text/html,<script>parent.postMessage(1)</script>' },
    ];
    for (const plugin of invalid) {
      const mount = mountContainer();
      const handle = renderDesignToDOM(makeDesign(300, 200, [pluginElement({ id: 'e1', pluginId: plugin.id })]), mount, { orgWidgetPlugins: [plugin] });
      expect(mount.querySelector('iframe')).toBeNull();
      handle.dispose(); mount.remove();
    }
  });

  it('updates a live player mount on replacement/disable while explicit previews stay scoped', () => {
    registerWidgetPlugins([sandboxedPlugin]);
    const mount = mountContainer();
    const preview = mountContainer();
    const design = makeDesign(300, 200, [pluginElement({ id: 'e1', pluginId: sandboxedPlugin.id })]);
    const playerHandle = renderDesignToDOM(design, mount);
    const previewHandle = renderDesignToDOM(design, preview, { orgWidgetPlugins: [sandboxedPlugin] });
    const original = mount.querySelector('iframe');
    const previewFrame = preview.querySelector('iframe');
    registerWidgetPlugins([{ ...sandboxedPlugin }]);
    expect(mount.querySelector('iframe')).toBe(original);
    const replaced = { ...sandboxedPlugin, entryUrl: sandboxedPlugin.entryUrl.replace('000000000001/', '000000000002/') };
    registerWidgetPlugins([replaced]);
    expect(original?.isConnected).toBe(false);
    expect(mount.querySelector('iframe')?.src).toBe(replaced.entryUrl);
    expect(preview.querySelector('iframe')).toBe(previewFrame);
    registerWidgetPlugins([]);
    expect(mount.querySelector('iframe')).toBeNull();
    expect(mount.textContent).toContain('Plugin not installed');
    playerHandle.dispose(); previewHandle.dispose();
    registerWidgetPlugins([sandboxedPlugin]);
    expect(mount.childElementCount).toBe(0);
    mount.remove(); preview.remove();
  });

  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); __resetWidgetPluginsForTests(); });

  it('treats an explicitly empty preview catalogue as authoritative', () => {
    registerWidgetPlugins([sandboxedPlugin]);
    const mount = mountContainer();
    const handle = renderDesignToDOM(makeDesign(300, 200, [pluginElement({ id: 'e1', pluginId: 'plg-1' })]), mount, { orgWidgetPlugins: [] });
    expect(mount.querySelector('iframe')).toBeNull();
    expect(mount.textContent).toContain('Plugin not installed');
    handle.dispose(); mount.remove();
  });

  it.each(['/v1', '/v1/player'])('maps dataSource to the guarded data-source route under %s and aborts on disposal', async (base) => {
    const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ data: { columns: ['value'], rows: [['fixture']] } }) }));
    vi.stubGlobal('fetch', fetcher);
    const mount = mountContainer();
    const handle = renderDesignToDOM(makeDesign(300, 200, [pluginElement({ id: 'e1', pluginId: 'plg-1', config: { dataSourceId: 'fixture-source' } })]), mount, {
      orgWidgetPlugins: [{ ...sandboxedPlugin, dataNeeds: ['dataSource'] }], widgetsApiBaseUrl: base,
      getAuthHeaders: () => base.endsWith('player') ? { 'X-Screen-Token': 'fixture-only' } : { Authorization: 'Bearer fixture-only', 'X-Org-Id': 'fixture-org' },
    });
    const iframe = mount.querySelector('iframe')!;
    window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: {
      channel: WIDGET_PLUGIN_BRIDGE_CHANNEL, v: WIDGET_PLUGIN_BRIDGE_VERSION, type: 'ready',
    } }));
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(base + '/widgets/data/data-source?dataSourceId=fixture-source');
    expect(init.headers).toEqual(base.endsWith('player') ? { 'X-Screen-Token': 'fixture-only' } : { Authorization: 'Bearer fixture-only', 'X-Org-Id': 'fixture-org' });
    expect(init.signal?.aborted).toBe(false);
    handle.dispose();
    expect(init.signal?.aborted).toBe(true);
    mount.remove();
  });

  it('reads current authority on every data refresh and stops requests after the org fence closes', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ data: {} }) }));
    vi.stubGlobal('fetch', fetcher);
    let headers: Record<string, string> = { Authorization: 'Bearer fixture-old' };
    const mount = mountContainer();
    const handle = renderDesignToDOM(makeDesign(300, 200, [pluginElement({ id: 'e1', pluginId: 'plg-1', config: { dataSourceId: 'source' } })]), mount, {
      orgWidgetPlugins: [{ ...sandboxedPlugin, dataNeeds: ['dataSource'] }], getAuthHeaders: () => headers,
    });
    const frame = mount.querySelector('iframe')!;
    const message = (type: string): void => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { channel: WIDGET_PLUGIN_BRIDGE_CHANNEL, v: 1, type } })); };
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((value: unknown) => {
      if (value && typeof value === 'object' && 'type' in value && value.type === 'ping') message('pong');
    });
    message('ready');
    headers = { Authorization: 'Bearer fixture-refreshed' };
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const init = fetcher.mock.calls[1] as unknown as [string, RequestInit];
    expect(init[1].headers).toEqual(headers);
    headers = {};
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    handle.dispose(); post.mockRestore(); mount.remove();
  });
});

describe('WIDGET_PLUGIN render arm', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    __resetWidgetPluginsForTests();
    mount = mountContainer();
  });

  afterEach(() => {
    __resetWidgetPluginsForTests();
    mount.remove();
    vi.useRealTimers();
  });

  it('(a) sandboxed: mounts an iframe with the exact locked sandbox token set — never allow-same-origin', () => {
    const design = makeDesign(300, 200, [
      pluginElement({ id: 'e1', pluginId: 'plg-1' }),
    ]);
    const handle = renderDesignToDOM(design, mount, {
      orgWidgetPlugins: [sandboxedPlugin],
    });

    const iframe = mount.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('sandbox')).toBe(WIDGET_PLUGIN_IFRAME_SANDBOX);
    expect(WIDGET_PLUGIN_IFRAME_SANDBOX).toBe('allow-scripts');

    const sandbox = iframe?.getAttribute('sandbox') ?? '';
    for (const forbidden of [
      'allow-same-origin',
      'allow-popups',
      'allow-forms',
      'allow-modals',
      'allow-top-navigation',
    ]) {
      expect(sandbox).not.toContain(forbidden);
    }
    expect(iframe?.getAttribute('referrerpolicy')).toBe('no-referrer');
    // no-egress CSP carries connect-src 'none' (the load-bearing line).
    expect(iframe?.getAttribute('csp')).toContain("connect-src 'none'");
    expect(iframe?.getAttribute('src')).toBe(sandboxedPlugin.entryUrl);

    handle.dispose();
  });

  it('(a2) resolves the plugin from the process registry when not passed via opts', () => {
    registerWidgetPlugins([sandboxedPlugin]);
    const design = makeDesign(300, 200, [
      pluginElement({ id: 'e1', pluginId: 'plg-1' }),
    ]);
    const handle = renderDesignToDOM(design, mount);
    expect(mount.querySelector('iframe')).not.toBeNull();
    handle.dispose();
  });

  it('(b) bridge ignores a message from a non-matching source and accepts only the real frame', () => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    document.body.appendChild(iframe);
    const win = iframe.contentWindow;
    expect(win).not.toBeNull();
    const postSpy = vi.spyOn(win as Window, 'postMessage');

    const onReady = vi.fn();
    const bridge = createWidgetPluginHostBridge({
      iframe,
      config: { a: 1 },
      size: { w: 10, h: 10 },
      theme: 'dark',
      onReady,
      onFailure: vi.fn(),
    });

    // Foreign source (null !== iframe.contentWindow) — must be ignored.
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          channel: WIDGET_PLUGIN_BRIDGE_CHANNEL,
          v: WIDGET_PLUGIN_BRIDGE_VERSION,
          type: 'ready',
        },
        source: null,
      }),
    );
    expect(onReady).not.toHaveBeenCalled();
    expect(postSpy).not.toHaveBeenCalled();

    // Real frame source — accepted; host replies with init.
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          channel: WIDGET_PLUGIN_BRIDGE_CHANNEL,
          v: WIDGET_PLUGIN_BRIDGE_VERSION,
          type: 'ready',
        },
        source: win,
      }),
    );
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'init', config: { a: 1 } }),
      '*',
    );

    bridge.dispose();
    iframe.remove();
  });

  it('(b2) bridge ignores a wrong-channel / wrong-version message from the real frame', () => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    document.body.appendChild(iframe);
    const win = iframe.contentWindow as Window;
    const onReady = vi.fn();
    const bridge = createWidgetPluginHostBridge({
      iframe,
      config: {},
      size: { w: 10, h: 10 },
      theme: 'dark',
      onReady,
      onFailure: vi.fn(),
    });

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { channel: 'not-vewport', v: 1, type: 'ready' },
        source: win,
      }),
    );
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { channel: WIDGET_PLUGIN_BRIDGE_CHANNEL, v: 99, type: 'ready' },
        source: win,
      }),
    );
    expect(onReady).not.toHaveBeenCalled();

    bridge.dispose();
    iframe.remove();
  });

  it('(c) watchdog: swaps to a host placeholder when no ready arrives in time', () => {
    vi.useFakeTimers();
    const design = makeDesign(300, 200, [
      pluginElement({ id: 'e1', pluginId: 'plg-1' }),
    ]);
    const handle = renderDesignToDOM(design, mount, {
      orgWidgetPlugins: [sandboxedPlugin],
    });

    // Frame is up but silent.
    expect(mount.querySelector('iframe')).not.toBeNull();

    // Advance past the 3s ready watchdog.
    vi.advanceTimersByTime(3500);

    // Fail-to-placeholder: iframe gone, drawn placeholder present.
    expect(mount.querySelector('iframe')).toBeNull();
    const host = mount.querySelector(
      '[data-renderer-type="widget-plugin"]',
    ) as HTMLElement | null;
    expect(host?.dataset.pluginState).toBe('failed');
    expect(host?.textContent).toContain('Widget unavailable');

    handle.dispose();
  });

  it('(d) declarative: renders the host template with NO iframe', () => {
    const design = makeDesign(300, 200, [
      pluginElement({
        id: 'e1',
        pluginId: 'plg-2',
        config: { title: 'Sales', region: 'EU' },
      }),
    ]);
    const handle = renderDesignToDOM(design, mount, {
      orgWidgetPlugins: [declarativePlugin],
    });

    expect(mount.querySelector('iframe')).toBeNull();
    const host = mount.querySelector(
      '[data-renderer-type="widget-plugin"]',
    ) as HTMLElement | null;
    expect(host?.dataset.pluginState).toBe('declarative');
    expect(
      host?.querySelector('[data-plugin-field="title"]')?.textContent,
    ).toBe('Sales');
    expect(
      host?.querySelector('[data-plugin-field="region"]')?.textContent,
    ).toContain('EU');

    handle.dispose();
  });

  it('(e) unknown plugin id falls to a "not installed" placeholder — never a blank box', () => {
    const design = makeDesign(300, 200, [
      pluginElement({ id: 'e1', pluginId: 'nope' }),
    ]);
    const handle = renderDesignToDOM(design, mount, {
      orgWidgetPlugins: [sandboxedPlugin],
    });
    expect(mount.querySelector('iframe')).toBeNull();
    const host = mount.querySelector(
      '[data-renderer-type="widget-plugin"]',
    ) as HTMLElement | null;
    expect(host?.dataset.pluginState).toBe('placeholder');
    expect(host?.textContent).toContain('Plugin not installed');
    handle.dispose();
  });
});
