'use client';

import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import {
  DOCS_ARTICLES,
  DOCS_GROUP_ORDER,
  localizedGuideTitle,
  type DocsGroupId,
} from '@/content/user-guide/registry';
import type { Locale } from '@/lib/i18n';
import { GuideCard } from './GuideCard';
import { GuideGroup } from './GuideGroup';

const SEARCH_DEBOUNCE_MS = 200;

/**
 * Deliberate i18n exception: this is a small, local translation map instead
 * of keys pulled from `src/lib/i18n/messages/*.ts`. Those message files are
 * owned by a concurrent Phase 7 content workstream — adding keys there
 * mid-flight would collide. The two strings here (search placeholder + the
 * "no guides match" empty state) are short, stable UI chrome unlikely to
 * need copy iteration, so a local map is a reasonable one-off. If a second
 * component ever needs this trick, promote both into the registry instead
 * of duplicating it.
 */
const SEARCH_COPY: Record<Locale, { placeholder: string; empty: (query: string) => string }> = {
  en: { placeholder: 'Search guides…', empty: (q) => `No guides match "${q}".` },
  nl: { placeholder: 'Zoek in gidsen…', empty: (q) => `Geen gidsen gevonden voor "${q}".` },
  de: { placeholder: 'Anleitungen durchsuchen…', empty: (q) => `Keine Anleitungen gefunden für „${q}“.` },
  fr: { placeholder: 'Rechercher un guide…', empty: (q) => `Aucun guide ne correspond à « ${q} ».` },
  es: { placeholder: 'Buscar guías…', empty: (q) => `No se encontraron guías para "${q}".` },
  it: { placeholder: 'Cerca nelle guide…', empty: (q) => `Nessuna guida trovata per "${q}".` },
  pt: { placeholder: 'Pesquisar guias…', empty: (q) => `Nenhum guia encontrado para "${q}".` },
  pl: { placeholder: 'Szukaj w przewodnikach…', empty: (q) => `Nie znaleziono przewodników dla „${q}”.` },
  ru: { placeholder: 'Поиск по руководствам…', empty: (q) => `Руководства не найдены по запросу «${q}».` },
  tr: { placeholder: 'Kılavuzlarda ara…', empty: (q) => `"${q}" için kılavuz bulunamadı.` },
};

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

interface DocsSearchProps {
  locale: Locale;
  /** Localized group labels (i18n `docs.index.groups`), keyed by group id. */
  groupTitles: Record<DocsGroupId, string>;
  className?: string;
}

/**
 * Client-side filter over the 10-article docs registry (`DOCS_ARTICLES`) —
 * no index build, no new dependency. Matches the (localized) title and the
 * English summary; matching stays snappy at this catalog size so a plain
 * substring `includes` is enough. Debounced so fast typing doesn't
 * re-render on every keystroke. Empty query renders the normal grouped
 * index (unchanged behaviour); a non-empty query renders one flat grid of
 * matches, or the localized empty state.
 */
export function DocsSearch({ locale, groupTitles, className }: DocsSearchProps): JSX.Element {
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const copy = SEARCH_COPY[locale];
  const normalizedQuery = debouncedQuery.trim().toLowerCase();
  const isFiltering = normalizedQuery !== '';

  const matches = useMemo(() => {
    if (!isFiltering) {
      return null;
    }
    return DOCS_ARTICLES.filter((article) => {
      const title = localizedGuideTitle(locale, article.slug).toLowerCase();
      const summary = article.summary.toLowerCase();
      return title.includes(normalizedQuery) || summary.includes(normalizedQuery);
    });
  }, [isFiltering, normalizedQuery, locale]);

  return (
    <div className={className}>
      <div className="relative max-w-md">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3"
        />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={copy.placeholder}
          aria-label={copy.placeholder}
          className="h-11 w-full rounded-md border border-line bg-bg-elevated pl-9 pr-3 text-sm text-ink-1 placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
        />
      </div>

      {/* Announces result-count changes to screen-reader users without a visible live counter. */}
      <p role="status" className="sr-only">
        {matches !== null ? matches.length : ''}
      </p>

      {matches === null ? (
        <div className="mt-10 space-y-10 sm:mt-16 sm:space-y-16">
          {DOCS_GROUP_ORDER.map((groupId) => (
            <GuideGroup
              key={groupId}
              locale={locale}
              groupId={groupId}
              title={groupTitles[groupId]}
            />
          ))}
        </div>
      ) : matches.length === 0 ? (
        <p className="mt-10 text-sm text-ink-2 sm:mt-16">{copy.empty(debouncedQuery)}</p>
      ) : (
        <div className="mt-10 grid grid-cols-2 gap-3 sm:mt-16 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
          {matches.map((article) => (
            <GuideCard
              key={article.slug}
              locale={locale}
              article={article}
              title={localizedGuideTitle(locale, article.slug)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
