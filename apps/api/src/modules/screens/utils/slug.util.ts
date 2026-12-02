import { randomBytes } from 'crypto';

/**
 * Crockford base32 alphabet — no 0/O, 1/I/L/l — matches the pairing-code
 * alphabet so users already understand it's unambiguous. Used for the
 * 4-character random suffix on screen slugs.
 */
const CROCKFORD_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Convert a free-form name into a URL-safe slug stem.
 *   - lowercase
 *   - non-alphanumeric runs collapsed to `-`
 *   - trimmed leading/trailing `-`
 *   - capped at 40 chars
 *   - falls back to `screen` if the stem is empty (e.g. name is all punctuation)
 */
export function slugifyScreenName(name: string): string {
  const collapsed = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');
  return collapsed.length > 0 ? collapsed : 'screen';
}

/**
 * Four-character Crockford base32 suffix. 30^4 = ~810k combinations.
 * The service retries up to N times on unique-index collision, so the
 * effective uniqueness budget is far higher than the raw namespace.
 */
export function randomSlugSuffix(): string {
  const bytes = randomBytes(4);
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    const idx = bytes[i]! % CROCKFORD_ALPHABET.length;
    out += CROCKFORD_ALPHABET[idx];
  }
  return out;
}

/**
 * Compose a fresh slug: `<stem>-<suffix>`. Stable re-runs produce different
 * slugs because of the random suffix — the caller is responsible for
 * collision retry via a unique index.
 */
export function buildScreenSlug(name: string): string {
  return slugifyScreenName(name) + '-' + randomSlugSuffix();
}
