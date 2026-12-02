'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Copy, ExternalLink, Hand, Pencil, ScrollText, Trash2 } from 'lucide-react';
import { KioskAppSource, type KioskApp } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { CloneToSiteDialog } from '@/components/kiosk/CloneToSiteDialog';
import { useDeleteKioskApp } from '@/hooks/useKioskApps';
import { useSitesQuery } from '@/hooks/useSites';
import { cn, formatErrorMessage } from '@/lib/utils';

interface KioskAppCardProps {
  app: KioskApp;
  onEdit: (app: KioskApp) => void;
}

function sourceKey(source: KioskAppSource): string {
  return source; // 'url' | 'hosted' | 'design' — keyed under kiosk.source.*
}

export function KioskAppCard({ app, onEdit }: KioskAppCardProps): JSX.Element {
  const t = useTranslations('kiosk');
  const deleteMutation = useDeleteKioskApp();
  const { data: sites } = useSitesQuery();
  const [armed, setArmed] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  // Cloning is only meaningful when the org has another site to copy into.
  const canClone = (sites?.length ?? 0) > 1;

  const handleDelete = async (): Promise<void> => {
    if (!armed) {
      setArmed(true);
      window.setTimeout(() => setArmed(false), 3000);
      return;
    }
    try {
      await deleteMutation.mutateAsync(app.id);
      notify.success(t('toast.removed', { name: app.name }));
    } catch (error: unknown) {
      notify.error(t('toast.removeFailed', { message: formatErrorMessage(error) }));
    } finally {
      setArmed(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4 transition-colors hover:border-accent-primary/50">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-text-primary">{app.name}</h3>
          <span className="mt-1 inline-flex items-center rounded-full bg-bg-tertiary px-2 py-0.5 text-xs font-medium text-text-secondary">
            {t(`source.${sourceKey(app.source)}`)}
          </span>
        </div>
      </div>

      {app.appUrl ? (
        <a
          href={app.appUrl}
          target="_blank"
          rel="noreferrer"
          className="flex min-w-0 items-center gap-1.5 text-xs text-accent-primary hover:underline"
        >
          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">{app.appUrl.replace(/^https?:\/\//, '')}</span>
        </a>
      ) : app.source === KioskAppSource.DESIGN ? (
        <p className="text-xs text-text-tertiary">{t('card.designBacked')}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-tertiary">
        <span className={cn('inline-flex items-center gap-1', app.interactive && 'text-text-secondary')}>
          <Hand className="h-3.5 w-3.5" aria-hidden />
          {app.interactive ? t('card.interactive') : t('card.displayOnly')}
        </span>
        {app.allowForms && (
          <span className="inline-flex items-center gap-1">
            <ScrollText className="h-3.5 w-3.5" aria-hidden />
            {t('card.forms')}
          </span>
        )}
        <span>{t('card.idle', { seconds: app.idleTimeoutSec })}</span>
      </div>

      <div className="mt-1 flex items-center justify-end gap-2 border-t border-border pt-3">
        <Button variant="secondary" size="sm" onClick={() => onEdit(app)}>
          <Pencil className="h-3.5 w-3.5" aria-hidden />
          {app.source === KioskAppSource.TEMPLATE
            ? t('card.customizeTemplate')
            : t('card.edit')}
        </Button>
        {canClone && (
          <Button variant="ghost" size="sm" onClick={() => setCloneOpen(true)}>
            <Copy className="h-3.5 w-3.5" aria-hidden />
            {t('clone.action')}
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
          resource={{ id: app.id, name: app.name }}
          kind="app"
        />
      )}
    </div>
  );
}
