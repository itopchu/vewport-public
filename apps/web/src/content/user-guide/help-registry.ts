/**
 * help-registry.ts — the client-safe index for the in-app Help center (`/help`).
 *
 * This is the web app's local port of the marketing docs registry
 * (`apps/marketing/src/content/user-guide/registry.ts`): it models the same
 * four-category taxonomy (getStarted → build → operate → administer), the same
 * reading order, the same Lucide icons, and the same book-analogy CONTENT_MODEL.
 * We deliberately DUPLICATE rather than import across apps (the marketing app is
 * a separate Next.js project with its own bundler boundary).
 *
 * Unlike `guides.ts` — which imports `node:fs` and is therefore server-only —
 * this module pulls in NOTHING node-specific, so it is safe to import from the
 * `'use client'` HelpCenter component.
 *
 * Every `slug` here MUST exist in {@link GUIDE_SLUGS} (the security allowlist in
 * `guides.ts`): the per-topic links resolve to `/help/<slug>`, and that route
 * validates the slug against the allowlist before reading any file. The registry
 * is a strict SUBSET of the allowlist. `readme` is intentionally absent as a
 * card — its markdown IS the book-analogy overview, rendered on the hub as
 * {@link CONTENT_MODEL} rather than a standalone topic card.
 */

import {
  CalendarClock,
  Compass,
  Grid2x2,
  Image as ImageIcon,
  LayoutGrid,
  ListOrdered,
  ListVideo,
  MapPin,
  Monitor,
  MonitorPlay,
  Palette,
  ShieldCheck,
  Sparkles,
  Store,
  Volume2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { GuideSlug } from './guides';

/** The four help categories, mirroring the marketing docs groups. */
export type HelpCategory = 'getStarted' | 'build' | 'operate' | 'administer';

export interface HelpTopic {
  /**
   * In-app guide slug (matches the markdown filename without `.md`). MUST be a
   * member of {@link GuideSlug} so `/help/<slug>` resolves; `readme` is excluded
   * by typing this against the non-`readme` slugs.
   */
  slug: Exclude<GuideSlug, 'readme'>;
  /**
   * Anchor id — preserved verbatim from the legacy flat hub so the empty-state
   * "Learn more" deep-links (`/help#designs`, `/help#screens`, …) still land.
   * The card renders `id={anchor}` with `scroll-mt` so the browser scrolls it
   * clear of the sticky header.
   */
  anchor: string;
  icon: LucideIcon;
  /** i18n sub-key under `help.topics.*` (matches the existing message keys). */
  i18nKey: string;
  category: HelpCategory;
  /**
   * Marks a card on the canonical first-run path. The hub surfaces these in a
   * highlighted "Start here" strip above the category sections so a first-time
   * operator sees the happy path first.
   */
  popular?: boolean;
}

/**
 * The 13 topic cards, in reading order — the same order that drives the
 * marketing docs sidebar and the guide-viewer prev/next links. `use-cases` is
 * web-only (it has no marketing-docs counterpart) and sits in `getStarted`
 * alongside the getting-started overview. `sound-and-audio` is now surfaced
 * (the legacy flat hub silently omitted it).
 */
export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    slug: 'getting-started',
    anchor: 'getting-started',
    icon: Compass,
    i18nKey: 'gettingStarted',
    category: 'getStarted',
    popular: true,
  },
  {
    slug: 'use-cases',
    anchor: 'use-cases',
    icon: Sparkles,
    i18nKey: 'useCases',
    category: 'getStarted',
  },
  {
    slug: 'media-library',
    anchor: 'media',
    icon: ImageIcon,
    i18nKey: 'media',
    category: 'build',
  },
  {
    slug: 'designer-basics',
    anchor: 'designs',
    icon: Palette,
    i18nKey: 'designs',
    category: 'build',
    popular: true,
  },
  {
    slug: 'compositions',
    anchor: 'compositions',
    icon: LayoutGrid,
    i18nKey: 'compositions',
    category: 'build',
  },
  {
    slug: 'playlists',
    anchor: 'playlists',
    icon: ListVideo,
    i18nKey: 'playlists',
    category: 'build',
  },
  {
    slug: 'screens-and-pairing',
    anchor: 'screens',
    icon: Monitor,
    i18nKey: 'screens',
    category: 'operate',
    popular: true,
  },
  {
    slug: 'video-walls',
    anchor: 'video-walls',
    icon: Grid2x2,
    i18nKey: 'videoWalls',
    category: 'operate',
  },
  {
    slug: 'schedules',
    anchor: 'schedules',
    icon: CalendarClock,
    i18nKey: 'schedules',
    category: 'operate',
  },
  {
    slug: 'sound-and-audio',
    anchor: 'sound-and-audio',
    icon: Volume2,
    i18nKey: 'sound-and-audio',
    category: 'operate',
  },
  {
    slug: 'kiosk',
    anchor: 'kiosk',
    icon: Store,
    i18nKey: 'kiosk',
    category: 'operate',
  },
  {
    slug: 'sites',
    anchor: 'sites',
    icon: MapPin,
    i18nKey: 'sites',
    category: 'operate',
  },
  {
    slug: 'admin-guide',
    anchor: 'admin',
    icon: ShieldCheck,
    i18nKey: 'admin',
    category: 'administer',
  },
] as const;

/** Category render order on the hub. Labels come from `help.categories.<id>`. */
export const HELP_CATEGORY_ORDER: readonly HelpCategory[] = [
  'getStarted',
  'build',
  'operate',
  'administer',
];

/** slug → topic lookup, for the guide viewer's breadcrumb/category resolution. */
const BY_SLUG = new Map<string, HelpTopic>(HELP_TOPICS.map((topic) => [topic.slug, topic]));

/** The topic for a slug, or `undefined` for an unknown / index slug. */
export function getHelpTopic(slug: string): HelpTopic | undefined {
  return BY_SLUG.get(slug);
}

/**
 * Previous / next neighbours in reading order, for the guide viewer footer nav.
 * Returns `null` at the ends (or for a slug not in the registry, e.g. `readme`).
 */
export function neighbours(slug: string): {
  prev: HelpTopic | null;
  next: HelpTopic | null;
} {
  const idx = HELP_TOPICS.findIndex((topic) => topic.slug === slug);
  if (idx === -1) return { prev: null, next: null };
  return {
    prev: idx > 0 ? HELP_TOPICS[idx - 1]! : null,
    next: idx < HELP_TOPICS.length - 1 ? HELP_TOPICS[idx + 1]! : null,
  };
}

export interface ContentModelStep {
  /**
   * i18n sub-key. The localized layer NAME stays at
   * `help.contentModel.layers.<i18nKey>` (already translated in all 10 locales)
   * and the one-line "what it is" is the NEW sibling
   * `help.contentModel.descriptions.<i18nKey>` (per-step copy ported from the
   * marketing registry). Kept as separate namespaces so the existing label keys
   * are untouched (a key can't be both a string and an object).
   */
  i18nKey: string;
  icon: LucideIcon;
  /**
   * The {@link HelpTopic.anchor} this layer deep-links to (`/help#<anchor>`), so
   * each pipeline step is a jump to its full guide card on the hub. Every value
   * is the anchor of a real topic in {@link HELP_TOPICS}.
   */
  anchor: string;
}

/**
 * The "book analogy" content model, ported from the marketing registry's
 * CONTENT_MODEL (which is the structured form of the README index guide):
 * Media → Design → Composition → Playlist → Screen → Video wall → Schedule.
 * Each step carries its target topic {@link ContentModelStep.anchor} so the hub
 * renders it as a connected pipeline whose layer names link to their guides.
 * Labels stay under `help.contentModel.layers.<i18nKey>`; the one-line "what it
 * is" lives under the sibling `help.contentModel.descriptions.<i18nKey>`.
 */
export const CONTENT_MODEL: readonly ContentModelStep[] = [
  { i18nKey: 'media', icon: ImageIcon, anchor: 'media' },
  { i18nKey: 'design', icon: Palette, anchor: 'designs' },
  { i18nKey: 'composition', icon: LayoutGrid, anchor: 'compositions' },
  { i18nKey: 'playlist', icon: ListOrdered, anchor: 'playlists' },
  { i18nKey: 'screen', icon: MonitorPlay, anchor: 'screens' },
  { i18nKey: 'videoWall', icon: Grid2x2, anchor: 'video-walls' },
  { i18nKey: 'schedule', icon: CalendarClock, anchor: 'schedules' },
] as const;
