import { beforeEach, describe, expect, it } from 'vitest';
import {
  useLivePreviewPresenceStore,
  type PreviewPresenceDesigner,
} from '../livePreviewPresenceStore';

const SCREEN_A = 'screen-aaaa';
const SCREEN_B = 'screen-bbbb';

const DESIGNER_ALICE: PreviewPresenceDesigner = {
  userId: 'user-alice',
  name: 'Alice Anderson',
};
const DESIGNER_BOB: PreviewPresenceDesigner = {
  userId: 'user-bob',
  name: 'Bob Brown',
};

describe('livePreviewPresenceStore', () => {
  beforeEach(() => {
    // Reset between tests so a leftover entry from a prior case can never
    // contaminate the assertions in this one.
    useLivePreviewPresenceStore.getState().clearAll();
  });

  it('setScreenPreviewing adds the entry; isScreenLive returns true and the designer field is populated', () => {
    const store = useLivePreviewPresenceStore.getState();
    store.setScreenPreviewing(SCREEN_A, DESIGNER_ALICE);

    const after = useLivePreviewPresenceStore.getState();
    expect(after.isScreenLive(SCREEN_A)).toBe(true);
    expect(after.byScreen.size).toBe(1);

    const entry = after.byScreen.get(SCREEN_A);
    expect(entry).toBeDefined();
    expect(entry?.screenId).toBe(SCREEN_A);
    expect(entry?.designer).toEqual(DESIGNER_ALICE);
    expect(typeof entry?.startedAt).toBe('number');
    expect(after.getDesigner(SCREEN_A)).toEqual(DESIGNER_ALICE);

    // A different screen is unaffected.
    expect(after.isScreenLive(SCREEN_B)).toBe(false);
    expect(after.getDesigner(SCREEN_B)).toBeNull();
  });

  it('setScreenIdle removes the entry; isScreenLive returns false', () => {
    const store = useLivePreviewPresenceStore.getState();
    store.setScreenPreviewing(SCREEN_A, DESIGNER_ALICE);
    expect(useLivePreviewPresenceStore.getState().isScreenLive(SCREEN_A)).toBe(
      true,
    );

    useLivePreviewPresenceStore.getState().setScreenIdle(SCREEN_A);

    const after = useLivePreviewPresenceStore.getState();
    expect(after.isScreenLive(SCREEN_A)).toBe(false);
    expect(after.byScreen.size).toBe(0);
    expect(after.getDesigner(SCREEN_A)).toBeNull();

    // Calling setScreenIdle again is a no-op — must not throw.
    expect(() =>
      useLivePreviewPresenceStore.getState().setScreenIdle(SCREEN_A),
    ).not.toThrow();
    expect(useLivePreviewPresenceStore.getState().byScreen.size).toBe(0);
  });

  it('calling setScreenPreviewing twice for the same screen is idempotent — second call replaces the entry, byScreen.size stays 1', () => {
    const store = useLivePreviewPresenceStore.getState();
    store.setScreenPreviewing(SCREEN_A, DESIGNER_ALICE);
    store.setScreenPreviewing(SCREEN_A, DESIGNER_BOB);

    const after = useLivePreviewPresenceStore.getState();
    expect(after.byScreen.size).toBe(1);
    expect(after.isScreenLive(SCREEN_A)).toBe(true);
    expect(after.getDesigner(SCREEN_A)).toEqual(DESIGNER_BOB);
  });
});
