'use client';

/**
 * HelpCenter — the in-app `/help` hub (item 18 link target).
 *
 * A well-organized help home (NOT a docs site): a search box, a highlighted
 * "Start here" strip, the book-analogy content model, and the USER-GUIDE
 * topics grouped into the same four categories the marketing docs use
 * (getStarted → build → operate → administer). Each topic opens its guide
 * IN-APP at `/help/<slug>` (rendered from the markdown bundled under
 * `src/content/user-guide/*`) so non-technical operators never leave the app.
 *
 * VISUAL PARITY with the marketing v3 "type-led" docs redesign
 * (`apps/marketing/.../v3/docs/*`): the content model renders as a clean
 * label/value spec table (NO step numbers, NO per-step icons, NO connector
 * arrows) and each topic is a title + summary card whose whole surface is the
 * link (NO decorative icon, NO "Read guide" affordance copy) — hierarchy is
 * carried by type and spacing alone, not iconography.
 *
 * Deep-link contract: every topic card keeps the legacy anchor id
 * (`#getting-started`, `#designs`, `#playlists`, …) with `scroll-mt` so the
 * empty-state "Learn more" links still land on the right card.
 *
 * NEXT_PUBLIC_DOCS_BASE_URL remains an OPTIONAL escape hatch: when set (e.g. a
 * hosted docs mirror) the per-topic links point there and open in a new tab.
 * Unset (the default), guides render in-app.
 */

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Compass, Palette, Search, Wand2 } from 'lucide-react';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { useUIStore } from '@/stores/uiStore';
import { env } from '@/lib/env';
import { cn } from '@/lib/utils';
import {
  CONTENT_MODEL,
  HELP_CATEGORY_ORDER,
  HELP_TOPICS,
  type HelpTopic,
} from '@/content/user-guide/help-registry';

/**
 * Optional external docs mirror. When set, per-topic links point at
 * `<base>/<slug>.md` and open in a new tab; otherwise guides render in-app at
 * `/help/<slug>` (the default).
 */
const EXTERNAL_DOCS_BASE = process.env.NEXT_PUBLIC_DOCS_BASE_URL ?? null;

/** Resolve the link target + new-tab semantics for a topic. */
function topicHref(slug: string): { href: string; external: boolean } {
  return EXTERNAL_DOCS_BASE
    ? { href: `${EXTERNAL_DOCS_BASE}/${slug}.md`, external: true }
    : { href: `/help/${slug}`, external: false };
}

interface TopicCardProps {
  topic: HelpTopic;
  title: string;
  body: string;
  /** Render the highlighted "Start here" treatment (ring + accent-soft fill). */
  highlighted?: boolean;
  /**
   * When true (the default) the card carries the canonical deep-link anchor id
   * + `data-testid`. A topic can appear twice in default view — once in the
   * "Start here" strip and once in its category section — so the duplicate
   * (the popular strip) sets this `false` to keep ids unique and the
   * `/help#<anchor>` deep-links pointing at the stable category card.
   */
  anchored?: boolean;
}

function TopicCard({
  topic,
  title,
  body,
  highlighted = false,
  anchored = true,
}: TopicCardProps): JSX.Element {
  const { href, external } = topicHref(topic.slug);
  const anchorProps = anchored
    ? { id: topic.anchor, 'data-testid': `help-topic-${topic.anchor}` }
    : {};

  // The whole card is the link (no icon, no affordance copy): hover state +
  // type carry the "this is clickable" signal, matching the marketing docs.
  const className = cn(
    'group relative flex flex-col gap-2 rounded-lg border p-4 transition-[border-color,box-shadow] duration-200 sm:p-5',
    'bg-[color:var(--surface-1)] border-[color:var(--border-1)]',
    'hover:border-[color:var(--border-2)]',
    'hover:shadow-[0_4px_12px_-4px_color-mix(in_oklch,var(--accent)_15%,transparent)]',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
    'scroll-mt-24',
    highlighted &&
      'border-[color:var(--accent-ring)] bg-[color:var(--accent-soft)] ring-1 ring-[color:var(--accent-ring)]',
  );

  const cardBody = (
    <>
      <h3 className="font-display text-base font-semibold text-[color:var(--text-1)] transition-colors group-hover:text-[color:var(--accent-text)]">
        {title}
      </h3>
      <p className="text-sm leading-snug text-[color:var(--text-2)]">{body}</p>
    </>
  );

  // External mirror uses a raw anchor (new tab); the in-app default uses next/link.
  return external ? (
    <a
      {...anchorProps}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {cardBody}
    </a>
  ) : (
    <Link {...anchorProps} href={href} className={className}>
      {cardBody}
    </Link>
  );
}

export function HelpCenter(): JSX.Element {
  const t = useTranslations('help');
  const launchTour = useUIStore((s) => s.launchTour);
  const [query, setQuery] = useState('');

  // Pre-translate each topic once so search can match the visible title + body,
  // and so cards don't re-translate on every keystroke. The kiosk + sites
  // cards hide while the kiosk system is dark (env.kioskEnabled) — the
  // registry entries stay intact so /help/<slug> remains servable by URL.
  const localized = useMemo(
    () =>
      HELP_TOPICS.filter(
        (topic) =>
          env.kioskEnabled || (topic.slug !== 'kiosk' && topic.slug !== 'sites'),
      ).map((topic) => ({
        topic,
        title: t(`topics.${topic.i18nKey}.title`),
        body: t(`topics.${topic.i18nKey}.body`),
      })),
    [t],
  );

  const trimmed = query.trim().toLowerCase();
  const isSearching = trimmed.length > 0;
  const results = useMemo(
    () =>
      isSearching
        ? localized.filter(
            ({ title, body }) =>
              title.toLowerCase().includes(trimmed) ||
              body.toLowerCase().includes(trimmed),
          )
        : localized,
    [localized, isSearching, trimmed],
  );

  const popular = localized.filter(({ topic }) => topic.popular);

  return (
    <div className="space-y-8">
      <PageHeader
        title={t('page.title')}
        description={t('page.description')}
        actions={
          <>
            <Button
              variant="primary"
              onClick={() => launchTour('guided-build', { restart: true })}
              data-testid="help-launch-guided-build-tour"
            >
              <Wand2 className="h-4 w-4" />
              {t('actions.guidedBuildTour')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => launchTour('nav', { restart: true })}
              data-testid="help-launch-nav-tour"
            >
              <Compass className="h-4 w-4" />
              {t('actions.navTour')}
            </Button>
            <Button
              variant="ghost"
              onClick={() => launchTour('designer', { restart: true })}
              data-testid="help-launch-designer-tour"
            >
              <Palette className="h-4 w-4" />
              {t('actions.designerTour')}
            </Button>
          </>
        }
      />

      {/* Search */}
      <div className="relative max-w-xl">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-[1.125rem] w-[1.125rem] -translate-y-1/2 text-[color:var(--text-3)]"
          aria-hidden
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
          data-testid="help-search"
          className="h-10 w-full rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] pl-10 pr-3 text-sm text-[color:var(--text-1)] placeholder:text-[color:var(--text-3)] focus:border-[color:var(--accent)] focus:outline-none focus:ring-2 focus:ring-[color:var(--accent-ring)]"
        />
      </div>

      {isSearching ? (
        /* Search mode — one flat results grid. */
        results.length > 0 ? (
          <div
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
            data-testid="help-search-results"
          >
            {results.map(({ topic, title, body }) => (
              <TopicCard key={topic.anchor} topic={topic} title={title} body={body} />
            ))}
          </div>
        ) : (
          <p
            className="rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-6 text-center text-sm text-[color:var(--text-2)]"
            data-testid="help-search-no-results"
          >
            {t('search.noResults')}
          </p>
        )
      ) : (
        <>
          {/* Start here — the canonical first-run path. */}
          {popular.length > 0 ? (
            <section className="space-y-3" data-testid="help-popular">
              <h2 className="font-display text-base font-semibold text-[color:var(--text-1)]">
                {t('popular.title')}
              </h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {popular.map(({ topic, title, body }) => (
                  <TopicCard
                    key={`popular-${topic.anchor}`}
                    topic={topic}
                    title={title}
                    body={body}
                    highlighted
                    anchored={false}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {/* Content model — the book analogy as a clean label/value spec table
              (no step numbers, no icons, no connector arrows; matches the
              marketing v3 docs ContentModelRows surface). */}
          <section className="space-y-3" data-testid="help-content-model">
            <div>
              <h2 className="font-display text-base font-semibold text-[color:var(--text-1)]">
                {t('contentModel.title')}
              </h2>
              <p className="mt-1 text-sm text-[color:var(--text-2)]">
                {t('contentModel.subtitle')}
              </p>
            </div>
            <div className="overflow-hidden rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)]">
              <dl className="divide-y divide-[color:var(--border-1)]">
                {CONTENT_MODEL.map((step) => (
                  <div
                    key={step.i18nKey}
                    data-testid={`help-content-model-step-${step.anchor}`}
                    className="flex flex-col gap-1 px-4 py-3.5 transition-colors hover:bg-[color:var(--surface-2)] sm:flex-row sm:items-baseline sm:gap-6 sm:px-5"
                  >
                    <dt className="w-40 shrink-0 font-display text-sm font-semibold text-[color:var(--text-1)]">
                      {t(`contentModel.layers.${step.i18nKey}`)}
                    </dt>
                    <dd className="text-sm leading-snug text-[color:var(--text-2)]">
                      {t(`contentModel.descriptions.${step.i18nKey}`)}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>

          {/* Category sections. */}
          {HELP_CATEGORY_ORDER.map((category) => {
            const items = localized.filter(
              ({ topic }) => topic.category === category,
            );
            if (items.length === 0) return null;
            return (
              <section key={category} className="space-y-4">
                <h2
                  id={`category-${category}`}
                  className="scroll-mt-24 font-display text-lg font-semibold text-[color:var(--text-1)]"
                >
                  {t(`categories.${category}`)}
                </h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {items.map(({ topic, title, body }) => (
                    <TopicCard
                      key={topic.anchor}
                      topic={topic}
                      title={title}
                      body={body}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
