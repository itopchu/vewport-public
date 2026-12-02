'use client';

import { useTranslations } from 'next-intl';
import { Siren } from 'lucide-react';
import { Button } from '@/components/shared/button';
import {
  useActiveAlertsQuery,
  useClearAllAlertsMutation,
} from '@/hooks/useAlerts';

/**
 * P2 — sticky "ACTIVE ALERT" banner. Renders nothing when no alert is active;
 * when one (or more) is live it shows a prominent danger bar with the alert
 * label, the screen coverage, the auto-restore state, and a one-click clear
 * that restores prior content on every taken-over screen. Mounted once in the
 * dashboard shell so it appears on every page.
 */
export function ActiveAlertBanner(): JSX.Element | null {
  const t = useTranslations('alerts');
  const { data } = useActiveAlertsQuery();
  const clearAll = useClearAllAlertsMutation();

  const active = data?.active ?? [];
  const primary = active[0];
  if (!primary) return null;

  const totalScreens = active.reduce((sum, a) => sum + a.screenCount, 0);
  const many = active.length > 1;

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="border-y border-[color:color-mix(in_oklch,var(--danger)_45%,transparent)] bg-[color:color-mix(in_oklch,var(--danger)_14%,var(--surface-base))]"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 sm:px-4 md:px-6">
        <span className="flex items-center gap-2 text-[color:var(--danger)]">
          <Siren className="h-5 w-5 animate-pulse" aria-hidden />
          <span className="font-display text-sm font-semibold uppercase tracking-wide">
            {t('banner.active', { count: active.length })}
          </span>
        </span>

        <span className="min-w-0 flex-1 text-sm text-text-primary">
          {many ? (
            <span className="text-text-secondary">
              {t('banner.takingOver', { screens: totalScreens })}
            </span>
          ) : (
            <>
              <span className="font-medium">{primary.contentLabel}</span>
              <span className="text-text-secondary">
                {' · '}
                {t('banner.takingOver', { screens: primary.screenCount })}
                {' · '}
                {primary.autoRestore
                  ? t('banner.restores')
                  : t('banner.staysUntilCleared')}
              </span>
            </>
          )}
        </span>

        <Button
          variant="danger"
          size="sm"
          onClick={() => clearAll.mutate()}
          disabled={clearAll.isPending}
        >
          {clearAll.isPending
            ? t('banner.clearing')
            : many
              ? t('banner.clearAll')
              : t('banner.clear')}
        </Button>
      </div>
    </div>
  );
}
