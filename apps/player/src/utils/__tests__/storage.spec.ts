import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Screen } from '@vewport/shared-types';
import {
  getStoredToken,
  migrateLegacyStorage,
  setStoredScreen,
  setStoredToken,
} from '../storage';
import { resolveInitialToken } from '../boot';

function setPath(pathname: string): void {
  window.history.replaceState(null, '', pathname);
}

function fakeScreen(slug: string): Screen {
  return { id: 'id-' + slug, slug, name: slug } as unknown as Screen;
}

describe('migrateLegacyStorage — purge pre-fix buckets', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setPath('/acme/lobby-1');
  });
  afterEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('removes the global legacy bucket and the old first-segment bucket', () => {
    // Pre-fix buckets this device could have written:
    window.localStorage.setItem('vewport.player.token', 'GLOBAL');
    window.localStorage.setItem('vewport.player.acme.token', 'ORG');
    // A correctly-isolated new-scheme bucket for THIS url must survive:
    window.localStorage.setItem('vewport.player.acme.lobby-1.token', 'NEW');

    migrateLegacyStorage();

    expect(window.localStorage.getItem('vewport.player.token')).toBeNull();
    expect(window.localStorage.getItem('vewport.player.acme.token')).toBeNull();
    expect(window.localStorage.getItem('vewport.player.acme.lobby-1.token')).toBe(
      'NEW',
    );
  });

  it('does not touch a different screen URL bucket in the same org', () => {
    window.localStorage.setItem('vewport.player.acme.lobby-2.token', 'OTHER');
    migrateLegacyStorage();
    expect(window.localStorage.getItem('vewport.player.acme.lobby-2.token')).toBe(
      'OTHER',
    );
  });
});

describe('resolveInitialToken — boot-time URL↔token guard', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('returns the token when the stored screen slug matches the URL', () => {
    setPath('/acme/lobby-1');
    setStoredToken('T');
    setStoredScreen(fakeScreen('lobby-1'));

    expect(resolveInitialToken()).toBe('T');
    expect(getStoredToken()).toBe('T');
  });

  it('wipes state and returns null when the stored screen slug ≠ URL slug', () => {
    setPath('/acme/lobby-1');
    setStoredToken('T');
    setStoredScreen(fakeScreen('lobby-2')); // paired a DIFFERENT screen

    expect(resolveInitialToken()).toBeNull();
    expect(getStoredToken()).toBeNull();
  });

  it('returns null when nothing is stored', () => {
    setPath('/acme/lobby-1');
    expect(resolveInitialToken()).toBeNull();
  });
});

describe('resolveInitialToken — cross-bucket reconnect recovery', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  function writeBucket(bucketKey: string, token: string, slug: string): void {
    window.localStorage.setItem('vewport.player.' + bucketKey + '.token', token);
    window.localStorage.setItem(
      'vewport.player.' + bucketKey + '.screen',
      JSON.stringify(fakeScreen(slug)),
    );
  }

  it('adopts a token paired on the bare URL when reopened at the slug URL', () => {
    writeBucket('__nourl__', 'T', 'lobby-1');
    setPath('/acme/lobby-1');

    expect(resolveInitialToken()).toBe('T');
    // migrated into THIS URL's bucket for fast subsequent boots
    expect(
      window.localStorage.getItem('vewport.player.acme.lobby-1.token'),
    ).toBe('T');
  });

  it('adopts the only paired bucket on the bare/generic URL', () => {
    writeBucket('acme.lobby-1', 'T', 'lobby-1');
    setPath('/');

    expect(resolveInitialToken()).toBe('T');
    expect(window.localStorage.getItem('vewport.player.__nourl__.token')).toBe(
      'T',
    );
  });

  it('does NOT adopt — and does NOT wipe — a token for a different screen', () => {
    writeBucket('__nourl__', 'T', 'lobby-1');
    setPath('/acme/lobby-2');

    expect(resolveInitialToken()).toBeNull();
    // the other screen's pairing is preserved, not destroyed
    expect(window.localStorage.getItem('vewport.player.__nourl__.token')).toBe(
      'T',
    );
  });

  it('does NOT adopt on the bare URL when multiple screens are paired', () => {
    writeBucket('acme.lobby-1', 'T1', 'lobby-1');
    writeBucket('acme.lobby-2', 'T2', 'lobby-2');
    setPath('/');

    expect(resolveInitialToken()).toBeNull();
  });
});
