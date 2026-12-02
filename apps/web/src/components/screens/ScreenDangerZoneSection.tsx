'use client';

import { useTranslations } from 'next-intl';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { Button } from '@/components/shared/button';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { useScreenDetail } from '@/components/screens/ScreenDetailProvider';

/**
 * Danger zone — delete this screen.
 *
 * Takes NO props on purpose. `onDelete` / `deleteArmed` / `deleting` are owned
 * by `[id]/layout.tsx` because the SAME arm-then-confirm state also drives the
 * topbar delete button, which now lives in a different route segment. Threading
 * them as props is impossible (a layout cannot pass props to route children)
 * and duplicating them would let an operator arm one button while the other
 * still reads "Delete screen" — or double-fire `deleteScreen`.
 */
export function ScreenDangerZoneSection(): JSX.Element {
  const t = useTranslations('screens');
  const { onDelete, deleteArmed, deleting } = useScreenDetail();

  return (
    <CollapsibleSection
      title={t('detail.settings.danger.title')}
      icon={AlertTriangle}
      description={t('detail.settings.danger.description')}
      defaultOpen={false}
      tone="danger"
      testId="settings-section-danger"
    >
      <Button
        type="button"
        variant="danger"
        onClick={() => void onDelete()}
        disabled={deleting}
      >
        <Trash2 className="h-4 w-4" aria-hidden />
        {deleting
          ? t('detail.action.deleting')
          : deleteArmed
            ? t('detail.action.deleteConfirm')
            : t('detail.action.deleteScreen')}
      </Button>
    </CollapsibleSection>
  );
}
