import { afterEach, describe, expect, it } from 'vitest';
import type { Screen } from '@vewport/shared-types';
import { getEffectiveScreenSlug, setStoredScreen } from '../storage';

/**
 * P1.3 — the player binds authenticated requests to the CLAIMED screen, not the
 * address bar, so a device on the generic player URL still sends a slug the
 * server can enforce. getEffectiveScreenSlug() prefers the stored screen's slug
 * and only falls back to the URL slug.
 */
function setPath(pathname: string): void {
  window.history.replaceState(null, '', pathname);
}

const screenWithSlug = (slug: string): Screen =>
  ({ slug } as unknown as Screen);

describe('getEffectiveScreenSlug', () => {
  afterEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('uses the CLAIMED screen slug on the generic URL (no slug in the path)', () => {
    setPath('/');
    setStoredScreen(screenWithSlug('lobby-7-GGMP'));
    expect(getEffectiveScreenSlug()).toBe('lobby-7-GGMP');
  });

  it('prefers the claimed screen slug even when the URL carries a different slug', () => {
    setPath('/acme/some-other-url-XXXX');
    setStoredScreen(screenWithSlug('claimed-1-AB12'));
    expect(getEffectiveScreenSlug()).toBe('claimed-1-AB12');
  });

  it('falls back to the URL slug when no screen is stored (pre-pair window)', () => {
    setPath('/acme/lobby-1-GGMP');
    expect(getEffectiveScreenSlug()).toBe('lobby-1-GGMP');
  });

  it('is null when neither a claimed screen nor a URL slug is available', () => {
    setPath('/');
    expect(getEffectiveScreenSlug()).toBeNull();
  });
});
