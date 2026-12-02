import { afterEach, describe, expect, it, vi } from 'vitest';
import { WIDGET_PLUGIN_BRIDGE_CONTRACT as contract, validateWidgetPluginBridgeMessage as valid } from '@vewport/shared-types';
import { createWidgetPluginHostBridge } from '../widget-plugin-bridge';

const envelope = { channel: contract.channel, v: contract.version };
afterEach(() => vi.useRealTimers());

describe('Widget bridge directional and resource contract', () => {
  it.each(['ready', 'pong'])('accepts a narrow %s from the child only', type => {
    expect(valid({ ...envelope, type }, 'frame', contract)).toBe(true);
    expect(valid({ ...envelope, type }, 'host', contract)).toBe(false);
  });
  it.each(['ping', 'dispose'])('accepts a narrow %s from the host only', type => {
    expect(valid({ ...envelope, type }, 'host', contract)).toBe(true);
    expect(valid({ ...envelope, type }, 'frame', contract)).toBe(false);
  });
  it('accepts bounded init and declared data with no extra envelope keys', () => {
    expect(valid({ ...envelope, type: 'init', config: { title: 'Café', show: true }, size: { w: 300, h: 200 }, theme: 'dark' }, 'host', contract)).toBe(true);
    for (const dataKind of contract.dataKinds) expect(valid({ ...envelope, type: 'data', dataKind, payload: { rows: [['safe', 1, null]] } }, 'host', contract)).toBe(true);
    expect(valid({ ...envelope, type: 'error', message: 'Unavailable' }, 'frame', contract)).toBe(true);
  });
  it.each([
    null, [], { ...envelope, v: 2, type: 'ready' }, { ...envelope, type: 'ready', config: { credential: 'fixture' } },
    { ...envelope, type: 'error', message: { nested: 'not text' } },
    { ...envelope, type: 'error', message: 'x'.repeat(contract.maxErrorLength + 1) },
  ])('rejects malformed or expanded child envelopes', value => expect(valid(value, 'frame', contract)).toBe(false));
  it('rejects cyclic/non-JSON, oversized Unicode, deep and excessive-node payloads', () => {
    const cyclic: Record<string, unknown> = {}; cyclic.loop = cyclic;
    let deep: unknown = null;
    for (let i = 0; i < contract.maxDepth + 1; i++) deep = { next: deep };
    const payloads = [cyclic, new Map([['key', 'value']]), '€'.repeat(contract.maxBytes / 2), deep, Array.from({ length: contract.maxNodes + 1 }, () => 0)];
    for (const payload of payloads) expect(valid({ ...envelope, type: 'data', dataKind: 'weather', payload }, 'host', contract)).toBe(false);
  });
  it('rejects unsupported data, malformed sizes and extra host keys', () => {
    expect(valid({ ...envelope, type: 'data', dataKind: 'fetchUrl', payload: 'https://fixture.invalid' }, 'host', contract)).toBe(false);
    expect(valid({ ...envelope, type: 'init', config: {}, size: { w: Infinity, h: 2 }, theme: 'dark' }, 'host', contract)).toBe(false);
    expect(valid({ ...envelope, type: 'ping', url: 'https://fixture.invalid' }, 'host', contract)).toBe(false);
  });
  it('fails once without starting timers when host init exceeds its bound', () => {
    vi.useFakeTimers();
    const iframe = document.createElement('iframe'); document.body.append(iframe);
    const failure = vi.fn();
    const bridge = createWidgetPluginHostBridge({ iframe, config: { text: 'x'.repeat(contract.maxBytes + 1) }, size: { w: 3, h: 2 }, theme: 'dark', onFailure: failure });
    window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { ...envelope, type: 'ready' } }));
    expect(failure).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    bridge.dispose(); iframe.remove();
  });
});
