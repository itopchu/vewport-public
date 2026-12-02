'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Siren } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/shared/button';
import { AlertComposerDialog } from './AlertComposerDialog';

interface EmergencyBroadcastButtonProps {
  variant?: ButtonProps['variant'];
  size?: ButtonProps['size'];
  className?: string;
  /** Render only the siren icon (for tight chrome like the topbar). */
  iconOnly?: boolean;
}

/**
 * P2 — the "Broadcast emergency" action. Owns the composer dialog's open state
 * so it can be dropped anywhere (screens toolbar, dashboard chrome) without the
 * host managing modal state. Available on every plan tier — never plan-gated.
 */
export function EmergencyBroadcastButton({
  variant = 'danger',
  size = 'md',
  className,
  iconOnly = false,
}: EmergencyBroadcastButtonProps): JSX.Element {
  const t = useTranslations('alerts');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={variant}
        size={iconOnly ? 'icon' : size}
        className={className}
        onClick={() => setOpen(true)}
        tooltip={t('action.broadcast')}
        aria-label={t('action.broadcast')}
      >
        <Siren className="h-4 w-4" aria-hidden />
        {!iconOnly && <span>{t('action.broadcast')}</span>}
      </Button>
      <AlertComposerDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
