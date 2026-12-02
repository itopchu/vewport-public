import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

/**
 * PERFORMANCE_PLAN 4.1 (web) coverage for `useScreensSocket`'s two new
 * handlers: `screen:now-playing` (patches `nowPlayingLiveStore`, active-only)
 * and `alerts:changed` (invalidates the alerts query, active-org-only).
 *
 * The dashboard socket singleton is replaced with a minimal fake emitter so
 * the hook's real `on`/`off` wiring and runtime guards run exactly as in
 * production — only the transport is faked. Every other event this hook
 * wires (screen:status, tile:status, …) already has behavior; this file
 * scopes itself to the two NEW handlers plus their malformed-payload guard.
 */

type Listener = (...args: unknown[]) => void;

class FakeSocket {
  private listeners = new Map<string, Set<Listener>>();

  on(event: string, cb: Listener): this {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)?.add(cb);
    return this;
  }

  off(event: string, cb: Listener): this {
    this.listeners.get(event)?.delete(cb);
    return this;
  }

  /** Test-only: invoke every listener registered for `event`. */
  trigger(event: string, payload: unknown): void {
    this.listeners.get(event)?.forEach((cb) => cb(payload));
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }
}

const h = vi.hoisted(() => ({
  fakeSocket: null as unknown as FakeSocket,
  release: vi.fn(),
  invalidateQueries: vi.fn(),
  setQueryData: vi.fn(),
  debugSpy: vi.fn(),
}));

vi.mock('@/lib/dashboard-socket', () => ({
  acquireDashboardSocket: vi.fn(() => ({ socket: h.fakeSocket, release: h.release })),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: h.invalidateQueries,
    setQueryData: h.setQueryData,
  }),
}));

// eslint-disable-next-line import/first
import { useScreensSocket } from '../useScreensSocket';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/stores/authStore';
// eslint-disable-next-line import/first
import { useNowPlayingLiveStore } from '@/stores/nowPlayingLiveStore';
// eslint-disable-next-line import/first
import { alertsKeys } from '@/hooks/useAlerts';

function mountSocket(): ReturnType<typeof renderHook> {
  useAuthStore.setState({ accessToken: 'test-token', activeOrgId: 'org-1' } as never);
  return renderHook(() => useScreensSocket());
}

describe('useScreensSocket — screen:now-playing', () => {
  beforeEach(() => {
    h.fakeSocket = new FakeSocket();
    h.release.mockClear();
    h.invalidateQueries.mockClear();
    h.setQueryData.mockClear();
    h.debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined) as never;
    useNowPlayingLiveStore.setState({
      activeScreenId: null,
      patch: null,
      lastItemId: null,
      refetchNonce: 0,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('patches the live store for a valid event on the active screen', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    mountSocket();

    h.fakeSocket.trigger('screen:now-playing', {
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 12, durationSeconds: 90 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });

    const { patch } = useNowPlayingLiveStore.getState();
    expect(patch?.screenId).toBe('screen-a');
    expect(patch?.positionSeconds).toBe(12);
    expect(patch?.durationSeconds).toBe(90);
  });

  it('ignores a malformed screen:now-playing payload and logs a debug message', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    mountSocket();

    h.fakeSocket.trigger('screen:now-playing', {
      screenId: 'screen-a',
      // missing itemChanged/at — malformed.
      playhead: null,
    });

    expect(useNowPlayingLiveStore.getState().patch).toBeNull();
    expect(h.debugSpy).toHaveBeenCalledWith(
      expect.stringContaining('ignoring malformed screen:now-playing'),
      expect.anything(),
    );
  });

  it('ignores a screen:now-playing event whose playhead.itemId is not a string', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    mountSocket();

    h.fakeSocket.trigger('screen:now-playing', {
      screenId: 'screen-a',
      playhead: { itemId: 42, positionSeconds: 1, durationSeconds: null },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });

    expect(useNowPlayingLiveStore.getState().patch).toBeNull();
    expect(h.debugSpy).toHaveBeenCalled();
  });

  it('drops a valid event for a screen that is not the active one (active-only)', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    mountSocket();

    h.fakeSocket.trigger('screen:now-playing', {
      screenId: 'screen-b',
      playhead: { itemId: 'item-1', positionSeconds: 12, durationSeconds: 90 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });

    expect(useNowPlayingLiveStore.getState().patch).toBeNull();
  });

  it('removes the listener on unmount', () => {
    const { unmount } = mountSocket();
    expect(h.fakeSocket.listenerCount('screen:now-playing')).toBe(1);
    unmount();
    expect(h.fakeSocket.listenerCount('screen:now-playing')).toBe(0);
    expect(h.release).toHaveBeenCalled();
  });
});

describe('useScreensSocket — alerts:changed', () => {
  beforeEach(() => {
    h.fakeSocket = new FakeSocket();
    h.release.mockClear();
    h.invalidateQueries.mockClear();
    h.debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined) as never;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('invalidates the active-alerts query for the matching org', () => {
    mountSocket();

    h.fakeSocket.trigger('alerts:changed', { orgId: 'org-1' });

    expect(h.invalidateQueries).toHaveBeenCalledWith({
      queryKey: alertsKeys.active('org-1'),
    });
  });

  it('does NOT invalidate for a mismatched org id', () => {
    mountSocket();

    h.fakeSocket.trigger('alerts:changed', { orgId: 'org-other' });

    expect(h.invalidateQueries).not.toHaveBeenCalled();
  });

  it('ignores a malformed alerts:changed payload and logs a debug message', () => {
    mountSocket();

    h.fakeSocket.trigger('alerts:changed', { org: 'org-1' });

    expect(h.invalidateQueries).not.toHaveBeenCalled();
    expect(h.debugSpy).toHaveBeenCalledWith(
      expect.stringContaining('ignoring malformed alerts:changed'),
      expect.anything(),
    );
  });
});
