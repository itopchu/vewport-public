import { assert, describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

/**
 * Device-auth choose-on-TV picker (I-38) — unit tests:
 *  - mounts with the session the pairing-status poll delivered, fetches the
 *    claimable screens, and renders rows (ratio glyph + name, resolution in
 *    the row title) plus the trailing "new screen" entry;
 *  - remote navigation (ArrowDown/Enter) binds the highlighted entry and
 *    hands the bundle to onPaired;
 *  - the "new screen" entry binds with an EMPTY body (server names it);
 *  - a dead session (401 on list OR bind) exits back to the waiting view;
 *  - Escape exits.
 *
 * Same react-dom/client + jsdom harness as PairingScreen.spec.ts.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const listDeviceAuthScreensMock: Mock = vi.fn();
const bindDeviceAuthMock = vi.fn();

vi.mock('../../utils/api', () => {
  class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError,
    describeErrorForOperator: (e: unknown): string =>
      e instanceof Error ? e.message : String(e),
    listDeviceAuthScreens: (token: string, signal?: AbortSignal): Promise<unknown> =>
      listDeviceAuthScreensMock(token, signal),
    bindDeviceAuth: (token: string, body: unknown): Promise<unknown> =>
      bindDeviceAuthMock(token, body),
  };
});

import { DeviceAuthPicker } from '../DeviceAuthPicker';
import { ApiError } from '../../utils/api';

let container: HTMLDivElement;
let root: Root;
let onPaired: Mock;
let onExit: Mock;

function render(): void {
  act(() => {
    root.render(
      createElement(DeviceAuthPicker, {
        sessionToken: 'sess-1',
        organizationName: 'Acme Signage',
        onPaired,
        onExit,
      }),
    );
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function pressKey(key: string): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

const SCREENS = {
  organizationName: 'Acme Signage',
  screens: [
    { id: 's-1', name: 'Lobby', resolutionW: 1920, resolutionH: 1080, isSample: false },
    { id: 's-2', name: 'Bar', resolutionW: 1080, resolutionH: 1920, isSample: true },
  ],
};

const BUNDLE = { token: 'tok-1', screen: { id: 's-1' }, config: { playlist: null } };

describe('DeviceAuthPicker', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    onPaired = vi.fn();
    onExit = vi.fn();
    listDeviceAuthScreensMock.mockReset();
    bindDeviceAuthMock.mockReset();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('fetches the claimable screens and renders rows + the new-screen entry, resolution in the title', async () => {
    listDeviceAuthScreensMock.mockResolvedValue(SCREENS);
    render();
    await flush();

    const listCall = listDeviceAuthScreensMock.mock.calls[0];
    assert.isDefined(listCall);
    expect(listCall[0]).toBe('sess-1');
    const picker = container.querySelector('[data-testid="device-auth-picker"]');
    expect(picker?.textContent).toContain('Lobby');
    expect(picker?.textContent).toContain('Bar');
    expect(picker?.textContent).toContain('Set up as a new screen');
    expect(container.textContent).toContain('Acme Signage');
    // The ratio moved into a glyph — the exact pixels live in the row title.
    const lobby = container.querySelector<HTMLButtonElement>(
      '[data-testid="device-auth-entry-s-1"]',
    );
    expect(lobby?.title).toBe('1920×1080');
    expect(lobby?.textContent).not.toContain('1920×1080');
  });

  it('binds the highlighted entry via remote keys and hands the bundle to onPaired', async () => {
    listDeviceAuthScreensMock.mockResolvedValue(SCREENS);
    bindDeviceAuthMock.mockResolvedValue(BUNDLE);
    render();
    await flush();

    pressKey('ArrowDown'); // Lobby → Bar
    pressKey('Enter');
    await flush();

    expect(bindDeviceAuthMock).toHaveBeenCalledWith('sess-1', { screenId: 's-2' });
    expect(onPaired).toHaveBeenCalledWith(BUNDLE.token, BUNDLE.screen, BUNDLE.config);
  });

  it('the trailing new-screen entry binds with an empty body (server names it)', async () => {
    listDeviceAuthScreensMock.mockResolvedValue(SCREENS);
    bindDeviceAuthMock.mockResolvedValue(BUNDLE);
    render();
    await flush();

    const newEntry = container.querySelector<HTMLButtonElement>(
      '[data-testid="device-auth-entry-__new__"]',
    );
    act(() => {
      newEntry?.click();
    });
    await flush();

    expect(bindDeviceAuthMock).toHaveBeenCalledWith('sess-1', {});
    expect(onPaired).toHaveBeenCalledTimes(1);
  });

  it('a dead session on LIST (401) exits back to the waiting view', async () => {
    listDeviceAuthScreensMock.mockRejectedValue(
      new ApiError(401, 'UNAUTHORIZED', 'Device session is invalid or has expired.'),
    );
    render();
    await flush();

    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onPaired).not.toHaveBeenCalled();
  });

  it('a dead session on BIND (401) exits back to the waiting view', async () => {
    listDeviceAuthScreensMock.mockResolvedValue(SCREENS);
    bindDeviceAuthMock.mockRejectedValue(
      new ApiError(401, 'UNAUTHORIZED', 'Device session is invalid or has expired.'),
    );
    render();
    await flush();

    pressKey('Enter'); // bind "Lobby" (index 0)
    await flush();

    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onPaired).not.toHaveBeenCalled();
  });

  it('Escape exits the picker', async () => {
    listDeviceAuthScreensMock.mockResolvedValue(SCREENS);
    render();
    await flush();
    pressKey('Escape');
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
