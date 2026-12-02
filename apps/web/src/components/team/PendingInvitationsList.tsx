'use client';

import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Mail, MoreHorizontal, RotateCw, Trash2 } from 'lucide-react';
import {
  OrgRole,
  type PendingInvitationListItem,
} from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { EmptyState } from '@/components/shared/empty-state';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';

const ROLE_TONE: Record<OrgRole, BadgeTone> = {
  [OrgRole.OWNER]: 'brand',
  [OrgRole.ADMIN]: 'info',
  [OrgRole.EDITOR]: 'success',
  [OrgRole.VIEWER]: 'neutral',
};

type ExpiresTone = 'normal' | 'warn' | 'danger' | 'expired';

interface ExpiresInfo {
  label: string;
  tone: ExpiresTone;
}

/**
 * Locale-aware "in N minutes / hours / days" / "expired" label for an
 * invitation expiry timestamp. Pulls plural-aware phrasing from the
 * `team.invitations.expires` ICU catalog so callers never assemble
 * countdown strings by hand.
 */
function useExpiresLabel(): (expiresAt: string) => ExpiresInfo {
  const tExpires = useTranslations('team.invitations.expires');
  return (expiresAt: string): ExpiresInfo => {
    const then = new Date(expiresAt).getTime();
    if (Number.isNaN(then)) {
      return { label: tExpires('expired'), tone: 'expired' };
    }
    const diffMs = then - Date.now();
    if (diffMs <= 0) {
      return { label: tExpires('expired'), tone: 'expired' };
    }
    const diffMin = Math.round(diffMs / 60_000);
    const diffHr = Math.round(diffMs / 3_600_000);
    const diffDay = Math.round(diffMs / 86_400_000);
    if (diffMin < 60) {
      return {
        label: tExpires('inMinutes', { count: diffMin }),
        tone: 'danger',
      };
    }
    if (diffHr < 24) {
      return { label: tExpires('inHours', { count: diffHr }), tone: 'warn' };
    }
    return { label: tExpires('inDays', { count: diffDay }), tone: 'normal' };
  };
}

const TONE_CLASS: Record<ExpiresTone, string> = {
  normal: 'text-text-secondary',
  warn: 'text-text-secondary',
  danger: 'text-status-error',
  expired: 'text-status-error',
};

interface PendingInvitationsListProps {
  invitations: PendingInvitationListItem[];
  loading: boolean;
  /** True for OWNER + ADMIN only. Hides resend / cancel actions when false. */
  canManage: boolean;
  /** Membership id of the row currently mid-flight, used to disable both actions. */
  busyId: string | null;
  onResend: (invitation: PendingInvitationListItem) => void;
  onCancel: (invitation: PendingInvitationListItem) => void;
}

interface RowActionsProps {
  invitation: PendingInvitationListItem;
  busy: boolean;
  onResend: (i: PendingInvitationListItem) => void;
  onCancel: (i: PendingInvitationListItem) => void;
}

function RowActions({
  invitation,
  busy,
  onResend,
  onCancel,
}: RowActionsProps): JSX.Element {
  const tActions = useTranslations('team.invitations.actions');
  const tA11y = useTranslations('team.a11y');
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-testid={`team-pending-invitation-actions-${invitation.id}`}
          aria-label={tA11y('invitationActions', { email: invitation.email })}
          disabled={busy}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-dropdown min-w-[12.5rem] overflow-hidden rounded-md border border-border bg-bg-elevated p-1 text-sm text-text-primary shadow-lg data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <DropdownMenu.Item
            onSelect={() => onResend(invitation)}
            data-testid={`team-resend-invitation-${invitation.id}`}
            className="flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 outline-none data-[highlighted]:bg-bg-tertiary"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden />
            <span>{tActions('resend')}</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onSelect={() => onCancel(invitation)}
            data-testid={`team-cancel-invitation-${invitation.id}`}
            className="flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-status-error outline-none data-[highlighted]:bg-status-error/10"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
            <span>{tActions('cancel')}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function PendingInvitationsList({
  invitations,
  loading,
  canManage,
  busyId,
  onResend,
  onCancel,
}: PendingInvitationsListProps): JSX.Element {
  const t = useTranslations('team.invitations');
  const tCols = useTranslations('team.invitations.columns');
  const tCard = useTranslations('team.invitations.card');
  const tRoles = useTranslations('team.roles');
  const locale = useLocale();
  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
    [locale],
  );
  const formatAbsolute = (iso: string): string => dateFmt.format(new Date(iso));
  const expiresLabel = useExpiresLabel();
  const formatRelative = useFormatRelativeTime();

  if (loading) {
    return (
      <p
        className="text-sm text-text-tertiary"
        data-testid="team-pending-loading"
      >
        {t('loading')}
      </p>
    );
  }

  if (invitations.length === 0) {
    return (
      <EmptyState
        testId="team-pending-empty"
        icon={Mail}
        title={t('emptyTitle')}
        description={t('emptyDescription')}
      />
    );
  }

  return (
    <div data-testid="team-pending-invitations-list">
      {/* Mobile: card stack — mirrors the members list pattern. */}
      <div className="flex flex-col gap-3 sm:hidden">
        {invitations.map((inv) => {
          const expires = expiresLabel(inv.expiresAt);
          return (
            <div
              key={inv.id}
              data-testid={`team-pending-invitation-row-${inv.id}`}
              className="rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-4"
            >
              <div className="flex items-start gap-3">
                <Mail
                  aria-hidden
                  className="h-[1.125rem] w-[1.125rem] mt-1 shrink-0 text-text-tertiary"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p
                      className="truncate font-medium text-text-primary"
                      title={inv.email}
                    >
                      {inv.email}
                    </p>
                    <Badge tone={ROLE_TONE[inv.role]}>{tRoles(inv.role)}</Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-text-tertiary">
                    {tCard('invitedByLine', {
                      name: inv.invitedByName,
                      when: formatRelative(inv.invitedAt),
                    })}
                  </p>
                </div>
                {canManage && (
                  <RowActions
                    invitation={inv}
                    busy={busyId === inv.id}
                    onResend={onResend}
                    onCancel={onCancel}
                  />
                )}
              </div>
              <div className="mt-3 flex items-center justify-between text-xs text-text-tertiary">
                <span className={TONE_CLASS[expires.tone]}>
                  {tCard('expiresLabel', { when: expires.label })}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop: 6-column grid — matches the members table density. */}
      <div className="hidden overflow-hidden rounded-lg border border-border sm:block">
        <div className="grid grid-cols-[2fr_1fr_1.5fr_1fr_1fr_auto] gap-4 border-b border-border bg-bg-secondary/40 px-4 py-2 text-xs uppercase tracking-wide text-text-tertiary">
          <div>{tCols('email')}</div>
          <div>{tCols('role')}</div>
          <div>{tCols('invitedBy')}</div>
          <div>{tCols('invited')}</div>
          <div>{tCols('expires')}</div>
          <div className="w-9" aria-hidden />
        </div>
        {invitations.map((inv) => {
          const expires = expiresLabel(inv.expiresAt);
          return (
            <div
              key={inv.id}
              data-testid={`team-pending-invitation-row-${inv.id}`}
              className="grid grid-cols-[2fr_1fr_1.5fr_1fr_1fr_auto] items-center gap-4 border-b border-border px-4 py-3 text-sm last:border-b-0 hover:bg-bg-secondary/50"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Mail
                  aria-hidden
                  className="h-3.5 w-3.5 shrink-0 text-text-tertiary"
                />
                <span
                  className="truncate font-medium text-text-primary"
                  title={inv.email}
                >
                  {inv.email}
                </span>
              </div>
              <div>
                <Badge tone={ROLE_TONE[inv.role]}>{tRoles(inv.role)}</Badge>
              </div>
              <div
                className="truncate text-text-secondary"
                title={inv.invitedByName}
              >
                {inv.invitedByName}
              </div>
              <div
                className="text-text-secondary"
                title={formatAbsolute(inv.invitedAt)}
              >
                {formatRelative(inv.invitedAt)}
              </div>
              <div
                className={TONE_CLASS[expires.tone]}
                title={formatAbsolute(inv.expiresAt)}
              >
                {expires.label}
              </div>
              <div className="flex items-center justify-end">
                {canManage && (
                  <RowActions
                    invitation={inv}
                    busy={busyId === inv.id}
                    onResend={onResend}
                    onCancel={onCancel}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
