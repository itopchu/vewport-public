/**
 * Blog / Resources content registry.
 *
 * One typed entry per article. Drives the blog index cards, the article
 * sidebar/prev-next, the per-page metadata, the RSS feed (`/feed.xml`), the
 * ItemList JSON-LD on the index, and the BlogPosting JSON-LD per article.
 *
 * Mirrors the proven `content/verticals/registry.ts` + `content/user-guide`
 * pattern: a typed array + a slug allowlist + a throwing lookup, so an unknown
 * slug fails the build rather than 404-ing at runtime. The article BODY lives in
 * markdown under `content/blog/<locale>/<slug>.md`, read server-side by
 * `posts.ts` (slug-allowlisted, path-traversal-safe, English fallback).
 *
 * EVERY claim in a post must be literally true of the product (the same
 * content↔structured-data parity rule the JSON-LD builders enforce). No
 * fabricated customers, logos, metrics, or competitor prices — category trust +
 * real capabilities only (see apps/marketing/MARKETING-STRATEGY.md).
 */

/** Editorial pillar a post belongs to — used as a small visible chip. */
export type BlogPillar = 'hardware' | 'cost' | 'how-to';

export interface BlogPost {
  /** URL slug under /blog/. Matches the markdown filename without `.md`. Stable across locales. */
  slug: string;
  /** Title — should match the post's `# ` heading so the card and article header agree. */
  title: string;
  /** One-line summary shown on the index card + used as the meta description. */
  description: string;
  /** Display author name. */
  author: string;
  /** ISO publish date, `YYYY-MM-DD`. Drives newest-first ordering + RSS pubDate. */
  datePublished: string;
  /** Optional ISO last-modified date, `YYYY-MM-DD`. */
  dateModified?: string;
  /** Free-text tags surfaced on the card + in the article header. */
  tags: string[];
  /** Editorial pillar. */
  pillar: BlogPillar;
}

/**
 * The articles, newest-first by `datePublished` is NOT assumed here — consumers
 * sort explicitly via {@link postsNewestFirst} so the source order can stay
 * editorial.
 */
export const POSTS: ReadonlyArray<BlogPost> = [
  {
    slug: 'best-hardware-for-digital-signage',
    title: 'Best hardware for digital signage in 2026',
    description:
      'Smart TVs, mini-PCs, Raspberry Pi, and kiosk tablets compared — and why a browser-based player means no proprietary box and no per-device license.',
    author: 'The Vewport Team',
    datePublished: '2026-06-04',
    tags: ['hardware', 'players', 'raspberry-pi', 'smart-tv'],
    pillar: 'hardware',
  },
  {
    slug: 'cut-digital-signage-costs',
    title: 'How to cut digital-signage costs',
    description:
      'Where signage budgets leak — per-screen licensing, throwaway media players, and content churn — and how flat per-workspace pricing and reused hardware bring the bill down.',
    author: 'The Vewport Team',
    datePublished: '2026-06-03',
    tags: ['cost', 'pricing', 'budget', 'roi'],
    pillar: 'cost',
  },
];

export const POST_SLUGS: ReadonlyArray<string> = POSTS.map((p) => p.slug);

export function isPostSlug(slug: string): boolean {
  return POST_SLUGS.includes(slug);
}

/** Look up a post by slug. Throws on an unknown slug (build-time safety). */
export function getPost(slug: string): BlogPost {
  const post = POSTS.find((p) => p.slug === slug);
  if (!post) {
    throw new Error(`Unknown blog post slug: ${slug}`);
  }
  return post;
}

/**
 * Posts sorted newest-first by `datePublished` (ties broken by slug for a
 * stable order). Used by the index grid, the RSS feed, and prev/next.
 */
export function postsNewestFirst(): ReadonlyArray<BlogPost> {
  return [...POSTS].sort((a, b) => {
    if (a.datePublished !== b.datePublished) {
      return a.datePublished < b.datePublished ? 1 : -1;
    }
    return a.slug < b.slug ? -1 : 1;
  });
}

/**
 * Previous / next neighbours in newest-first reading order, for the article
 * footer nav. Returns `null` at the ends.
 */
export function postNeighbours(slug: string): {
  prev: BlogPost | null;
  next: BlogPost | null;
} {
  const ordered = postsNewestFirst();
  const idx = ordered.findIndex((p) => p.slug === slug);
  if (idx === -1) return { prev: null, next: null };
  return {
    prev: idx > 0 ? ordered[idx - 1]! : null,
    next: idx < ordered.length - 1 ? ordered[idx + 1]! : null,
  };
}
