/**
 * guides.ts — server-only registry + loader for the public Docs guides.
 *
 * The markdown lives under `apps/marketing/src/content/user-guide/<locale>/*.md`.
 * English (`en/`) is synced from the repo source of truth `docs/USER-GUIDE/*`
 * by `scripts/sync-user-guide.mjs`; the other locales are translations owned by
 * the localization pipeline. The guides are bundled (committed) inside the app
 * because the production image contains only the app dir, not the repo `docs/`
 * tree at runtime.
 *
 * This module is server-only by construction: it imports `node:fs`, so Next.js
 * will refuse to bundle it into any client component.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_LOCALE, type Locale } from '@/lib/i18n';

/**
 * The allowlist of guide slugs (filename without `.md`). A `/docs/<slug>`
 * route validates its param against this set and `notFound()`s on a miss, so an
 * arbitrary slug can never be used to read a file outside the content dir.
 *
 * Kept identical to the in-app web viewer's allowlist so a single sync source
 * feeds both surfaces.
 */
export const GUIDE_SLUGS = [
  'readme',
  'getting-started',
  'media-library',
  'designer-basics',
  'compositions',
  'playlists',
  'screens-and-pairing',
  'video-walls',
  'schedules',
  'sound-and-audio',
  'admin-guide',
] as const;

export type GuideSlug = (typeof GUIDE_SLUGS)[number];

/**
 * On disk the index guide is `README.md` (uppercase), but the public slug is
 * the lowercase `readme`. Every other slug maps 1:1 to its filename.
 */
function fileNameForSlug(slug: GuideSlug): string {
  return slug === 'readme' ? 'README.md' : `${slug}.md`;
}

export function isGuideSlug(value: string): value is GuideSlug {
  return (GUIDE_SLUGS as readonly string[]).includes(value);
}

const CONTENT_DIR = path.join(process.cwd(), 'src', 'content', 'user-guide');

/**
 * A loaded guide: its raw markdown plus the locale whose file actually
 * supplied it. `localeUsed` differs from the requested locale when a
 * translation is missing and the English fallback was served — the article
 * page surfaces that with a "shown in English" note.
 */
export interface LoadedGuide {
  source: string;
  localeUsed: Locale;
}

async function readFileOrNull(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Read a guide's raw markdown for a locale, falling back to English when the
 * locale has no translation yet. Returns `null` for an unknown slug (the route
 * turns that into a 404).
 *
 * Validating the slug against the allowlist and using a typed `Locale` (which
 * only ever comes from a concrete route segment) before touching the
 * filesystem prevents any path traversal — neither segment is interpolated
 * into a path beyond the known locale dir + filename.
 *
 * The per-request reads from `generateMetadata` and the page body each do a
 * single small filesystem read; the guides are static-on-disk so the duplicate
 * read is negligible.
 */
export async function readGuide(
  locale: Locale,
  slug: string,
): Promise<LoadedGuide | null> {
  if (!isGuideSlug(slug)) return null;
  const file = fileNameForSlug(slug);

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

/**
 * Best-effort title for a guide: the first `# ` heading, falling back to a
 * humanised slug. Used for the page `<title>` and the in-page header label.
 */
export function titleFromMarkdown(source: string, slug: GuideSlug): string {
  const match = /^#\s+(.+)$/m.exec(source);
  if (match && match[1]) return match[1].trim();
  return slug
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
