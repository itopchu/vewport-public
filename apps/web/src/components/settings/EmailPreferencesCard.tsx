'use client';

import { Mail } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EmailPreferenceCategory,
  type EmailPreferenceState,
  type UpdateEmailPreferencesInput,
} from '@vewport/shared-types';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { cn } from '@/lib/utils';
import { env } from '@/lib/env';
import { getEmailPreferences, updateEmailPreferences } from '@/lib/email-prefs-api';
import { useDateFormatter } from '@/hooks/useDateFormatter';

/** The order categories render in, with the i18n key under settings.emailPrefs.categories. */
const CATEGORY_ORDER: ReadonlyArray<{
  key: EmailPreferenceCategory;
  i18nKey: 'product' | 'lifecycle' | 'referral';
}> = [
  { key: EmailPreferenceCategory.PRODUCT, i18nKey: 'product' },
  { key: EmailPreferenceCategory.LIFECYCLE, i18nKey: 'lifecycle' },
  { key: EmailPreferenceCategory.REFERRAL, i18nKey: 'referral' },
];

/**
 * Email preference center. Marketing/lifecycle email only — essential account
 * messages (verification, password reset, billing, free-period status) are
 * always delivered and are not controlled here. Turning any category on counts
 * as opting in; "Unsubscribe from all" is the hard opt-out.
 */
export function EmailPreferencesCard(): JSX.Element {
  const t = useTranslations('settings.emailPrefs');
  const { formatDate } = useDateFormatter();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery<EmailPreferenceState, Error>({
    queryKey: ['email-preferences'],
    queryFn: getEmailPreferences,
    staleTime: 60_000,
  });

  const mutation = useMutation({
    mutationFn: (input: UpdateEmailPreferencesInput) => updateEmailPreferences(input),
    onSuccess: (state) => qc.setQueryData(['email-preferences'], state),
  });

  const paused =
    data?.pausedUntil != null && new Date(data.pausedUntil).getTime() > Date.now();

  // Referrals are dark by default — drop the referral email category so the
  // preference center doesn't advertise a program that isn't live yet.
  const categories = env.referralsEnabled
    ? CATEGORY_ORDER
    : CATEGORY_ORDER.filter((c) => c.key !== EmailPreferenceCategory.REFERRAL);

  return (
    <Card data-testid="email-preferences-card">
      <CardHeader>
        <div className="flex items-start gap-3">
          <Mail className="mt-0.5 h-6 w-6 shrink-0 text-[var(--accent)]" aria-hidden />
          <div>
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-text-secondary">{t('loading')}</p>
        ) : error ? (
          <p className="text-sm text-[color:var(--danger)]">{t('error')}</p>
        ) : data ? (
          <div className="space-y-4">
            {data.unsubscribedAt ? (
              <div className="rounded-md border border-border bg-bg-tertiary p-3 text-sm text-text-secondary">
                {t('unsubscribedNote')}
              </div>
            ) : null}

            <ul className="divide-y divide-border rounded-md border border-border">
              {categories.map(({ key, i18nKey }) => {
                const on = !data.unsubscribedAt && data.categories[key];
                const label = t(`categories.${i18nKey}.label`);
                return (
                  <li key={key} className="flex items-start justify-between gap-4 p-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-text-primary">{label}</p>
                      <p className="text-xs text-text-secondary">
                        {t(`categories.${i18nKey}.description`)}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={label}
                      disabled={mutation.isPending}
                      onClick={() =>
                        mutation.mutate({ categories: { [key]: !on } })
                      }
                      className={cn(
                        'relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
                        on ? 'bg-[color:var(--accent)]' : 'bg-bg-tertiary border border-border',
                      )}
                    >
                      <span
                        className={cn(
                          'inline-block h-4 w-4 transform rounded-full bg-white transition-transform',
                          on ? 'translate-x-6' : 'translate-x-1',
                        )}
                      />
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={mutation.isPending}
                onClick={() => mutation.mutate({ pauseDays: paused ? 0 : 30 })}
                className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary hover:bg-bg-tertiary"
              >
                {paused ? t('resume') : t('pause')}
              </button>
              {!data.unsubscribedAt ? (
                <button
                  type="button"
                  disabled={mutation.isPending}
                  onClick={() => mutation.mutate({ unsubscribeAll: true })}
                  className="rounded-md px-3 py-1.5 text-sm font-medium text-[color:var(--danger)] transition-colors hover:bg-bg-tertiary"
                >
                  {t('unsubscribeAll')}
                </button>
              ) : null}
              {paused ? (
                <span className="text-xs text-text-secondary">
                  {t('pausedUntil', {
                    date: formatDate(data.pausedUntil as string),
                  })}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
