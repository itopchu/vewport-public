'use client';

import { useMemo, useState } from 'react';
import { useForm, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { Check, Copy, Mail } from 'lucide-react';
import {
  DOMAIN_POLICY_BLOCKED_CODE,
  type InvitableOrgRole,
  type InviteMemberResponse,
  OrgRole,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { FormField } from '@/components/shared/form-field';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { inviteMember } from '@/lib/team-api';
import { ApiError } from '@/lib/api-client';

interface InviteFormValues {
  email: string;
  role: InvitableOrgRole;
}

interface InviteMemberDialogProps {
  onClose: () => void;
  /**
   * Fired once the invitation has been created. ADR 182: a pending invite
   * is no longer a member row, so this only carries a toast message — the
   * invitee shows up in the Invitations tab, not Members.
   */
  onInvited: (toastMessage: string) => void;
}

export function InviteMemberDialog({
  onClose,
  onInvited,
}: InviteMemberDialogProps): JSX.Element {
  const t = useTranslations('team.invite');
  const tCommon = useTranslations('common');
  const tRoles = useTranslations('team.roles');
  const tHints = useTranslations('team.invite.roleHints');
  const tToast = useTranslations('team.invite.toast');

  const ROLE_OPTIONS = useMemo<
    ReadonlyArray<{
      value: InvitableOrgRole;
      label: string;
      description: string;
    }>
  >(
    () => [
      {
        value: OrgRole.ADMIN,
        label: tRoles('admin'),
        description: tHints('admin'),
      },
      {
        value: OrgRole.EDITOR,
        label: tRoles('editor'),
        description: tHints('editor'),
      },
      {
        value: OrgRole.VIEWER,
        label: tRoles('viewer'),
        description: tHints('viewer'),
      },
    ],
    [tRoles, tHints],
  );

  const inviteSchema = useMemo(
    () =>
      z.object({
        email: z
          .string()
          .min(1, t('validation.emailRequired'))
          .email(t('validation.emailInvalid')),
        role: z.union([
          z.literal(OrgRole.ADMIN),
          z.literal(OrgRole.EDITOR),
          z.literal(OrgRole.VIEWER),
        ]),
      }),
    [t],
  );

  // Once the api returns the response we keep the modal open and surface
  // the accept-url so the inviter can copy + share manually. Clears
  // when the modal is closed by the caller.
  const [result, setResult] = useState<InviteMemberResponse | null>(null);
  const [copied, setCopied] = useState(false);

  const {
    register,
    handleSubmit,
    watch,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<InviteFormValues>({
    mode: 'onTouched',
    resolver: zodResolver(inviteSchema),
    defaultValues: { email: '', role: OrgRole.EDITOR },
  });
  const role = watch('role');
  const email = watch('email');

  const onSubmit: SubmitHandler<InviteFormValues> = async (values) => {
    const trimmed = values.email.trim();
    try {
      const response = await inviteMember({ email: trimmed, role: values.role });
      setResult(response);
      // If the api wired a real mail transport, no acceptUrl comes back —
      // we can close immediately and just toast.
      if (response.acceptUrl == null) {
        onInvited(tToast('sent', { email: trimmed }));
      }
    } catch (err: unknown) {
      // The org's domain access policy (ADR 176) refused this invitee.
      // Map the machine code to a human explanation that names the fix
      // (adjust the policy in Settings → Security) instead of surfacing
      // the raw server message.
      if (err instanceof ApiError && err.code === DOMAIN_POLICY_BLOCKED_CODE) {
        setError('email', { type: 'server', message: t('errors.domainPolicyBlocked') });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setError('email', { type: 'server', message: msg });
      }
    }
  };
  const submit = handleSubmit(onSubmit);

  const handleCopy = async (url: string): Promise<void> => {
    try {
      await window.navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for older browsers / insecure contexts.
      window.prompt(t('copyFallbackPrompt'), url);
    }
  };

  const handleDone = (): void => {
    if (!result) {
      onClose();
      return;
    }
    onInvited(
      result.acceptUrl == null
        ? tToast('sent', { email: email.trim() })
        : tToast('createdShareLink', { email: email.trim() }),
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !isSubmitting) onClose();
      }}
    >
      <DialogContent className="max-w-md" data-testid="team-invite-modal">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <Mail
              aria-hidden
              className="mt-0.5 h-[1.375rem] w-[1.375rem] shrink-0 text-accent-primary"
            />
            <div>
              <DialogTitle>{t('dialogTitle')}</DialogTitle>
              <DialogDescription className="mt-1">
                {t('dialogDescription')}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {result ? (
          <InviteSuccessPanel
            result={result}
            copied={copied}
            onCopy={(url) => void handleCopy(url)}
            onDone={handleDone}
          />
        ) : (
          <>
            <FormField
              label={t('fields.emailLabel')}
              error={errors.email?.message}
              errorTestId="team-invite-error"
              required
            >
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="email"
                  autoFocus
                  placeholder={t('fields.emailPlaceholder')}
                  error={Boolean(errors.email)}
                  disabled={isSubmitting}
                  data-testid="team-invite-email"
                  className="mt-1"
                  {...register('email')}
                />
              )}
            </FormField>

            <fieldset className="mt-4">
              <legend className="text-sm font-medium text-text-secondary">
                {t('fields.roleLabel')}
              </legend>
              <div className="mt-2 space-y-2">
                {ROLE_OPTIONS.map((opt) => (
                  <label
                    key={opt.value}
                    className={
                      'flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ' +
                      (role === opt.value
                        ? 'border-accent-primary bg-accent-primary/5'
                        : 'border-border hover:border-border-focus')
                    }
                  >
                    <input
                      type="radio"
                      value={opt.value}
                      disabled={isSubmitting}
                      data-testid={`team-invite-role-${opt.value}`}
                      className="mt-1"
                      {...register('role')}
                    />
                    <div>
                      <p className="text-sm font-medium text-text-primary">
                        {opt.label}
                      </p>
                      <p className="text-xs text-text-tertiary">
                        {opt.description}
                      </p>
                    </div>
                  </label>
                ))}
              </div>
              {/*
                Hidden input mirrors the chosen role so a Playwright test
                can read the current value via a single stable selector
                regardless of which radio is checked.
              */}
              <input
                type="hidden"
                value={role}
                data-testid="team-invite-role"
                readOnly
              />
            </fieldset>

            <DialogFooter>
              <Button
                variant="secondary"
                onClick={onClose}
                disabled={isSubmitting}
              >
                {tCommon('cancel')}
              </Button>
              <Button
                onClick={() => void submit()}
                disabled={isSubmitting}
                data-testid="team-invite-submit"
              >
                {isSubmitting ? t('actions.submitLoading') : t('actions.submit')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface InviteSuccessPanelProps {
  result: InviteMemberResponse;
  copied: boolean;
  onCopy: (url: string) => void;
  onDone: () => void;
}

function InviteSuccessPanel({
  result,
  copied,
  onCopy,
  onDone,
}: InviteSuccessPanelProps): JSX.Element {
  const t = useTranslations('team.invite');
  const tCommon = useTranslations('common');
  // When `acceptUrl` is null the modal closes via the parent on success;
  // this branch only renders when the api ran with the console mail
  // transport and handed us the link to share manually.
  if (result.acceptUrl == null) {
    return (
      <div data-testid="team-invite-success">
        <p className="text-sm text-text-primary">
          {t('success.sent', { email: result.invitation.email })}
        </p>
        <p className="mt-2 text-xs text-text-tertiary">
          {t('success.appearsInInvitations')}
        </p>
        <div className="mt-6 flex justify-end">
          <Button onClick={onDone}>{tCommon('done')}</Button>
        </div>
      </div>
    );
  }
  return (
    <div data-testid="team-invite-success">
      <p className="text-sm text-text-primary">
        {t('success.created', { email: result.invitation.email })}
      </p>
      <p className="mt-2 text-xs text-text-tertiary">
        {t('success.appearsInInvitations')}
      </p>
      <p className="mt-2 text-xs text-text-tertiary">
        {t('success.noMailTransportHint')}
      </p>
      <div className="mt-3 flex items-stretch gap-2">
        <input
          type="text"
          readOnly
          value={result.acceptUrl}
          data-testid="team-invite-accept-url"
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 truncate rounded-md border border-border bg-bg-tertiary px-3 py-2 font-mono text-xs text-text-primary outline-none focus:border-border-focus"
        />
        <Button
          variant="secondary"
          onClick={() => onCopy(result.acceptUrl ?? '')}
          data-testid="team-invite-copy"
          className="inline-flex items-center gap-1.5"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5" aria-hidden />{' '}
              {t('success.copyCopied')}
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden />{' '}
              {t('success.copyIdle')}
            </>
          )}
        </Button>
      </div>
      <div className="mt-6 flex justify-end">
        <Button onClick={onDone}>{tCommon('done')}</Button>
      </div>
    </div>
  );
}
