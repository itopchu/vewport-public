'use client';

import { ShieldOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  ORG_SUSPENDED_CODE,
  type OrgSuspendedError,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';

/** Where a suspended workspace's operators can reach platform staff. */
const SUPPORT_EMAIL = 'support@vewport.com';

interface OrgSuspendedWallProps {
  onDismiss: () => void;
}

/**
 * The hard full-page wall for an org suspended by platform moderation.
 * Mirrors the FREE_PERIOD_EXPIRED wall pattern: the api-client fires the
 * `setOrgSuspendedListener` hook on any 403 carrying
 * {@link ORG_SUSPENDED_CODE}, the billing store records it, and
 * `UpgradePromptHost` (mounted at the dashboard layout root) renders this
 * blocker. No upgrade CTA — suspension is a moderation decision, so the
 * only exit is contacting support. Dismissible so the operator can still
 * switch workspace or sign out underneath.
 */
export function OrgSuspendedWall({ onDismiss }: OrgSuspendedWallProps): JSX.Element {
  const t = useTranslations('moderation.suspendedWall');

  return (
    <Dialog open onOpenChange={(next: boolean) => { if (!next) onDismiss(); }}>
      <DialogContent data-testid="org-suspended-wall">
        <DialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-[color:var(--tone-error-bg)]">
            <ShieldOff
              className="h-5 w-5 text-[color:var(--tone-error-fg)]"
              aria-hidden
            />
          </div>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('body')}</DialogDescription>
        </DialogHeader>

        <p className="text-sm text-text-secondary">{t('reassurance')}</p>

        <DialogFooter>
          <Button variant="secondary" onClick={onDismiss}>
            {t('dismiss')}
          </Button>
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="inline-flex h-10 items-center justify-center rounded-md bg-accent-primary px-4 text-sm font-medium text-[color:var(--accent-on)] transition-colors hover:bg-accent-primary-hover"
            data-testid="org-suspended-wall-support"
          >
            {t('contactSupport')}
          </a>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Narrow an api-client listener payload to {@link OrgSuspendedError}. */
export function isOrgSuspendedError(payload: unknown): payload is OrgSuspendedError {
  if (typeof payload !== 'object' || payload === null) return false;
  const p = payload as Record<string, unknown>;
  return p.code === ORG_SUSPENDED_CODE;
}
