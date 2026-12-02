/**
 * Strip a slug-style input to only the characters that can appear in a
 * valid URL-safe slug (lowercase a–z, digits, single dashes).
 *
 * Used by the live `onChange` handlers on the org-slug and screen-slug
 * inputs so typing an illegal character (capital letter, space, "@", etc.)
 * never lands in the input. The final pattern check (no leading/trailing
 * dashes, no `--`) still runs as a zod validator on submit — this only
 * blocks characters that are unambiguously wrong.
 */
export function sanitizeSlugInput(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9-]/g, '');
}
