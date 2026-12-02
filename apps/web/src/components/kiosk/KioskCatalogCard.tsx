'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Copy, Pencil, Trash2, UtensilsCrossed } from 'lucide-react';
import type { KioskCatalog } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { CloneToSiteDialog } from '@/components/kiosk/CloneToSiteDialog';
import { useDeleteKioskCatalog } from '@/hooks/useKioskCatalogs';
import { useSitesQuery } from '@/hooks/useSites';
import { formatErrorMessage } from '@/lib/utils';

interface KioskCatalogCardProps {
  catalog: KioskCatalog;
  onEdit: (catalog: KioskCatalog) => void;
}

export function KioskCatalogCard({
  catalog,
  onEdit,
}: KioskCatalogCardProps): JSX.Element {
  const t = useTranslations('kiosk.menus');
  const tClone = useTranslations('kiosk.clone');
  const deleteMutation = useDeleteKioskCatalog();
  const { data: sites } = useSitesQuery();
  const [armed, setArmed] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  // Cloning is only meaningful when the org has another site to copy into.
  const canClone = (sites?.length ?? 0) > 1;

  const soldOut = catalog.items.filter((i) => i.soldOut).length;

  const handleDelete = async (): Promise<void> => {
    if (!armed) {
      setArmed(true);
      window.setTimeout(() => setArmed(false), 3000);
      return;
    }
    try {
      await deleteMutation.mutateAsync(catalog.id);
      notify.success(t('toast.removed', { name: catalog.name }));
    } catch (error: unknown) {
      notify.error(t('toast.removeFailed', { message: formatErrorMessage(error) }));
    } finally {
      setArmed(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4 transition-colors hover:border-accent-primary/50">
      <div className="flex items-start gap-2">
        <UtensilsCrossed className="mt-0.5 h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">
          {catalog.name}
        </h3>
      </div>

      <p className="text-xs text-text-secondary">
        {t('card.summary', { currency: catalog.currency, count: catalog.items.length })}
        {soldOut > 0 ? ' · ' + t('card.soldOut', { count: soldOut }) : ''}
      </p>

      <div className="mt-1 flex items-center justify-end gap-2 border-t border-border pt-3">
        <Button variant="secondary" size="sm" onClick={() => onEdit(catalog)}>
          <Pencil className="h-3.5 w-3.5" aria-hidden />
          {t('card.edit')}
        </Button>
        {canClone && (
          <Button variant="ghost" size="sm" onClick={() => setCloneOpen(true)}>
            <Copy className="h-3.5 w-3.5" aria-hidden />
            {tClone('action')}
          </Button>
        )}
        <Button
          variant={armed ? 'danger' : 'ghost'}
          size="sm"
          onClick={() => void handleDelete()}
          disabled={deleteMutation.isPending}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
          {armed ? t('card.confirmRemove') : t('card.remove')}
        </Button>
      </div>

      {canClone && (
        <CloneToSiteDialog
          open={cloneOpen}
          onOpenChange={setCloneOpen}
          resource={{ id: catalog.id, name: catalog.name }}
          kind="catalog"
        />
      )}
    </div>
  );
}
