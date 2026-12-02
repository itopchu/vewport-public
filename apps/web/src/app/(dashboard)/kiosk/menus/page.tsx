'use client';

import { useState } from 'react';
import { redirect } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Plus, UtensilsCrossed } from 'lucide-react';
import type { KioskCatalog } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { useKioskCatalogsQuery } from '@/hooks/useKioskCatalogs';
import { KioskCatalogCard } from '@/components/kiosk/KioskCatalogCard';
import { KioskCatalogDialog } from '@/components/kiosk/KioskCatalogDialog';
import { env } from '@/lib/env';

/**
 * Route guard: the kiosk system is DARK by default (see env.kioskEnabled —
 * parked for the signage-first launch). A direct visit / stale bookmark to
 * /kiosk/menus bounces to the dashboard until NEXT_PUBLIC_KIOSK_ENABLED is
 * set. Kept as a thin wrapper so the data component below calls its hooks
 * unconditionally (rules-of-hooks safe) — when dark, no kiosk query runs.
 */
export default function KioskMenusPage(): JSX.Element {
  if (!env.kioskEnabled) {
    redirect('/dashboard');
  }
  return <KioskMenusDashboard />;
}

function KioskMenusDashboard(): JSX.Element {
  const t = useTranslations('kiosk.menus');
  const { data: catalogs, isLoading, error } = useKioskCatalogsQuery();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<KioskCatalog | null>(null);

  const openCreate = (): void => {
    setEditing(null);
    setDialogOpen(true);
  };
  const openEdit = (catalog: KioskCatalog): void => {
    setEditing(catalog);
    setDialogOpen(true);
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-text-primary">{t('title')}</h1>
          <p className="mt-1 max-w-2xl text-sm text-text-secondary">{t('subtitle')}</p>
        </div>
        <Button onClick={openCreate} data-testid="kiosk-menu-create">
          <Plus className="h-4 w-4" aria-hidden />
          {t('actions.create')}
        </Button>
      </header>

      {isLoading ? (
        <div className="py-16">
          <LoadingSpinner label={t('loading')} />
        </div>
      ) : error ? (
        <div className="rounded-lg border border-border bg-bg-secondary p-4 text-sm text-status-error">
          {error.message}
        </div>
      ) : !catalogs || catalogs.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-bg-secondary px-6 py-16 text-center">
          <UtensilsCrossed className="h-10 w-10 text-text-tertiary" aria-hidden />
          <h2 className="text-base font-semibold text-text-primary">{t('empty.title')}</h2>
          <p className="max-w-md text-sm text-text-secondary">{t('empty.body')}</p>
          <Button onClick={openCreate} className="mt-2">
            <Plus className="h-4 w-4" aria-hidden />
            {t('actions.create')}
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {catalogs.map((catalog) => (
            <KioskCatalogCard key={catalog.id} catalog={catalog} onEdit={openEdit} />
          ))}
        </div>
      )}

      <KioskCatalogDialog open={dialogOpen} onOpenChange={setDialogOpen} catalog={editing} />
    </div>
  );
}
