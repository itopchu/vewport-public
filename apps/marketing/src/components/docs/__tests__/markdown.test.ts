import { describe, expect, it } from 'vitest';
import { __test__ } from '../Markdown';

const { sanitizeHref, slugifyHeading, createSlugger } = __test__;

describe('sanitizeHref (locale-aware docs links)', () => {
  it('rewrites a relative cross-doc link with anchor to the locale docs route', () => {
    expect(sanitizeHref('./playlists.md#advance-conditions', 'en')).toBe(
      '/en/docs/playlists#advance-conditions',
    );
  });

  it('rewrites a bare relative cross-doc link (no ./) and respects the locale', () => {
    expect(sanitizeHref('screens-and-pairing.md', 'nl')).toBe(
      '/nl/docs/screens-and-pairing',
    );
  });

  it('sends README cross-links to the docs index, not a /docs/readme article', () => {
    expect(sanitizeHref('./README.md', 'de')).toBe('/de/docs');
    expect(sanitizeHref('readme.md#in-app-help', 'en')).toBe('/en/docs#in-app-help');
  });

  it('passes same-doc anchors and in-app absolute paths through unchanged', () => {
    expect(sanitizeHref('#getting-started', 'en')).toBe('#getting-started');
    expect(sanitizeHref('/en/pricing', 'en')).toBe('/en/pricing');
  });

  it('allows absolute http(s) URLs', () => {
    expect(sanitizeHref('https://vewport.com', 'en')).toBe('https://vewport.com');
    expect(sanitizeHref('http://example.com/x', 'fr')).toBe('http://example.com/x');
  });

  it('collapses dangerous or unsupported schemes to #', () => {
    expect(sanitizeHref('javascript:alert(1)', 'en')).toBe('#');
    expect(sanitizeHref('data:text/html,<script>', 'en')).toBe('#');
    expect(sanitizeHref('mailto:fixture-account-15@example.invalid', 'en')).toBe('#');
    expect(sanitizeHref('', 'en')).toBe('#');
  });
});

describe('slugifyHeading', () => {
  it('slugs plain heading text', () => {
    expect(slugifyHeading('Advance conditions')).toBe('advance-conditions');
    expect(slugifyHeading('Billing and plans')).toBe('billing-and-plans');
    expect(slugifyHeading('Screen pairing security')).toBe('screen-pairing-security');
  });

  it('drops punctuation, inline code and emphasis markers', () => {
    expect(slugifyHeading('Sound & audio licensing')).toBe('sound-audio-licensing');
    expect(slugifyHeading('Using `code` here')).toBe('using-here');
    expect(slugifyHeading('**Bold** title')).toBe('bold-title');
  });
});

describe('createSlugger (per-document dedupe)', () => {
  it('appends -2, -3 on collisions, GitHub-style', () => {
    const slug = createSlugger();
    expect(slug('Overview')).toBe('overview');
    expect(slug('Overview')).toBe('overview-2');
    expect(slug('Overview')).toBe('overview-3');
    expect(slug('Other')).toBe('other');
  });

  it('falls back to "section" for empty/punctuation-only headings', () => {
    const slug = createSlugger();
    expect(slug('!!!')).toBe('section');
    expect(slug('???')).toBe('section-2');
  });
});
