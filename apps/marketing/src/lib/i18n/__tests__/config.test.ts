import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALES,
  isLocale,
  localizedHref,
  matchLocale,
} from '../config';

describe('isLocale', () => {
  it('accepts every supported locale', () => {
    for (const locale of LOCALES) {
      expect(isLocale(locale)).toBe(true);
    }
  });

  it('rejects unsupported codes', () => {
    expect(isLocale('en-US')).toBe(false);
    expect(isLocale('xx')).toBe(false);
    expect(isLocale('')).toBe(false);
    expect(isLocale('EN')).toBe(false); // case-sensitive
  });
});

describe('matchLocale', () => {
  it('returns DEFAULT_LOCALE for null', () => {
    expect(matchLocale(null)).toBe(DEFAULT_LOCALE);
  });

  it('returns DEFAULT_LOCALE for empty string', () => {
    expect(matchLocale('')).toBe(DEFAULT_LOCALE);
  });

  it('returns DEFAULT_LOCALE when no tag matches', () => {
    expect(matchLocale('xx,yy;q=0.9,zz;q=0.5')).toBe(DEFAULT_LOCALE);
  });

  it('returns the highest-quality direct match', () => {
    expect(matchLocale('nl,en;q=0.5')).toBe('nl');
    expect(matchLocale('de,fr;q=0.9,en;q=0.8')).toBe('de');
  });

  it('falls back to the language prefix when the full tag is unsupported', () => {
    expect(matchLocale('nl-NL')).toBe('nl');
    expect(matchLocale('de-AT,en;q=0.5')).toBe('de');
    expect(matchLocale('fr-CA;q=0.7,xx;q=0.9')).toBe('fr');
  });

  it('case-folds incoming tags', () => {
    expect(matchLocale('NL-nl')).toBe('nl');
    expect(matchLocale('DE')).toBe('de');
  });

  it('respects q-value ordering when multiple supported tags present', () => {
    // nl is q=1.0 (default) and de is q=0.9 — nl wins.
    expect(matchLocale('nl,de;q=0.9')).toBe('nl');
    // Reverse the q-values: de wins.
    expect(matchLocale('nl;q=0.5,de')).toBe('de');
  });

  it('falls back to DEFAULT_LOCALE when q-values are malformed', () => {
    // q="abc" parses to NaN → treated as 1.
    expect(matchLocale('xx;q=abc,en;q=0.5')).toBe('en');
  });
});

describe('localizedHref', () => {
  it('prefixes a root path with the locale', () => {
    expect(localizedHref('en', '/')).toBe('/en');
    expect(localizedHref('nl', '/')).toBe('/nl');
  });

  it('prefixes a sub path with the locale', () => {
    expect(localizedHref('en', '/pricing')).toBe('/en/pricing');
    expect(localizedHref('de', '/use-cases/restaurants')).toBe(
      '/de/use-cases/restaurants',
    );
  });

  it('passes through anchors unchanged', () => {
    expect(localizedHref('en', '#features')).toBe('#features');
  });

  it('passes through external URLs unchanged', () => {
    expect(localizedHref('en', 'https://docs.vewport.com')).toBe(
      'https://docs.vewport.com',
    );
    expect(localizedHref('en', 'http://example.com/x')).toBe(
      'http://example.com/x',
    );
  });

  it('passes through mailto links unchanged', () => {
    expect(localizedHref('en', 'mailto:hello@vewport.com')).toBe(
      'mailto:hello@vewport.com',
    );
  });

  it('returns relative-looking strings unchanged (no leading slash)', () => {
    // Defensive: callers should always pass an absolute path, but
    // bare strings shouldn't get a /<locale>/ in front of them.
    expect(localizedHref('en', 'foo')).toBe('foo');
  });
});
