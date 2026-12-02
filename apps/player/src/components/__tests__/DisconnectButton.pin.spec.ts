import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DisconnectButton } from '../DisconnectButton';

/**
 * P2.4 — PIN-gated disconnect, PLAYER gate. These tests pin the three contract
 * outcomes of the on-screen disconnect when an org has (or has not) set a
 * disconnect PIN:
 *
 *   1. pinRequired=true + WRONG pin (verifyPin rejects with status 403) → the
 *      screen STAYS paired: `onDisconnect` is NOT called, verifyPin WAS called,
 *      and a "wrong PIN" error is shown for a retry.
 *   2. pinRequired=true + CORRECT pin (verifyPin resolves) → the SAME local
 *      unpair path runs (`onDisconnect` called exactly once).
 *   3. pinRequired=false (default) → immediate two-step local unpair with ZERO
 *      network (verifyPin never invoked, no fetch / WebSocket / XHR).
 *
 * Rendered with `react-dom/client` into jsdom (the app has no
 * @testing-library/react dep) — same harness as DisconnectButton.spec.ts.
 */

// React 18's act() flag — silences the "not wrapped in act(...)" warning and
// keeps state flushes deterministic.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

class FakeApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

let container: HTMLDivElement;
let root: Root;
let fetchSpy: Mock;
let wsSpy: Mock;
let xhrOpenSpy: Mock;

interface RenderProps {
  onDisconnect: () => void;
  pinRequired?: boolean;
  verifyPin?: (pin: string) => Promise<unknown>;
}

function render(props: RenderProps): void {
  act(() => {
    root.render(createElement(DisconnectButton, props));
  });
}

function getButton(): HTMLButtonElement {
  const btn = container.querySelector<HTMLButtonElement>(
    '[data-testid="player-disconnect-button"]',
  );
  if (!btn) throw new Error('disconnect button not rendered');
  return btn;
}

function clickButton(): void {
  act(() => {
    getButton().dispatchEvent(
      new window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
}

function pinInput(): HTMLInputElement {
  const el = container.querySelector<HTMLInputElement>(
    '[data-testid="player-disconnect-pin-input"]',
  );
  if (!el) throw new Error('pin input not rendered');
  return el;
}

function typePin(value: string): void {
  act(() => {
    const input = pinInput();
    // React tracks controlled-input values internally; setting `.value`
    // directly is swallowed. Use the native value setter so React's onChange
    // fires (the standard react-dom test idiom).
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

function submitPinForm(): void {
  const submit = container.querySelector<HTMLButtonElement>(
    '[data-testid="player-disconnect-pin-submit"]',
  );
  if (!submit) throw new Error('pin submit button not rendered');
  act(() => {
    submit.dispatchEvent(
      new window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
  });
}

// Flush the awaited verifyPin promise + its .then/.catch setState chain.
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function pinErrorText(): string | null {
  const el = container.querySelector<HTMLElement>(
    '[data-testid="player-disconnect-pin-error"]',
  );
  return el ? (el.textContent ?? '') : null;
}

function pinFormPresent(): boolean {
  return (
    container.querySelector('[data-testid="player-disconnect-pin-form"]') !== null
  );
}

describe('DisconnectButton — PIN-gated disconnect (P2.4)', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    // Spy on every network surface; the PIN verify must be the ONLY one ever
    // reached, and only via the injected verifyPin — never raw fetch/WS/XHR.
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

  it('pin required + WRONG pin → stays paired (verify called, no unpair, error shown)', async () => {
    const onDisconnect = vi.fn();
    const verifyPin = vi.fn(() =>
      Promise.reject(new FakeApiError(403, 'Incorrect disconnect PIN')),
    );
    render({ onDisconnect, pinRequired: true, verifyPin });

    clickButton(); // arm
    clickButton(); // confirm → opens PIN entry (no unpair, no network yet)
    expect(pinFormPresent()).toBe(true);
    expect(verifyPin).not.toHaveBeenCalled();
    expect(onDisconnect).not.toHaveBeenCalled();

    typePin('9999');
    submitPinForm();
    await flush();

    // Verify WAS attempted with the entered PIN; the screen STAYS paired.
    expect(verifyPin).toHaveBeenCalledTimes(1);
    expect(verifyPin).toHaveBeenCalledWith('9999');
    expect(onDisconnect).not.toHaveBeenCalled();
    // Still on the PIN form (retry allowed) with a wrong-PIN message.
    expect(pinFormPresent()).toBe(true);
    expect(pinErrorText()).toMatch(/wrong pin/i);

    // The wrong-PIN verify is the ONLY network surface reached, and only via the
    // injected verifyPin — no raw fetch/WS/XHR from the component itself.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
    expect(xhrOpenSpy).not.toHaveBeenCalled();
  });

  it('pin required + CORRECT pin → runs the same local unpair exactly once', async () => {
    const onDisconnect = vi.fn();
    const verifyPin = vi.fn(() => Promise.resolve({ ok: true }));
    render({ onDisconnect, pinRequired: true, verifyPin });

    clickButton(); // arm
    clickButton(); // confirm → opens PIN entry
    expect(pinFormPresent()).toBe(true);

    typePin('1234');
    submitPinForm();
    await flush();

    expect(verifyPin).toHaveBeenCalledTimes(1);
    expect(verifyPin).toHaveBeenCalledWith('1234');
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    // PIN entry closes once the unpair runs.
    expect(pinFormPresent()).toBe(false);

    // No raw network surface beyond the injected verify.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
    expect(xhrOpenSpy).not.toHaveBeenCalled();
  });

  it('pin NOT required → immediate two-step local unpair with ZERO network', () => {
    const onDisconnect = vi.fn();
    const verifyPin = vi.fn(() => Promise.resolve({ ok: true }));
    // pinRequired omitted (defaults false). verifyPin passed but must NOT fire.
    render({ onDisconnect, verifyPin });

    clickButton(); // arm — no unpair yet
    expect(onDisconnect).not.toHaveBeenCalled();
    expect(pinFormPresent()).toBe(false);

    clickButton(); // confirm → immediate local unpair, no PIN prompt
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(pinFormPresent()).toBe(false);

    // ZERO network: verify never called, and no raw fetch/WS/XHR.
    expect(verifyPin).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
    expect(xhrOpenSpy).not.toHaveBeenCalled();
  });
});
