'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { LogOut } from 'lucide-react';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { ApiError } from '@/lib/api-client';
import { leaveOrg } from '@/lib/team-api';

export interface LeaveOrgDialogProps {
  /** Display name of the active organization (used in copy). */
  orgName: string;
  onClose: () => void;
  /** Called after a successful 204 leave. The page handles redirect / state cleanup. */
  onLeft: () => void;
  /**
   * Called when the api returns a 409 with a recognised machine-readable
   * code so the page can route the user to the right next step
   * (transfer-ownership flow, create-org page, etc.) instead of
   * surfacing a generic error.
   */
  onBlocked: (code: 'OWNER_CANNOT_LEAVE' | 'LAST_ORG_MEMBERSHIP') => void;
}

/**
 * Confirmation dialog for the self-leave action.
 *
 * Visual style follows {@link InviteMemberDialog} — same overlay, same
 * card, same button row — so the /team page does not introduce a new
 * dialog primitive. The 409 branches are surfaced via `onBlocked` so
 * the page can route the user to a clear next step rather than
 * showing a generic failure toast.
 */
export function LeaveOrgDialog({
  orgName,
  onClose,
  onLeft,
  onBlocked,
}: LeaveOrgDialogProps): JSX.Element {
  const t = useTranslations('team.leave');
  const tCommon = useTranslations('common');
  const tToast = useTranslations('team.leave.toast');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    setSubmitting(true);
    setError(null);
    try {
      await leaveOrg();
      onLeft();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 409) {
        if (
          err.code === 'OWNER_CANNOT_LEAVE' ||
          err.code === 'LAST_ORG_MEMBERSHIP'
        ) {
          onBlocked(err.code);
          return;
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      setError(tToast('failed', { message: msg }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !submitting) onClose();
      }}
    >
      <DialogContent className="max-w-md" data-testid="team-leave-modal">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <LogOut
              aria-hidden
              className="mt-0.5 h-[1.375rem] w-[1.375rem] shrink-0 text-status-error"
            />
            <div>
              <DialogTitle>{t('dialogTitle', { orgName })}</DialogTitle>
              <DialogDescription className="mt-1">
                {t.rich('dialogDescription', {
                  orgName,
                  b: (chunks: ReactNode) => (
                    <strong className="font-medium text-text-primary">
                      {chunks}
                    </strong>
                  ),
                })}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {error && (
          <p
            className="text-sm text-status-error"
            data-testid="team-leave-error"
            role="alert"
          >
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {tCommon('cancel')}
          </Button>
          <Button
            variant="danger"
            onClick={() => void submit()}
            disabled={submitting}
            data-testid="team-leave-confirm-button"
          >
            {submitting
              ? t('submitLoading')
              : t('submit', { orgName })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
