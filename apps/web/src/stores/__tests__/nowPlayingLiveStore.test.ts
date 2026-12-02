import { afterEach, describe, expect, it } from 'vitest';
import { useNowPlayingLiveStore } from '../nowPlayingLiveStore';

/**
 * PERFORMANCE_PLAN 4.1 (web) — the store is the active-only gate between
 * `useScreensSocket`'s `screen:now-playing` handler and the screen-detail
 * Overview page. These tests drive the store directly (the same seam
 * `useEntityBinding.test.ts` uses for `editorPresenceStore`) rather than
 * mounting a socket, since the store's own invariants — drop when inactive,
 * reset on screen switch, bump the refetch nonce on an item change — are
 * exactly what the socket handler depends on.
 */
describe('nowPlayingLiveStore', () => {
  afterEach(() => {
    useNowPlayingLiveStore.setState({
      activeScreenId: null,
      patch: null,
      lastItemId: null,
      refetchNonce: 0,
    });
  });

  it('drops an event for a screen that is not active', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-b',
      playhead: { itemId: 'item-1', positionSeconds: 10, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });
    expect(useNowPlayingLiveStore.getState().patch).toBeNull();
    expect(useNowPlayingLiveStore.getState().refetchNonce).toBe(0);
  });

  it('patches state for the active screen', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 10, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });
    const { patch } = useNowPlayingLiveStore.getState();
    expect(patch).not.toBeNull();
    expect(patch?.screenId).toBe('screen-a');
    expect(patch?.itemId).toBe('item-1');
    expect(patch?.positionSeconds).toBe(10);
    expect(patch?.durationSeconds).toBe(60);
    expect(typeof patch?.receivedAt).toBe('number');
  });

  it('clears the patch when the event carries a null playhead', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 10, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: null,
      itemChanged: false,
      at: '2026-07-21T12:00:30.000Z',
    });
    expect(useNowPlayingLiveStore.getState().patch).toBeNull();
  });

  it('bumps refetchNonce when the server flags itemChanged', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 10, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });
    expect(useNowPlayingLiveStore.getState().refetchNonce).toBe(0);
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-2', positionSeconds: 0, durationSeconds: 30 },
      itemChanged: true,
      at: '2026-07-21T12:00:30.000Z',
    });
    expect(useNowPlayingLiveStore.getState().refetchNonce).toBe(1);
  });

  it('defensively bumps refetchNonce on an itemId mismatch even if itemChanged is false', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 10, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-9', positionSeconds: 0, durationSeconds: 30 },
      itemChanged: false,
      at: '2026-07-21T12:00:30.000Z',
    });
    expect(useNowPlayingLiveStore.getState().refetchNonce).toBe(1);
  });

  it('does NOT bump refetchNonce for repeated updates of the same item', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 10, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 15, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:05.000Z',
    });
    expect(useNowPlayingLiveStore.getState().refetchNonce).toBe(0);
  });

  it('resets patch + lastItemId when switching the active screen', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 10, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:00.000Z',
    });
    useNowPlayingLiveStore.getState().setActiveScreen('screen-b');
    expect(useNowPlayingLiveStore.getState().patch).toBeNull();
    expect(useNowPlayingLiveStore.getState().lastItemId).toBeNull();
    // A screen-a event no longer applies once screen-b is active.
    useNowPlayingLiveStore.getState().applyNowPlaying({
      screenId: 'screen-a',
      playhead: { itemId: 'item-1', positionSeconds: 99, durationSeconds: 60 },
      itemChanged: false,
      at: '2026-07-21T12:00:05.000Z',
    });
    expect(useNowPlayingLiveStore.getState().patch).toBeNull();
  });

  it('clearActiveScreen is a no-op if a different screen already became active', () => {
    useNowPlayingLiveStore.getState().setActiveScreen('screen-a');
    useNowPlayingLiveStore.getState().setActiveScreen('screen-b');
    // A stale unmount cleanup for screen-a must not clear screen-b.
    useNowPlayingLiveStore.getState().clearActiveScreen('screen-a');
    expect(useNowPlayingLiveStore.getState().activeScreenId).toBe('screen-b');
  });
});
