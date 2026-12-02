import { assert, afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  KIOSK_BRIDGE_APP_SOURCE,
  KIOSK_BRIDGE_HOST_SOURCE,
  KioskAppSource,
  type KioskEventAck,
  type PlayerKioskApp,
} from '@vewport/shared-types';
import { KioskOverlay } from '../KioskOverlay';

/**
 * Interactive-kiosk overlay (the "screen protector" state machine). These tests
 * pin the load-bearing behaviour without a real browser cross-origin app:
 *   1. a non-interactive / design-only app renders NOTHING (signage unaffected);
 *   2. an interactive app shows the attract prompt, and a touch mounts the
 *      interactive iframe with the right src + sandbox;
 *   3. after `idleTimeoutSec` of no interaction the overlay reverts to attract
 *      (unmounts the app) so the next customer gets a fresh session;
 *   4. the postMessage bridge round-trips: `ready` → host `init`, `event` →
 *      forwarded over the socket (emitKioskEvent) → host `ack`.
 *
 * Rendered with `react-dom/client` into jsdom (the app has no
 * @testing-library/react dep) — same pattern as DisconnectButton.spec.ts.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
let emitKioskEvent: Mock;

function makeApp(overrides: Partial<PlayerKioskApp> = {}): PlayerKioskApp {
  return {
    id: 'app-1',
    name: 'Self order',
    source: KioskAppSource.URL,
    appUrl: 'https://kiosk.example.com/order',
    templateId: null,
    theme: null,
    catalog: null,
    interactive: true,
    allowForms: false,
    requiredCapabilities: { touch: true },
    catalogId: 'cat-1',
    idleTimeoutSec: 60,
    ...overrides,
  };
}

function render(app: PlayerKioskApp): void {
  act(() => {
    root.render(
      createElement(KioskOverlay, {
        app,
        screenId: 'screen-1',
        screenName: 'Counter',
        organizationId: 'org-1',
        emitKioskEvent,
      }),
    );
  });
}

function attractButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('button[aria-label^="Touch to start"]');
}

function iframe(): HTMLIFrameElement | null {
  return container.querySelector('iframe');
}

function activate(): void {
  const btn = attractButton();
  if (!btn) throw new Error('attract button not rendered');
  act(() => {
    btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

describe('KioskOverlay — interactive kiosk state machine', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    emitKioskEvent = vi.fn(
      async (): Promise<KioskEventAck> => ({
        accepted: true,
        serverTime: '2026-06-23T00:00:00.000Z',
        orderId: 'order-1',
        queueNumber: 7,
      }),
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('renders nothing for a non-interactive app', () => {
    render(makeApp({ interactive: false }));
    expect(container.children.length).toBe(0);
  });

  it('renders nothing for a design-only app with no url', () => {
    render(makeApp({ source: KioskAppSource.DESIGN, appUrl: null }));
    expect(container.children.length).toBe(0);
  });

  it('shows the attract prompt (no iframe) when idle', () => {
    render(makeApp());
    expect(attractButton()).not.toBeNull();
    expect(iframe()).toBeNull();
  });

  it('mounts the interactive iframe on touch with the right src + sandbox', () => {
    render(makeApp({ allowForms: true }));
    activate();
    const frame = iframe();
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('src')).toBe('https://kiosk.example.com/order');
    const sandbox = frame?.getAttribute('sandbox') ?? '';
    expect(sandbox).toContain('allow-scripts');
    expect(sandbox).toContain('allow-same-origin');
    expect(sandbox).toContain('allow-forms');
  });

  it('omits allow-forms in the sandbox when the app does not allow forms', () => {
    render(makeApp({ allowForms: false }));
    activate();
    expect(iframe()?.getAttribute('sandbox')).not.toContain('allow-forms');
  });

  it('reverts to attract after the idle timeout (unmounts the app)', () => {
    vi.useFakeTimers();
    render(makeApp({ idleTimeoutSec: 5 }));
    activate();
    expect(iframe()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(5_000);
    });

    expect(iframe()).toBeNull();
    expect(attractButton()).not.toBeNull();
  });

  it('bridge: replies to `ready` with an init and forwards an `event` to the socket', async () => {
    render(makeApp());
    activate();
    const frame = iframe();
    const win = frame?.contentWindow;
    expect(win).toBeTruthy();
    if (!win) return;
    const postSpy = vi.spyOn(win, 'postMessage');

    // App boots → host should reply with an init carrying the context.
    act(() => {
      window.dispatchEvent(
        new window.MessageEvent('message', {
          data: { source: KIOSK_BRIDGE_APP_SOURCE, v: 1, type: 'ready' },
          source: win,
        }),
      );
    });
    expect(postSpy).toHaveBeenCalled();
    expect(postSpy.mock.calls[0]![0]).toMatchObject({
      source: KIOSK_BRIDGE_HOST_SOURCE,
      type: 'init',
    });

    // App submits an order → host forwards it over the socket.
    await act(async () => {
      window.dispatchEvent(
        new window.MessageEvent('message', {
          data: {
            source: KIOSK_BRIDGE_APP_SOURCE,
            v: 1,
            type: 'event',
            event: {
              action: 'order:submit',
              data: { catalogId: 'cat-1', items: [{ catalogItemId: 'coffee', quantity: 1 }] },
            },
          },
          source: win,
        }),
      );
    });
    expect(emitKioskEvent).toHaveBeenCalledTimes(1);
    const eventCall = emitKioskEvent.mock.calls[0];
    assert.isDefined(eventCall);
    expect(eventCall[0]).toMatchObject({
      event: { action: 'order:submit' },
    });
  });
});
