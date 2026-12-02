'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { FormField } from '@/components/shared/form-field';
import { useCloneKioskApp } from '@/hooks/useKioskApps';
import { useCloneKioskCatalog } from '@/hooks/useKioskCatalogs';
import { useSitesQuery } from '@/hooks/useSites';
import { useAuthStore } from '@/stores/authStore';
import { formatErrorMessage } from '@/lib/utils';

/** What is being cloned — drives which mutation runs and the menu-clone note. */
export type CloneKind = 'app' | 'catalog';

interface CloneToSiteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The app or catalog being cloned (id + name for the mutation and toast). */
  resource: { id: string; name: string } | null;
  kind: CloneKind;
}

const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted';

/**
 * Replicate a Kiosk App (and its menu) or a catalog from the active site into
 * ANOTHER site in the same org — most stores share the same kiosk setup. The
 * target picker lists the org's sites EXCLUDING the active (source) one; the
 * caller only renders this when the org has 2+ sites.
 */
export function CloneToSiteDialog({
  open,
  onOpenChange,
  resource,
  kind,
}: CloneToSiteDialogProps): JSX.Element {
  const t = useTranslations('kiosk.clone');
  const tCommon = useTranslations('common');
  const { data: sites } = useSitesQuery();
  const activeSiteId = useAuthStore((s) => s.activeSiteId);
  const cloneApp = useCloneKioskApp();
  const cloneCatalog = useCloneKioskCatalog();
  const submitting = cloneApp.isPending || cloneCatalog.isPending;

  // Candidate destinations: every site EXCEPT the active (source) one.
  const targets = useMemo(
    () => (sites ?? []).filter((site) => site.id !== activeSiteId),
    [sites, activeSiteId],
  );

  const [targetSiteId, setTargetSiteId] = useState('');

  // Default to the first candidate whenever the dialog (re)opens.
  useEffect(() => {
    if (open) setTargetSiteId(targets[0]?.id ?? '');
  }, [open, targets]);

  const handleConfirm = async (): Promise<void> => {
    if (!resource || !targetSiteId) return;
    try {
      if (kind === 'app') {
        await cloneApp.mutateAsync({ id: resource.id, targetSiteId });
      } else {
        await cloneCatalog.mutateAsync({ id: resource.id, targetSiteId });
      }
      notify.success(t('success', { name: resource.name }));
      onOpenChange(false);
    } catch (error: unknown) {
      notify.error(t('error', { message: formatErrorMessage(error) }));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>
            {kind === 'app' ? t('descriptionApp') : t('descriptionCatalog')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <FormField label={t('targetSiteLabel')} required>
            {(field) => (
              <select
                {...field}
                className={SELECT_CLASS}
                value={targetSiteId}
                onChange={(e) => setTargetSiteId(e.target.value)}
                disabled={submitting || targets.length === 0}
              >
                {targets.map((site) => (
                  <option key={site.id} value={site.id}>
                    {site.name}
                  </option>
                ))}
              </select>
            )}
          </FormField>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            {tCommon('cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={submitting || !targetSiteId}
          >
            {submitting ? tCommon('saving') : t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
