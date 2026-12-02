'use client';

import { redirect } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Activity, ClipboardList } from 'lucide-react';
import { KioskOrderStatus, type KioskOrder } from '@vewport/shared-types';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { Badge } from '@/components/shared/badge';
import { useKioskOrdersQuery } from '@/hooks/useKioskOrders';
import { useKioskActivity } from '@/hooks/useKioskActivity';
import { KioskOrderCard } from '@/components/kiosk/KioskOrderCard';
import { KioskQueuePanel } from '@/components/kiosk/KioskQueuePanel';
import { env } from '@/lib/env';

/** The three live (non-terminal) statuses the KDS board shows as columns. */
const COLUMNS: readonly KioskOrderStatus[] = [
  KioskOrderStatus.SUBMITTED,
  KioskOrderStatus.PREPARING,
  KioskOrderStatus.READY,
];

/**
 * Route guard: the kiosk system is DARK by default (see env.kioskEnabled —
 * parked for the signage-first launch). A direct visit / stale bookmark to
 * /kiosk/orders bounces to the dashboard until NEXT_PUBLIC_KIOSK_ENABLED is
 * set. Kept as a thin wrapper so the data component below calls its hooks
 * unconditionally (rules-of-hooks safe) — when dark, neither the orders
 * query nor the kiosk:activity WebSocket listener ever mounts.
 */
export default function KioskOrdersPage(): JSX.Element {
  if (!env.kioskEnabled) {
    redirect('/dashboard');
  }
  return <KioskOrdersBoard />;
}

function KioskOrdersBoard(): JSX.Element {
  const t = useTranslations('kiosk.orders');
  const locale = useLocale();
  const { data: orders, isLoading, error } = useKioskOrdersQuery();
  const { feed } = useKioskActivity();

  const byStatus = (status: KioskOrderStatus): KioskOrder[] =>
    (orders ?? []).filter((o) => o.status === status);
  const activeCount = COLUMNS.reduce(
    (sum, status) => sum + byStatus(status).length,
    0,
  );

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-text-primary">
          {t('title')}
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-text-secondary">{t('subtitle')}</p>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_20rem]">
        {/* KDS — live order columns */}
        <div>
          {isLoading ? (
            <div className="py-16">
              <LoadingSpinner label={t('loading')} />
            </div>
          ) : error ? (
            <div className="rounded-lg border border-border bg-bg-secondary p-4 text-sm text-status-error">
              {error.message}
            </div>
          ) : activeCount === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-bg-secondary px-6 py-16 text-center">
              <ClipboardList className="h-10 w-10 text-text-tertiary" aria-hidden />
              <h2 className="text-base font-semibold text-text-primary">
                {t('empty.title')}
              </h2>
              <p className="max-w-md text-sm text-text-secondary">{t('empty.body')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {COLUMNS.map((status) => {
                const column = byStatus(status);
                return (
                  <section key={status} aria-label={t('columns.' + status)}>
                    <div className="mb-2 flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-text-primary">
                        {t('columns.' + status)}
                      </h2>
                      <Badge tone="neutral" size="xs">
                        {column.length}
                      </Badge>
                    </div>
                    <div className="space-y-3">
                      {column.map((order) => (
                        <KioskOrderCard key={order.id} order={order} />
                      ))}
                      {column.length === 0 ? (
                        <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-text-tertiary">
                          {t('columnEmpty')}
                        </p>
                      ) : null}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>

        {/* Right rail — now-serving queue + live activity */}
        <aside className="space-y-6">
          <KioskQueuePanel />

          <section
            aria-label={t('activity.title')}
            className="flex flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4"
          >
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-text-primary">
              <Activity className="h-4 w-4 text-text-tertiary" aria-hidden />
              {t('activity.title')}
            </h2>
            {feed.length === 0 ? (
              <p className="py-3 text-center text-xs text-text-tertiary">
                {t('activity.empty')}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {feed.map((event, idx) => (
                  <li
                    key={event.at + ':' + idx}
                    className="flex items-baseline gap-2 text-xs"
                  >
                    <span className="shrink-0 tabular-nums text-text-tertiary">
                      {new Intl.DateTimeFormat(locale, {
                        hour: '2-digit',
                        minute: '2-digit',
                      }).format(new Date(event.at))}
                    </span>
                    <span className="min-w-0 flex-1 text-text-secondary">
                      {event.summary}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
