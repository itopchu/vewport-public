/**
 * registry.ts — the public Docs section's static index.
 *
 * Hand-written titles + summaries (kept in English for launch, the same way
 * the pricing/features page copy is inline English today) feed the docs index
 * cards, the article sidebar, prev/next navigation, and the ItemList JSON-LD.
 * Titles match each guide's `# ` heading so the sidebar label and the rendered
 * article header agree.
 *
 * `readme` is intentionally absent from the article surfaces: its markdown IS
 * the index content (the book-analogy overview), so `/docs/readme` redirects to
 * the docs index. `CONTENT_MODEL` below is the structured version of that
 * overview, rendered directly on the index page.
 */

import {
  CalendarClock,
  Compass,
  Grid2x2,
  ImagePlay,
  LayoutGrid,
  ListOrdered,
  ListVideo,
  MonitorPlay,
  Palette,
  ShieldCheck,
  Volume2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { GuideSlug } from './guides';
import { GUIDE_TITLES } from './guide-titles';

export type DocsGroupId = 'getStarted' | 'build' | 'operate' | 'administer';

export interface DocsArticle {
  /** Guide slug (matches the markdown filename without `.md`). */
  slug: Exclude<GuideSlug, 'readme'>;
  /** Title — matches the guide's `# ` heading. */
  title: string;
  /** One-line summary shown on the index card. */
  summary: string;
  /** Which index group the article belongs to. */
  group: DocsGroupId;
  icon: LucideIcon;
}

/**
 * The 10 article guides, in reading order. This order drives the sidebar list
 * and the prev/next links. `readme` is excluded (it's the index).
 */
export const DOCS_ARTICLES: readonly DocsArticle[] = [
  {
    slug: 'getting-started',
    title: 'Getting started',
    summary:
      'The end-to-end first run — from uploading your first image to a live screen in five steps.',
    group: 'getStarted',
    icon: Compass,
  },
  {
    slug: 'media-library',
    title: 'Media library',
    summary:
      'Upload images, videos, and audio, link external URLs and embeds, and reuse assets across every design.',
    group: 'build',
    icon: ImagePlay,
  },
  {
    slug: 'designer-basics',
    title: 'Designer basics',
    summary:
      'Build a screen on the canvas: elements, layers, the properties panel, animation, and live preview.',
    group: 'build',
    icon: Palette,
  },
  {
    slug: 'compositions',
    title: 'Compositions',
    summary:
      'Arrange one or more designs into a reusable page, with library binding and live preview.',
    group: 'build',
    icon: LayoutGrid,
  },
  {
    slug: 'playlists',
    title: 'Playlists & advance conditions',
    summary:
      'Sequence compositions and control timing — durations, on-end, replays, and transitions.',
    group: 'build',
    icon: ListVideo,
  },
  {
    slug: 'screens-and-pairing',
    title: 'Screens & pairing',
    summary:
      'Pair any display with a 6-character code, assign content, and understand the security model.',
    group: 'operate',
    icon: MonitorPlay,
  },
  {
    slug: 'video-walls',
    title: 'Video walls',
    summary:
      'Stitch several screens into one canvas — grid layouts, screen attachment, and bezel accounting.',
    group: 'operate',
    icon: Grid2x2,
  },
  {
    slug: 'schedules',
    title: 'Schedules',
    summary:
      'Decide what plays when — time-of-day and day-of-week rules, emergency override, and the Sleep rule.',
    group: 'operate',
    icon: CalendarClock,
  },
  {
    slug: 'sound-and-audio',
    title: 'Sound & audio licensing',
    summary:
      'Use audio responsibly — mute defaults, public-performance rights, and practical tips.',
    group: 'operate',
    icon: Volume2,
  },
  {
    slug: 'admin-guide',
    title: 'Admin guide',
    summary:
      'Organizations, users & roles, billing and plans, and the screen-pairing security model.',
    group: 'administer',
    icon: ShieldCheck,
  },
] as const;

/** The group order on the index page. Labels come from the i18n `docs.index.groups` block. */
export const DOCS_GROUP_ORDER: readonly DocsGroupId[] = [
  'getStarted',
  'build',
  'operate',
  'administer',
];

/** Slug → article lookup. */
const BY_SLUG = new Map<string, DocsArticle>(DOCS_ARTICLES.map((a) => [a.slug, a]));

export function getArticle(slug: string): DocsArticle | undefined {
  return BY_SLUG.get(slug);
}

/**
 * The guide's title in the requested locale, sourced from the translated `# `
 * headings (generated into guide-titles.ts). Falls back to English, then to the
 * registry title, so the nav never shows a blank label.
 */
export function localizedGuideTitle(locale: string, slug: string): string {
  return (
    GUIDE_TITLES[locale]?.[slug] ??
    GUIDE_TITLES.en?.[slug] ??
    getArticle(slug)?.title ??
    slug
  );
}

/**
 * Previous / next neighbours in reading order, for the article footer nav.
 * Returns `null` at the ends.
 */
export function neighbours(slug: string): {
  prev: DocsArticle | null;
  next: DocsArticle | null;
} {
  const idx = DOCS_ARTICLES.findIndex((a) => a.slug === slug);
  if (idx === -1) return { prev: null, next: null };
  return {
    prev: idx > 0 ? DOCS_ARTICLES[idx - 1]! : null,
    next: idx < DOCS_ARTICLES.length - 1 ? DOCS_ARTICLES[idx + 1]! : null,
  };
}

export interface ContentModelStep {
  layer: string;
  what: string;
  analogy: string;
  icon: LucideIcon;
}

/**
 * The "book analogy" content model from the guide index (README.md). Rendered
 * as a visual row on the docs index so the hierarchy is clear at a glance:
 * Media → Design → Composition → Playlist → Screen → Video wall → Schedule.
 */
export const CONTENT_MODEL: readonly ContentModelStep[] = [
  { layer: 'Media', what: 'Images, video, audio, and embeds you upload or link.', analogy: 'Raw photos and clips', icon: ImagePlay },
  { layer: 'Design', what: 'One screen layout — text, media, shapes, animation.', analogy: 'A single illustrated page', icon: Palette },
  { layer: 'Composition', what: 'One or more designs arranged on a page.', analogy: 'A chapter', icon: LayoutGrid },
  { layer: 'Playlist', what: 'An ordered sequence of compositions that loop.', analogy: 'The reading order', icon: ListOrdered },
  { layer: 'Screen', what: 'A paired display that plays a playlist.', analogy: 'The reader', icon: MonitorPlay },
  { layer: 'Video wall', what: 'Several screens stitched into one canvas.', analogy: 'A fold-out poster', icon: Grid2x2 },
  { layer: 'Schedule', what: 'Rules for what plays when — time, day, sleep.', analogy: 'The timetable', icon: CalendarClock },
] as const;
