import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DisconnectButton } from '../DisconnectButton';

/**
 * P1.2 — the on-screen player disconnect must be LOCAL-ONLY. These tests pin
 * the two load-bearing guarantees:
 *   1. clicking it (through its two-step confirm) runs the local unpair
 *      callback exactly once — the same `clearAllPlayerState()`+`onUnpair()`
 *      path PlayerView wires for Ctrl+Shift+U;
 *   2. the whole interaction makes ZERO network requests — no `fetch`, no
 *      WebSocket, no XHR. A network unpair would re-trip the WS
 *      auth-rejection circuit-breaker / reconnect loop, so this control must
 *      never reach the wire.
 *
 * Rendered with `react-dom/client` into jsdom (the app has no
 * @testing-library/react dep) — same jsdom env the engine specs use.
 */

// React 18's act() flag — silences the "not wrapped in act(...)" warning and
// keeps state flushes deterministic.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
let fetchSpy: Mock;
let wsSpy: Mock;
let xhrOpenSpy: Mock;

function render(onDisconnect: () => void): void {
  act(() => {
    root.render(createElement(DisconnectButton, { onDisconnect }));
  });
}

function getButton(): HTMLButtonElement {
  const btn = container.querySelector<HTMLButtonElement>(
    '[data-testid="player-disconnect-button"]',
  );
  if (!btn) throw new Error('disconnect button not rendered');
  return btn;
}

function click(): void {
  act(() => {
    getButton().dispatchEvent(
      new window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
}

describe('DisconnectButton — LOCAL-ONLY disconnect', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    // Spy on every network surface the click could conceivably reach.
    fetchSpy = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal('fetch', fetchSpy);

    wsSpy = vi.fn();
    vi.stubGlobal(
      'WebSocket',
      class {
        constructor(...args: unknown[]) {
          wsSpy(...args);
        }
        close(): void {
          /* no-op */
        }
      },
    );

    xhrOpenSpy = vi.fn();
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        open(...args: unknown[]): void {
          xhrOpenSpy(...args);
        }
        send(): void {
          /* no-op */
        }
        setRequestHeader(): void {
          /* no-op */
        }
      },
    );
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders, and a single click only ARMS confirm (does not disconnect)', () => {
    const onDisconnect = vi.fn();
    render(onDisconnect);

    expect(getButton().getAttribute('data-armed')).toBe('false');
    click();
    expect(getButton().getAttribute('data-armed')).toBe('true');
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  it('a confirming second click runs the local unpair callback exactly once', () => {
    const onDisconnect = vi.fn();
    render(onDisconnect);

    click(); // arm
    click(); // confirm
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('makes ZERO network requests across the whole disconnect interaction', () => {
    const onDisconnect = vi.fn();
    render(onDisconnect);

    click(); // arm
    click(); // confirm → local unpair

    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
    expect(xhrOpenSpy).not.toHaveBeenCalled();
  });

  it('does not import the network layer (api.ts / SocketManager) at all', async () => {
    // Structural guarantee: the component source must not pull in any module
    // that can reach the wire. Read the on-disk source rather than trusting the
    // runtime spies alone.
    const fs = await import('node:fs/promises');
    const url = await import('node:url');
    const path = await import('node:path');
    const here = path.dirname(url.fileURLToPath(import.meta.url));
    const source = await fs.readFile(
      path.resolve(here, '../DisconnectButton.tsx'),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"][^'"]*\/api['"]/);
    expect(source).not.toMatch(/SocketManager/);
    expect(source).not.toMatch(/\bfetch\(/);
    expect(source).not.toMatch(/socket\.io-client/);
  });
});
