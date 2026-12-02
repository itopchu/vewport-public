/**
 * posts.ts — server-only loader for the public Blog / Resources articles.
 *
 * The markdown lives under `apps/marketing/src/content/blog/<locale>/<slug>.md`.
 * English (`en/`) is the source of truth; the other locales currently carry a
 * copy of the English body (the reader falls back to English when a locale file
 * is missing or empty, exactly like the user-guide loader). The posts are
 * bundled (committed) inside the app because the production image contains only
 * the app dir, not the repo at runtime.
 *
 * This module is server-only by construction: it imports `node:fs`, so Next.js
 * will refuse to bundle it into any client component.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_LOCALE, type Locale } from '@/lib/i18n';
import { isPostSlug } from './registry';

const CONTENT_DIR = path.join(process.cwd(), 'src', 'content', 'blog');

/**
 * A loaded post: its raw markdown plus the locale whose file actually supplied
 * it. `localeUsed` differs from the requested locale when a translation is
 * missing and the English fallback was served — the article page surfaces that
 * with a "shown in English" note.
 */
export interface LoadedPost {
  source: string;
  localeUsed: Locale;
}

async function readFileOrNull(filePath: string): Promise<string | null> {
  try {
    const contents = await readFile(filePath, 'utf8');
    return contents.trim().length === 0 ? null : contents;
  } catch {
    return null;
  }
}

/**
 * Read a post's raw markdown for a locale, falling back to English when the
 * locale has no translation (or only an empty file). Returns `null` for an
 * unknown slug (the route turns that into a 404).
 *
 * Validating the slug against the allowlist and using a typed `Locale` (which
 * only ever comes from a concrete route segment) before touching the filesystem
 * prevents any path traversal — neither segment is interpolated into a path
 * beyond the known locale dir + `<slug>.md` filename.
 */
export async function readPost(
  locale: Locale,
  slug: string,
): Promise<LoadedPost | null> {
  if (!isPostSlug(slug)) return null;
  const file = `${slug}.md`;

  const requested = await readFileOrNull(path.join(CONTENT_DIR, locale, file));
  if (requested !== null) return { source: requested, localeUsed: locale };

  if (locale !== DEFAULT_LOCALE) {
    const english = await readFileOrNull(
      path.join(CONTENT_DIR, DEFAULT_LOCALE, file),
    );
    if (english !== null) return { source: english, localeUsed: DEFAULT_LOCALE };
  }

  return null;
}
