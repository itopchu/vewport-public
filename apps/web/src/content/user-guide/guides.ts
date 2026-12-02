/**
 * guides.ts — server-only registry + loader for the in-app USER-GUIDE docs.
 *
 * The markdown lives alongside this file in `apps/web/src/content/user-guide/*.md`
 * (copied from `docs/USER-GUIDE/*` so the guides ship with the web bundle and do
 * not depend on the repo layout at runtime). This module is the single source of
 * truth for which slugs are valid and how their markdown is read.
 *
 * This module is server-only by construction: it imports `node:fs`, so Next.js
 * will refuse to bundle it into any client component. (`server-only` is not a
 * dependency of this app and is intentionally not added.)
 */

import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The allowlist of guide slugs (filename without `.md`). The `/help/[slug]`
 * route validates its param against this set and `notFound()`s on a miss, so an
 * arbitrary slug can never be used to read a file outside this directory.
 */
export const GUIDE_SLUGS = [
  'readme',
  'getting-started',
  'use-cases',
  'media-library',
  'designer-basics',
  'compositions',
  'playlists',
  'screens-and-pairing',
  'video-walls',
  'schedules',
  'sound-and-audio',
  'kiosk',
  'sites',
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

/**
 * Resolve the directory that holds the guide markdown.
 *
 * The naïve `path.join(process.cwd(), 'src', 'content', 'user-guide')` only
 * works when the process launches from `apps/web` (dev + tests). In a Next.js
 * standalone production image the server is started as `node apps/web/server.js`
 * from `/app`, so `process.cwd()` is `/app` while the guides ship at
 * `/app/apps/web/src/content/user-guide`, and the compiled module itself lives
 * under `.next/server/…`. Neither cwd-relative nor a single module-relative
 * guess is reliable across both layouts.
 *
 * We therefore probe an ordered list of candidate base directories — anchored to
 * BOTH this module's location and the working directory, and to the two cwd
 * shapes the server can launch from (`apps/web` in dev, the monorepo root in
 * standalone) — and use the first that actually contains the guides. The result
 * is memoised so the probe runs at most once per process. Each candidate is
 * `path.resolve`d up-front, so the slug (already validated by the allowlist) is
 * never interpolated into the base path.
 */
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

const CONTENT_DIR_CANDIDATES: readonly string[] = [
  // 1. Source layout: the markdown sits next to this module (dev, tests, and a
  //    server build that keeps source colocated).
  MODULE_DIR,
  // 2. Module-relative walk to the app's `src/content/user-guide` — covers a
  //    compiled module under `.next/server/…` whose source root is `apps/web`.
  path.resolve(MODULE_DIR, '..', '..', '..', 'src', 'content', 'user-guide'),
  // 3. cwd === apps/web (dev server / vitest).
  path.resolve(process.cwd(), 'src', 'content', 'user-guide'),
  // 4. cwd === monorepo root (standalone: `node apps/web/server.js` from /app),
  //    where the file tracer / Dockerfile fallback lands the guides.
  path.resolve(process.cwd(), 'apps', 'web', 'src', 'content', 'user-guide'),
];

let resolvedContentDir: string | null = null;

async function dirHasGuides(dir: string): Promise<boolean> {
  try {
    await access(path.join(dir, 'README.md'));
    return true;
  } catch {
    return false;
  }
}

async function resolveContentDir(): Promise<string> {
  if (resolvedContentDir !== null) return resolvedContentDir;
  for (const candidate of CONTENT_DIR_CANDIDATES) {
    if (await dirHasGuides(candidate)) {
      resolvedContentDir = candidate;
      return candidate;
    }
  }
  // Fall back to the source-colocated dir so a read still attempts the most
  // likely location and surfaces a real error path (the caller maps a failed
  // read to a 404) rather than resolving against an undefined directory.
  resolvedContentDir = MODULE_DIR;
  return MODULE_DIR;
}

/**
 * Read a guide's raw markdown. Returns `null` for an unknown slug (the route
 * turns that into a 404). Validating the slug against the allowlist before
 * touching the filesystem prevents any path traversal — the slug is never
 * interpolated into a path beyond the known filename.
 */
export async function readGuide(slug: string): Promise<string | null> {
  if (!isGuideSlug(slug)) return null;
  try {
    const dir = await resolveContentDir();
    const filePath = path.join(dir, fileNameForSlug(slug));
    return await readFile(filePath, 'utf8');
  } catch {
    // A missing file (should not happen given the allowlist) is treated as a
    // 404 by the caller rather than a 500.
    return null;
  }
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
