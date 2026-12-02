'use client';

import { useMemo, useTransition } from 'react';
import { Languages } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { setLocaleAction } from '@/i18n/actions';
import { LOCALES, LOCALE_LABELS, type Locale } from '@/i18n/routing';
import { Combobox, type ComboboxOption } from '@/components/shared/combobox';

/**
 * Compact dashboard-language control. Renders the current language
 * (flag + native name) as a combobox trigger that opens a searchable
 * list of the 10 supported locales. Embedded inside the Profile card —
 * it intentionally ships WITHOUT its own Card chrome.
 *
 * Untranslated ("coming soon") stub locales are listed but disabled, so
 * the picker still advertises the roadmap without letting a user switch
 * into an English-only stub. Selecting a locale persists it server-side
 * (`setLocaleAction`), whose `revalidatePath('/', 'layout')` re-renders the
 * route with the new catalog — no client refresh needed.
 */
export function LanguageSettingsCard(): JSX.Element {
  const t = useTranslations('settings.language');
  const activeLocale = useLocale() as Locale;
  const [pending, startTransition] = useTransition();

  const options = useMemo<ReadonlyArray<ComboboxOption<Locale>>>(
    () =>
      LOCALES.map((loc) => {
        const meta = LOCALE_LABELS[loc];
        const showEnglishName =
          meta.translated && meta.englishName !== meta.nativeName;
        return {
          value: loc,
          label: meta.nativeName,
          description: !meta.translated
            ? t('comingSoon')
            : showEnglishName
              ? meta.englishName
              : undefined,
          leading: meta.flag,
          keywords: [
            loc,
            meta.nativeName,
            meta.englishName,
          ]
            .join(' ')
            .toLowerCase(),
          disabled: !meta.translated,
        };
      }),
    [t],
  );

  const handleChange = (next: Locale): void => {
    if (next === activeLocale || pending) return;
    startTransition(() => {
      // `setLocaleAction` persists the cookie AND calls
      // `revalidatePath('/', 'layout')`, which re-renders every route
      // below the root layout with the new catalog. No client
      // `router.refresh()` — that triggered a redundant full dashboard
      // re-fetch + catalog re-parse on the main thread (cursor jank).
      void setLocaleAction(next);
    });
  };

  return (
    <div className="space-y-2" data-testid="language-settings-card">
      <div className="flex items-center gap-2">
        <Languages
          className="h-4 w-4 shrink-0 text-text-tertiary"
          aria-hidden
        />
        <span className="text-sm font-medium text-text-secondary">
          {t('title')}
        </span>
      </div>
      <Combobox<Locale>
        value={activeLocale}
        options={options}
        onChange={handleChange}
        ariaLabel={t('ariaLabel')}
        searchPlaceholder={t('searchPlaceholder')}
        emptyText={t('noResults')}
        disabled={pending}
        data-testid="language-combobox-trigger"
        className="sm:max-w-xs"
      />
      <p className="text-xs text-text-tertiary" aria-live="polite" role="status">
        {pending ? t('switching') : t('description')}
      </p>
    </div>
  );
}
