'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ShieldAlert } from 'lucide-react';
import {
  OrgRole,
  type MemberListItem,
  type TransferOwnershipResponse,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { transferOwnership } from '@/lib/team-api';

interface TransferOwnershipDialogProps {
  /** Target member who will become the new OWNER. */
  target: MemberListItem;
  onClose: () => void;
  onTransferred: (
    response: TransferOwnershipResponse,
    toastMessage: string,
  ) => void;
}

function fullName(
  m: Pick<MemberListItem, 'firstName' | 'lastName' | 'email'>,
): string {
  const composed = `${m.firstName} ${m.lastName}`.trim();
  return composed || m.email;
}

/**
 * Destructive-confirm dialog for transferring organization ownership.
 *
 * Visual style mirrors {@link InviteMemberDialog} so we keep a single
 * dialog primitive across the /team surface — no new shared
 * `<Dialog>` wrapper introduced. The api guards this with a typed
 * email-confirmation check; we mirror that on the client so the
 * destructive button stays disabled until the inviter explicitly
 * types the target's email.
 */
export function TransferOwnershipDialog({
  target,
  onClose,
  onTransferred,
}: TransferOwnershipDialogProps): JSX.Element {
  const t = useTranslations('team.transfer');
  const tCommon = useTranslations('common');
  const tRoles = useTranslations('team.roles');
  const tToast = useTranslations('team.transfer.toast');

  const [confirmEmail, setConfirmEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Case-insensitive match — same rule the api enforces.
  const emailMatches =
    confirmEmail.trim().toLowerCase() === target.email.trim().toLowerCase();

  const submit = async (): Promise<void> => {
    if (!emailMatches) {
      setError(t('validation.emailMismatch'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const response = await transferOwnership(target.id, {
        confirmEmail: confirmEmail.trim(),
      });
      onTransferred(
        response,
        tToast('success', {
          name: fullName(target),
          newRole: tRoles(OrgRole.ADMIN),
        }),
      );
    } catch (err: unknown) {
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
      <DialogContent className="max-w-md" data-testid="team-transfer-modal">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <ShieldAlert
              aria-hidden
              className="mt-0.5 h-[1.375rem] w-[1.375rem] shrink-0 text-status-error"
            />
            <div>
              <DialogTitle>
                {t('dialogTitle', { name: fullName(target) })}
              </DialogTitle>
              <DialogDescription className="mt-1">
                {t.rich('dialogDescription', {
                  name: fullName(target),
                  newRole: tRoles(OrgRole.OWNER),
                  oldRole: tRoles(OrgRole.ADMIN),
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

        <label className="block text-sm font-medium text-text-secondary">
          {t.rich('confirmFieldLabel', {
            email: target.email,
            b: (chunks: ReactNode) => (
              <strong className="font-mono font-medium text-text-primary">
                {chunks}
              </strong>
            ),
          })}
          <Input
            type="email"
            value={confirmEmail}
            autoFocus
            onChange={(e) => setConfirmEmail(e.target.value)}
            placeholder={target.email}
            disabled={submitting}
            data-testid="team-transfer-confirm-input"
            autoComplete="off"
            spellCheck={false}
            className="mt-1 font-mono"
          />
        </label>

        {error && (
          <p
            className="mt-3 text-sm text-status-error"
            data-testid="team-transfer-error"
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
            disabled={submitting || !emailMatches}
            data-testid="team-transfer-confirm-button"
          >
            {submitting ? t('actions.submitLoading') : t('actions.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
