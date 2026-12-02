'use client';

import { useEffect, useState } from 'react';
import { notify } from '@/lib/notify';
import type { ModerationTargetType } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Textarea } from '@/components/shared/textarea';
import { cn, formatErrorMessage } from '@/lib/utils';

/** Server-enforced reason length bounds (mirrors the API DTO). */
const REASON_MIN = 5;
const REASON_MAX = 1000;

/**
 * The four strings a moderation confirm needs. Built-ins live in
 * {@link DEFAULT_COPY}; the platform-governance surfaces (global user ban, org
 * "downgrade to FREE") pass their own. `{name}` in `title`/`success` is
 * substituted with `targetLabel`.
 */
export interface TakedownDialogCopy {
  title: string;
  body: string;
  /** Confirm-button label. */
  confirm: string;
  /** Toast shown on success. */
  success: string;
}

/**
 * Built-in copy per target class + direction.
 *
 * English-only, like the rest of `components/admin/`. This dialog used to read
 * title/body/confirm from `admin.moderation.dialog` while the governance
 * callers passed English overrides — so a single dialog could render an
 * English title above a translated reason label, Cancel button and counter,
 * driven by whatever locale cookie the operator's dashboard had set. One
 * posture for the whole staff console removes that class of bug.
 */
const DEFAULT_COPY: Record<
  'org' | 'content',
  Record<'disable' | 'enable', TakedownDialogCopy>
> = {
  org: {
    disable: {
      title: 'Suspend “{name}”?',
      body: 'Blocks every member of this organization from using the workspace until it is unsuspended. Nothing is deleted.',
      confirm: 'Suspend',
      success: '“{name}” has been suspended.',
    },
    enable: {
      title: 'Unsuspend “{name}”?',
      body: 'Restores full workspace access for every member of this organization.',
      confirm: 'Unsuspend',
      success: '“{name}” has been unsuspended.',
    },
  },
  content: {
    disable: {
      title: 'Disable “{name}”?',
      body: 'Takes the content down platform-wide. Nothing is deleted — the owning workspace sees a “Disabled by Vewport” notice with the recorded reason.',
      confirm: 'Disable',
      success: '“{name}” has been disabled.',
    },
    enable: {
      title: 'Re-enable “{name}”?',
      body: 'Restores the content for the owning workspace and its screens.',
      confirm: 'Enable',
      success: '“{name}” has been re-enabled.',
    },
  },
};

export interface TakedownDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What kind of resource is being moderated. */
  targetType: ModerationTargetType;
  /** Human-readable name of the target shown in the title + toasts. */
  targetLabel: string;
  /**
   * `disable` = take down (suspend for an org) — reason REQUIRED;
   * `enable` = restore (unsuspend for an org) — reason optional.
   */
  mode: 'disable' | 'enable';
  /**
   * Performs the actual moderation call. Receives the trimmed reason
   * (or `undefined` for an enable without one). The dialog toasts
   * success/error and closes itself on success.
   */
  onConfirm: (reason: string | undefined) => Promise<void>;
  /**
   * Copy override for staff-only surfaces the built-ins don't cover (user
   * ban, org downgrade). Omit to use {@link DEFAULT_COPY}. The `{name}` token
   * is replaced with `targetLabel` in `title` + `success`.
   */
  copy?: TakedownDialogCopy;
}

/**
 * Shared SUPER_ADMIN confirm dialog for all four moderation target
 * types and both directions (disable/enable, suspend/unsuspend).
 *
 * Disable/suspend is destructive: the confirm button uses the danger
 * tone and stays DISABLED until the reason is 5–1000 characters. Enable
 * mode accepts an empty reason, but a non-empty one must also be 5–1000
 * characters. A live counter tracks the limit.
 */
export function TakedownDialog({
  open,
  onOpenChange,
  targetType,
  targetLabel,
  mode,
  onConfirm,
  copy,
}: TakedownDialogProps): JSX.Element {
  const [reason, setReason] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Fresh form every time the dialog opens for a new target.
  useEffect(() => {
    if (open) {
      setReason('');
      setSubmitting(false);
    }
  }, [open]);

  const isOrg = targetType === 'org';
  const isDisable = mode === 'disable';

  const trimmed = reason.trim();
  const lengthValid =
    trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;
  const valid = isDisable ? lengthValid : trimmed.length === 0 || lengthValid;
  const showTooShort =
    trimmed.length > 0 && trimmed.length < REASON_MIN;

  // A caller-supplied override wins over the built-in copy.
  const active = copy ?? DEFAULT_COPY[isOrg ? 'org' : 'content'][mode];
  const titleText = active.title.replace('{name}', targetLabel);
  const bodyText = active.body;
  const confirmText = active.confirm;

  async function handleConfirm(): Promise<void> {
    if (!valid || submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(trimmed.length === 0 ? undefined : trimmed);
      notify.success(active.success.replace('{name}', targetLabel));
      onOpenChange(false);
    } catch (error: unknown) {
      notify.error(formatErrorMessage(error));
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next); }}>
      <DialogContent className="max-w-md" data-testid="takedown-dialog">
        <DialogHeader>
          <DialogTitle data-testid="takedown-title">{titleText}</DialogTitle>
          <DialogDescription>{bodyText}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="takedown-reason"
            className="text-sm font-medium text-text-secondary"
          >
            {isDisable ? 'Reason' : 'Reason (optional)'}
          </label>
          <Textarea
            id="takedown-reason"
            data-testid="takedown-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Explain this decision — it is recorded in the platform audit log."
            rows={3}
            maxLength={REASON_MAX + 100}
            error={showTooShort || trimmed.length > REASON_MAX}
            disabled={submitting}
          />
          <div className="flex items-center justify-between text-xs">
            <span
              className="text-[color:var(--tone-error-fg)]"
              data-testid="takedown-reason-error"
              aria-live="polite"
            >
              {showTooShort ? `Use at least ${REASON_MIN} characters.` : ''}
            </span>
            <span
              className={cn(
                'tabular-nums',
                trimmed.length > REASON_MAX
                  ? 'text-[color:var(--tone-error-fg)]'
                  : 'text-text-tertiary',
              )}
              data-testid="takedown-counter"
            >
              {trimmed.length}/{REASON_MAX}
            </span>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
            data-testid="takedown-cancel"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={isDisable ? 'danger' : 'primary'}
            onClick={() => void handleConfirm()}
            disabled={!valid || submitting}
            data-testid="takedown-confirm"
          >
            {confirmText}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
