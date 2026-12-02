import { afterEach, describe, expect, it } from 'vitest';
import {
  getScreenUrlKey,
  getUrlScreenSlug,
  resolveStorageKey,
} from '../constants';

/**
 * Pairing-licensing fix — the player storage namespace is derived from the
 * FULL kiosk URL path so two distinct screen URLs can never share a token
 * bucket. Prod URLs are `/<orgSlug>/<screenSlug>`; the screen slug is the
 * LAST segment and is what the player echoes back to bind the token.
 */
function setPath(pathname: string): void {
  window.history.replaceState(null, '', pathname);
}

describe('player storage-key derivation', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('getScreenUrlKey joins all valid path segments', () => {
    setPath('/acme/lobby-1');
    expect(getScreenUrlKey()).toBe('acme.lobby-1');
  });

  it('getScreenUrlKey handles a single-segment URL', () => {
    setPath('/lobby-1');
    expect(getScreenUrlKey()).toBe('lobby-1');
  });

  it('getScreenUrlKey is null at the root (no slug)', () => {
    setPath('/');
    expect(getScreenUrlKey()).toBeNull();
  });

  it('getScreenUrlKey drops segments shorter than the slug minimum', () => {
    setPath('/a/b');
    expect(getScreenUrlKey()).toBeNull();
  });

  it('getScreenUrlKey PRESERVES case (slugs are case-sensitive with uppercase suffixes)', () => {
    setPath('/acme/lobby-1-GGMP');
    expect(getScreenUrlKey()).toBe('acme.lobby-1-GGMP');
  });

  it('getUrlScreenSlug returns the LAST segment verbatim (case-sensitive screen slug)', () => {
    setPath('/acme/lobby-1-GGMP');
    expect(getUrlScreenSlug()).toBe('lobby-1-GGMP');
    setPath('/lobby-1');
    expect(getUrlScreenSlug()).toBe('lobby-1');
    setPath('/');
    expect(getUrlScreenSlug()).toBeNull();
  });

  it('resolveStorageKey is DISTINCT for two screen URLs in the same org', () => {
    setPath('/acme/lobby-1');
    const a = resolveStorageKey('token');
    setPath('/acme/lobby-2');
    const b = resolveStorageKey('token');
    expect(a).not.toBe(b);
    expect(a).toBe('vewport.player.acme.lobby-1.token');
    expect(b).toBe('vewport.player.acme.lobby-2.token');
  });

  it('resolveStorageKey uses the no-url sentinel at the root', () => {
    setPath('/');
    expect(resolveStorageKey('token')).toBe('vewport.player.__nourl__.token');
  });
});
