'use client';

import { type ReactNode, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Tabs from '@radix-ui/react-tabs';
import { LogOut, MoreHorizontal, Plus, ShieldCheck, Trash2, Users } from 'lucide-react';
import {
  type InvitableOrgRole,
  type MemberListItem,
  OrgRole,
  type PendingInvitationListItem,
  type TransferOwnershipResponse,
} from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { EmptyState } from '@/components/shared/empty-state';
import { QueryError } from '@/components/shared/query-error';
import { useAuthStore } from '@/stores/authStore';
import {
  useCancelInvitation,
  useInvalidateTeam,
  usePendingInvitations,
  useRemoveMember,
  useResendInvitation,
  useTeamMembers,
  useUpdateMemberRole,
} from '@/hooks/useTeam';
import { cn } from '@/lib/utils';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';
import { useJoinRequests } from '@/hooks/useMembership';
import { AuditLogPanel } from './AuditLogPanel';
import { JoinRequestsPanel } from './JoinRequestsPanel';
import { InviteMemberDialog } from './InviteMemberDialog';
import { TeamDomainPolicyNotice } from './TeamDomainPolicyNotice';
import { LeaveOrgDialog } from './LeaveOrgDialog';
import { PendingInvitationsList } from './PendingInvitationsList';
import { TransferOwnershipDialog } from './TransferOwnershipDialog';

/**
 * English-only fallback labels for each role.
 *
 * Kept as a record so non-render code paths (e.g. tests, console logs)
 * still have a stable mapping, but UI surfaces MUST route role names
 * through `useTranslations('team.roles')` instead — see {@link useRoleLabel}.
 */
const ROLE_LABEL: Record<OrgRole, string> = {
  [OrgRole.OWNER]: 'Owner',
  [OrgRole.ADMIN]: 'Admin',
  [OrgRole.EDITOR]: 'Editor',
  [OrgRole.VIEWER]: 'Viewer',
};
void ROLE_LABEL;

const ROLE_TONE: Record<OrgRole, BadgeTone> = {
  [OrgRole.OWNER]: 'brand',
  [OrgRole.ADMIN]: 'info',
  [OrgRole.EDITOR]: 'success',
  [OrgRole.VIEWER]: 'neutral',
};

const INVITABLE_ROLES: InvitableOrgRole[] = [OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER];

function fullName(m: Pick<MemberListItem, 'firstName' | 'lastName' | 'email'>): string {
  const composed = `${m.firstName} ${m.lastName}`.trim();
  return composed || m.email;
}

function initials(m: Pick<MemberListItem, 'firstName' | 'lastName' | 'email'>): string {
  const f = m.firstName?.trim().charAt(0) ?? '';
  const l = m.lastName?.trim().charAt(0) ?? '';
  const combined = (f + l).toUpperCase();
  if (combined.length > 0) return combined;
  return (m.email?.trim().charAt(0) ?? '?').toUpperCase();
}

/**
 * Renders "Last seen" using the locale-aware {@link useFormatRelativeTime}
 * hook (catalog keys `common.relativeTime.*`).
 *
 * When `lastLoginAt` is null (e.g. a user who has been invited but
 * never signed in) we render a low-emphasis em-dash instead of the
 * hook's localized "never" string — task brief calls for an em-dash
 * in that column rather than a word, so visual weight stays low for
 * truly absent values.
 *
 * Example outputs (NL): "5m geleden" • "3u geleden" • "2d geleden" • "—"
 * Example outputs (EN): "5m ago"     • "3h ago"     • "2d ago"     • "—"
 */
function formatLastSeen(
  iso: string | null | undefined,
  fmt: (iso: string | null | undefined) => string,
): string {
  if (!iso) return '—';
  return fmt(iso);
}

interface RoleBadgeProps {
  role: OrgRole;
}

function RoleBadge({ role }: RoleBadgeProps): JSX.Element {
  const tRoles = useTranslations('team.roles');
  return <Badge tone={ROLE_TONE[role]}>{tRoles(role)}</Badge>;
}

interface PendingBadgeProps {
  member: MemberListItem;
}

function StatusPill({ member }: PendingBadgeProps): JSX.Element {
  const tStatus = useTranslations('team.members.status');
  if (!member.isActive) {
    return (
      <Badge tone="neutral" dot>
        {tStatus('inactive')}
      </Badge>
    );
  }
  return (
    <Badge tone="success" dot>
      {tStatus('active')}
    </Badge>
  );
}

interface AvatarProps {
  member: MemberListItem;
  size?: 'sm' | 'md';
}

function Avatar({ member, size = 'md' }: AvatarProps): JSX.Element {
  const px = size === 'sm' ? 'h-8 w-8 text-xs' : 'h-9 w-9 text-sm';
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-[color:var(--surface-3)] font-semibold text-text-primary',
        px,
      )}
      aria-hidden
    >
      {member.avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={member.avatarUrl} alt="" className="h-full w-full rounded-full object-cover" />
      ) : (
        <span>{initials(member)}</span>
      )}
    </div>
  );
}

interface RoleSelectProps {
  member: MemberListItem;
  disabled: boolean;
  saving: boolean;
  onChange: (role: InvitableOrgRole) => void;
}

function RoleSelect({ member, disabled, saving, onChange }: RoleSelectProps): JSX.Element {
  const tRoles = useTranslations('team.roles');
  const tA11y = useTranslations('team.a11y');
  // OWNER rows are read-only — owner promotion / demotion goes through
  // the dedicated transfer-ownership flow, not the role select.
  if (member.role === OrgRole.OWNER || disabled) {
    return <RoleBadge role={member.role} />;
  }
  return (
    <select
      value={member.role}
      disabled={saving}
      onChange={(e) => onChange(e.target.value as InvitableOrgRole)}
      data-testid={`team-member-role-${member.id}`}
      aria-label={tA11y('roleSelect', {
        name: fullName(member),
        role: tRoles(member.role),
      })}
      className="h-8 max-lg:h-11 rounded-md border border-border bg-bg-tertiary px-2 text-sm text-text-primary outline-none focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted disabled:cursor-not-allowed disabled:opacity-50"
    >
      {INVITABLE_ROLES.map((r) => (
        <option key={r} value={r}>
          {tRoles(r)}
        </option>
      ))}
    </select>
  );
}

interface RowActionsProps {
  member: MemberListItem;
  isSelf: boolean;
  canManage: boolean;
  isOwnerActor: boolean;
  onRemove: (m: MemberListItem) => void;
  onTransferOwnership: (m: MemberListItem) => void;
}

function RowActions({
  member,
  isSelf,
  canManage,
  isOwnerActor,
  onRemove,
  onTransferOwnership,
}: RowActionsProps): JSX.Element | null {
  const tActions = useTranslations('team.members.actions');
  const tA11y = useTranslations('team.a11y');
  if (!canManage) return null;
  // No actions are valid against your own row, and OWNER is protected by
  // the api regardless of caller role; render nothing in those cases so
  // the kebab does not promise something it cannot do.
  if (isSelf) return null;
  // ADR 182: pending invitees are no longer member rows (they live only in
  // the Invitations tab, which owns resend), so a member row never offers
  // resend — only transfer-ownership and remove.
  // Transfer ownership: only the OWNER can initiate, and the target
  // must be an active non-owner member.
  const showTransfer = isOwnerActor && member.role !== OrgRole.OWNER && member.isActive;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-testid={`team-member-actions-${member.id}`}
          aria-label={tA11y('memberActions', { name: fullName(member) })}
          // shrink-0: the row is a flex container, so without it the 44px
          // touch box is squeezed back to ~36px by its siblings.
          className="inline-flex h-9 w-9 shrink-0 max-lg:h-11 max-lg:w-11 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-dropdown min-w-[13.75rem] overflow-hidden rounded-md border border-border bg-bg-elevated p-1 text-sm text-text-primary shadow-lg data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          {showTransfer && (
            <DropdownMenu.Item
              onSelect={() => onTransferOwnership(member)}
              data-testid={`team-transfer-ownership-button-${member.id}`}
              className="flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 outline-none data-[highlighted]:bg-bg-tertiary"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
              <span>{tActions('transferOwnership')}</span>
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item
            onSelect={() => onRemove(member)}
            data-testid={`team-member-remove-${member.id}`}
            className="flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-status-error outline-none data-[highlighted]:bg-status-error/10"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
            <span>{tActions('remove')}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

interface MemberRowProps {
  member: MemberListItem;
  currentUserId: string | null;
  canManage: boolean;
  isOwnerActor: boolean;
  saving: boolean;
  onRoleChange: (m: MemberListItem, role: InvitableOrgRole) => void;
  onRemove: (m: MemberListItem) => void;
  onTransferOwnership: (m: MemberListItem) => void;
}

function DesktopRow({
  member,
  currentUserId,
  canManage,
  isOwnerActor,
  saving,
  onRoleChange,
  onRemove,
  onTransferOwnership,
}: MemberRowProps): JSX.Element {
  const tShared = useTranslations('team.shared');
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
  const formatRelative = useFormatRelativeTime();
  const formatJoined = (iso: string | null | undefined): string =>
    iso ? dateFmt.format(new Date(iso)) : tShared('valueUnavailable');
  const isSelf = member.userId === currentUserId;
  return (
    <div
      data-testid={`team-member-row-${member.id}`}
      className="grid grid-cols-[2fr_1.5fr_1fr_1fr_1fr_1fr_2.25rem] items-center gap-4 border-b border-border px-4 py-3 text-sm hover:bg-bg-secondary/50"
    >
      <div className="flex min-w-0 items-center gap-3">
        <Avatar member={member} />
        <div className="min-w-0">
          <p className="truncate font-medium text-text-primary">
            {fullName(member)}
            {isSelf && (
              <span className="ml-2 text-xs font-normal text-text-tertiary">
                {tShared('selfSuffix')}
              </span>
            )}
          </p>
          <p className="truncate text-xs text-text-tertiary sm:hidden">{member.email}</p>
        </div>
      </div>
      <div className="min-w-0 truncate text-text-secondary" title={member.email}>
        {member.email}
      </div>
      <div>
        <RoleSelect
          member={member}
          disabled={!canManage || isSelf}
          saving={saving}
          onChange={(r) => onRoleChange(member, r)}
        />
      </div>
      <div>
        <StatusPill member={member} />
      </div>
      <div className="text-text-secondary">{formatJoined(member.createdAt)}</div>
      <div
        className="text-text-secondary"
        data-testid={`team-member-last-seen-${member.id}`}
        title={member.lastLoginAt ?? undefined}
      >
        {formatLastSeen(member.lastLoginAt, formatRelative)}
      </div>
      <div className="flex items-center justify-end">
        <RowActions
          member={member}
          isSelf={isSelf}
          canManage={canManage}
          isOwnerActor={isOwnerActor}
          onRemove={onRemove}
          onTransferOwnership={onTransferOwnership}
        />
      </div>
    </div>
  );
}

function MobileCard({
  member,
  currentUserId,
  canManage,
  isOwnerActor,
  saving,
  onRoleChange,
  onRemove,
  onTransferOwnership,
}: MemberRowProps): JSX.Element {
  const t = useTranslations('team.members');
  const tShared = useTranslations('team.shared');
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
  const formatRelative = useFormatRelativeTime();
  const formatJoined = (iso: string | null | undefined): string =>
    iso ? dateFmt.format(new Date(iso)) : tShared('valueUnavailable');
  const isSelf = member.userId === currentUserId;
  return (
    <div
      data-testid={`team-member-row-${member.id}`}
      className="rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-4"
    >
      <div className="flex items-start gap-3">
        <Avatar member={member} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="truncate font-medium text-text-primary">
              {fullName(member)}
              {isSelf && (
                <span className="ml-2 text-xs font-normal text-text-tertiary">
                  {tShared('selfSuffix')}
                </span>
              )}
            </p>
            <StatusPill member={member} />
          </div>
          <p className="mt-0.5 truncate text-xs text-text-tertiary" title={member.email}>
            {member.email}
          </p>
        </div>
        <RowActions
          member={member}
          isSelf={isSelf}
          canManage={canManage}
          isOwnerActor={isOwnerActor}
          onRemove={onRemove}
          onTransferOwnership={onTransferOwnership}
        />
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 text-xs text-text-tertiary">
        <RoleSelect
          member={member}
          disabled={!canManage || isSelf}
          saving={saving}
          onChange={(r) => onRoleChange(member, r)}
        />
        <span>{t('joinedOn', { date: formatJoined(member.createdAt) })}</span>
      </div>
      <div
        className="mt-1 text-xs text-text-tertiary"
        data-testid={`team-member-last-seen-${member.id}`}
        title={member.lastLoginAt ?? undefined}
      >
        {t('lastSeenAt', { when: formatLastSeen(member.lastLoginAt, formatRelative) })}
      </div>
    </div>
  );
}

export function TeamPageClient(): JSX.Element {
  const router = useRouter();
  const tPage = useTranslations('team.page');
  const tMembers = useTranslations('team.members');
  const tMembersCols = useTranslations('team.members.columns');
  const tRemove = useTranslations('team.members.remove');
  const tToast = useTranslations('team.members.toast');
  const tInvitations = useTranslations('team.invitations');
  const tCancelConfirm = useTranslations('team.invitations.cancelConfirm');
  const tInvToast = useTranslations('team.invitations.toast');
  const tLeave = useTranslations('team.leave');
  const tLeaveToast = useTranslations('team.leave.toast');
  const tShared = useTranslations('team.shared');
  const tAuditLog = useTranslations('team.auditLog');
  const tTabs = useTranslations('team.tabs');
  const tRequests = useTranslations('membership.requests');

  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const orgs = useAuthStore((s) => s.organizations);
  const setOrganizations = useAuthStore((s) => s.setOrganizations);
  const setActiveOrg = useAuthStore((s) => s.setActiveOrg);

  const activeOrg = useMemo(
    () => orgs.find((o) => o.id === activeOrgId) ?? null,
    [orgs, activeOrgId],
  );
  const currentRole: OrgRole | null = activeOrg?.role ?? null;
  const orgName = activeOrg?.name ?? tShared('thisOrganizationFallback');

  const canManage = currentRole === OrgRole.OWNER || currentRole === OrgRole.ADMIN;
  const isOwnerActor = currentRole === OrgRole.OWNER;
  // The api 409s LAST_ORG_MEMBERSHIP for solo-org users — also blocks
  // the OWNER (must transfer first). We pre-disable the button locally
  // so the dialog is only shown when a leave is plausible; the dialog
  // still routes the 409 codes to clear next-step toasts in case the
  // local check is stale.
  const canLeave = !isOwnerActor && orgs.length > 1;

  // ── Server reads (TanStack Query, org-keyed) ─────────────────────────
  // Both lists are independently fetched + cached and keyed on the active
  // org (see `teamKeys`), so an org switch refetches cleanly. The member
  // roster drives the page's primary loading/empty/error states; the
  // pending-invitations query feeds the section further down.
  const membersQuery = useTeamMembers();
  const invitationsQuery = usePendingInvitations();
  // ADR 182 — pending join requests (OWNER/ADMIN only). Shares the query
  // key with JoinRequestsPanel so the tab badge and the panel read one
  // cache; the panel owns approve/deny.
  const joinRequestsQuery = useJoinRequests(canManage);
  const joinRequestCount = joinRequestsQuery.data?.length ?? 0;
  const members = useMemo<MemberListItem[]>(() => membersQuery.data ?? [], [membersQuery.data]);
  const pendingInvitations = useMemo<PendingInvitationListItem[]>(
    () => invitationsQuery.data ?? [],
    [invitationsQuery.data],
  );
  const loadingMembers = membersQuery.isPending;
  // The invitations list shares the api's permissive read gate, but a
  // failed fetch should not blank the section — render an empty list and
  // surface the failure through the member-list error banner only. We
  // therefore treat an errored invitations query as "loaded, empty".
  const loadingInvitations = invitationsQuery.isPending;
  // Surface only the member-roster error in the page banner — it is the
  // primary read. An invitations-only failure degrades to an empty
  // section rather than a hard error.

  // ── Mutations (TanStack Query, optimistic) ───────────────────────────
  const updateRoleMut = useUpdateMemberRole();
  const removeMemberMut = useRemoveMember();
  const resendMut = useResendInvitation();
  const cancelMut = useCancelInvitation();
  const invalidateTeam = useInvalidateTeam();

  const { confirm, confirmElement } = useConfirm();
  const [savingRoleFor, setSavingRoleFor] = useState<string | null>(null);
  const [busyInvitationId, setBusyInvitationId] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [transferTarget, setTransferTarget] = useState<MemberListItem | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string): void => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 5000);
  };

  // ── Member mutations (TanStack Query; optimistic patch lives in the
  //    mutation hooks, the page keeps the toast + saving-state UX) ───────
  const handleRoleChange = async (m: MemberListItem, nextRole: InvitableOrgRole): Promise<void> => {
    if (m.role === nextRole) return;
    setSavingRoleFor(m.id);
    try {
      await updateRoleMut.mutateAsync({ membershipId: m.id, role: nextRole });
      showToast(tToast('roleUpdated', { name: fullName(m) }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(tToast('roleUpdateFailed', { message: msg }));
    } finally {
      setSavingRoleFor(null);
    }
  };

  const handleRemove = async (m: MemberListItem): Promise<void> => {
    const ok = await confirm({
      title: tRemove('confirmTitle', { name: fullName(m) }),
      body: tRemove('confirmBody'),
      confirmLabel: tRemove('confirmLabel'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await removeMemberMut.mutateAsync(m.id);
      showToast(tToast('memberRemoved', { name: fullName(m) }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(tToast('memberRemoveFailed', { message: msg }));
    }
  };

  const handleInvited = (msg: string): void => {
    setInviteOpen(false);
    showToast(msg);
    // Converge the invitations list so the new pending invite appears
    // (ADR 182: invitees are no longer member rows). The dialog owns the
    // actual POST; the page just invalidates the org-scoped team cache.
    void invalidateTeam();
  };

  const handleResendInvitation = async (invitation: PendingInvitationListItem): Promise<void> => {
    setBusyInvitationId(invitation.id);
    try {
      // The mutation patches the row's expiry in the cache on success so
      // the countdown updates without a visible refetch.
      const result = await resendMut.mutateAsync(invitation.id);
      const msMs = new Date(result.expiresAt).getTime() - Date.now();
      const days = Math.max(1, Math.round(msMs / 86_400_000));
      showToast(tInvToast('resent', { email: invitation.email, days }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(tInvToast('resendFailed', { message: msg }));
    } finally {
      setBusyInvitationId(null);
    }
  };

  // ── New: Cancel pending invitation ──────────────────────────────────
  const handleCancelInvitation = async (invitation: PendingInvitationListItem): Promise<void> => {
    const ok = await confirm({
      title: tCancelConfirm('title', { email: invitation.email }),
      body: tCancelConfirm('body'),
      confirmLabel: tCancelConfirm('confirmLabel'),
      destructive: true,
    });
    if (!ok) return;
    setBusyInvitationId(invitation.id);
    try {
      // The mutation optimistically drops the invitation row and, on
      // settle, invalidates the whole team cluster — so the matching
      // member row's pending flag (soft-deleted server-side in the same
      // transaction) is reconciled without an explicit member refetch.
      await cancelMut.mutateAsync(invitation.id);
      showToast(tInvToast('cancelled', { email: invitation.email }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(tInvToast('cancelFailed', { message: msg }));
    } finally {
      setBusyInvitationId(null);
    }
  };

  // ── New: Transfer ownership ─────────────────────────────────────────
  const handleOpenTransfer = (m: MemberListItem): void => {
    setTransferTarget(m);
  };

  const handleTransferred = (_response: TransferOwnershipResponse, msg: string): void => {
    // The dialog owns the POST; both affected rows are persisted
    // server-side in one transaction. Converge the roster by
    // invalidating the org-scoped team cache rather than hand-patching
    // the response into the cache.
    void invalidateTeam();
    // Patch the auth-store role for the active org so the rest of the
    // UI (sidebar, billing buttons, …) demotes immediately. This is
    // genuine cross-cutting auth state, not part of the team cache.
    if (activeOrgId) {
      setOrganizations(orgs.map((o) => (o.id === activeOrgId ? { ...o, role: OrgRole.ADMIN } : o)));
    }
    setTransferTarget(null);
    showToast(msg);
  };

  // ── New: Leave organization ─────────────────────────────────────────
  const handleLeftOrg = (): void => {
    setLeaveOpen(false);
    showToast(tLeaveToast('left', { orgName }));
    // Drop the org from the in-memory store and pivot to whichever org
    // is still available; if none, fall through to /dashboard which
    // handles the empty-state.
    const remaining = orgs.filter((o) => o.id !== activeOrgId);
    setOrganizations(remaining);
    if (remaining.length > 0) {
      setActiveOrg(remaining[0]!.id);
    }
    router.replace('/dashboard');
  };

  const handleLeaveBlocked = (code: 'OWNER_CANNOT_LEAVE' | 'LAST_ORG_MEMBERSHIP'): void => {
    setLeaveOpen(false);
    if (code === 'OWNER_CANNOT_LEAVE') {
      showToast(tLeaveToast('blockedOwner'));
      return;
    }
    showToast(tLeaveToast('blockedLastOrg'));
  };

  // ── Sort ─────────────────────────────────────────────────────────────
  const sortedMembers = useMemo(() => {
    return [...members].sort((a, b) => {
      // Owners first, then by createdAt desc.
      if (a.role === OrgRole.OWNER && b.role !== OrgRole.OWNER) return -1;
      if (b.role === OrgRole.OWNER && a.role !== OrgRole.OWNER) return 1;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [members]);

  return (
    <div>
      <PageHeader
        title={tPage('title')}
        description={tPage('description')}
        actions={
          canManage ? (
            <Button
              onClick={() => setInviteOpen(true)}
              data-testid="team-invite-button"
              className="inline-flex items-center gap-2"
            >
              <Plus className="h-4 w-4" aria-hidden />
              {tPage('inviteCta')}
            </Button>
          ) : null
        }
      />

      {toast && (
        <div
          className="mb-4 rounded-md border border-status-success/30 bg-status-success/10 p-3 text-sm text-status-success"
          data-testid="team-toast"
          role="status"
        >
          {toast}
        </div>
      )}

      {membersQuery.isError && (
        <QueryError
          testId="team-error"
          error={membersQuery.error}
          onRetry={() => void membersQuery.refetch()}
          className="mb-4"
        />
      )}

      {/* Domain access policy awareness (ADR 176): before any verified
          domain exists, explain that domain-based access control is
          available and deep-link to Settings → Security; once verified and
          armed, name the active mode. Advisory only — invites and member
          management stay fully enabled either way. */}
      <TeamDomainPolicyNotice canManage={canManage} />

      <Tabs.Root defaultValue="members" className="w-full">
        <Tabs.List
          className="mb-6 inline-flex flex-wrap gap-1 rounded-md border border-border bg-bg-tertiary p-1"
          aria-label={tTabs('ariaLabel')}
        >
          <TabTrigger value="members">{tTabs('members')}</TabTrigger>
          <TabTrigger value="invitations" count={pendingInvitations.length}>
            {tTabs('invitations')}
          </TabTrigger>
          {canManage && (
            <TabTrigger value="requests" count={joinRequestCount}>
              {tTabs('requests')}
            </TabTrigger>
          )}
          {canManage && <TabTrigger value="activity">{tTabs('activity')}</TabTrigger>}
        </Tabs.List>

        <Tabs.Content value="members" data-testid="team-members-tab">
          {loadingMembers ? (
            <p className="text-sm text-text-tertiary" data-testid="team-loading">
              {tMembers('loading')}
            </p>
          ) : sortedMembers.length === 0 ? (
            <EmptyState
              testId="team-empty"
              icon={Users}
              title={tMembers('emptyTitle')}
              description={tMembers('emptyDescription')}
              primaryCta={
                canManage
                  ? {
                      label: tPage('inviteCta'),
                      icon: Plus,
                      onClick: () => setInviteOpen(true),
                      testId: 'team-empty-cta',
                    }
                  : undefined
              }
            />
          ) : (
            <>
              {/* Mobile: card stack. */}
              <div data-testid="team-member-cards" className="flex flex-col gap-3 sm:hidden">
                {sortedMembers.map((m) => (
                  <MobileCard
                    key={m.id}
                    member={m}
                    currentUserId={currentUserId}
                    canManage={canManage}
                    isOwnerActor={isOwnerActor}
                    saving={savingRoleFor === m.id}
                    onRoleChange={(mem, role) => void handleRoleChange(mem, role)}
                    onRemove={(mem) => void handleRemove(mem)}
                    onTransferOwnership={handleOpenTransfer}
                  />
                ))}
              </div>
              {/* Desktop: 7-column grid table (Member, Email, Role, Status, Joined, Last seen, ⋯). */}
              <div
                data-testid="team-member-table"
                className="hidden overflow-hidden rounded-lg border border-border sm:block"
              >
                <div className="grid grid-cols-[2fr_1.5fr_1fr_1fr_1fr_1fr_2.25rem] gap-4 border-b border-border bg-bg-secondary/40 px-4 py-2 text-xs uppercase tracking-wide text-text-tertiary">
                  <div>{tMembersCols('member')}</div>
                  <div>{tMembersCols('email')}</div>
                  <div>{tMembersCols('role')}</div>
                  <div>{tMembersCols('status')}</div>
                  <div>{tMembersCols('joined')}</div>
                  <div>{tMembersCols('lastSeen')}</div>
                  <div className="w-9" aria-hidden />
                </div>
                {sortedMembers.map((m) => (
                  <DesktopRow
                    key={m.id}
                    member={m}
                    currentUserId={currentUserId}
                    canManage={canManage}
                    isOwnerActor={isOwnerActor}
                    saving={savingRoleFor === m.id}
                    onRoleChange={(mem, role) => void handleRoleChange(mem, role)}
                    onRemove={(mem) => void handleRemove(mem)}
                    onTransferOwnership={handleOpenTransfer}
                  />
                ))}
              </div>
            </>
          )}
        </Tabs.Content>

        {/* Pending invitations — its own tab. The trigger carries a live
            count badge so the transient pending state stays visible at a
            glance without a permanent stacked section pushing the roster
            down. Read-permitted for all members; resend / cancel actions
            inside are still gated by `canManage`. */}
        <Tabs.Content value="invitations" data-testid="team-invitations-tab" className="space-y-3">
          <p className="text-sm text-text-secondary">{tInvitations('sectionDescription')}</p>
          <PendingInvitationsList
            invitations={pendingInvitations}
            loading={loadingInvitations}
            canManage={canManage}
            busyId={busyInvitationId}
            onResend={(inv) => void handleResendInvitation(inv)}
            onCancel={(inv) => void handleCancelInvitation(inv)}
          />
        </Tabs.Content>

        {/* Requests — pending join requests from users at a verified org
            domain (ADR 182). OWNER/ADMIN only; approve mints an active
            membership at the chosen role, deny closes the request. */}
        {canManage && (
          <Tabs.Content value="requests" data-testid="team-requests-tab" className="space-y-3">
            <p className="text-sm text-text-secondary">{tRequests('sectionDescription')}</p>
            <JoinRequestsPanel enabled={canManage} onToast={showToast} />
          </Tabs.Content>
        )}

        {/* Activity — people-action audit log. OWNER/ADMIN only: the trail
            records sensitive people/security actions and is not for editors
            or viewers. The API enforces the same OWNER/ADMIN gate; this
            `canManage` check just hides the tab for everyone else. Lives in
            its own tab (no longer a permanently expanded stacked section) so
            the member roster leads and the forensic log is opt-in — one
            click, not a wall of 20 rows on every visit. */}
        {canManage && (
          <Tabs.Content value="activity" data-testid="team-audit-log-section" className="space-y-3">
            <p className="text-sm text-text-secondary">{tAuditLog('sectionDescription')}</p>
            <AuditLogPanel />
          </Tabs.Content>
        )}
      </Tabs.Root>

      {/* Footer: leave-organization action.
          Placement: page footer rather than self-row kebab. Three reasons:
          1) the action is destructive but uniquely about THIS user, so it
             belongs in a one-shot location not duplicated per row;
          2) the self-row kebab is empty by design (we forbid acting on
             yourself for everything else); putting Leave there as the only
             action would feel incongruous with the rest of the kebab UX;
          3) the footer location matches the convention used by every
             SaaS we benchmarked (Linear, Vercel, GitHub Settings).      */}
      {currentRole !== null && (
        <footer className="mt-12 border-t border-border pt-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3 className="font-display text-sm font-semibold text-text-primary">
                {tLeave('footerTitle', { orgName })}
              </h3>
              <p className="mt-1 text-sm text-text-secondary">
                {isOwnerActor
                  ? tLeave('footerOwnerBlocked')
                  : orgs.length <= 1
                    ? tLeave('footerLastOrg')
                    : tLeave('footerDefault')}
              </p>
            </div>
            <Button
              variant="danger"
              onClick={() => setLeaveOpen(true)}
              disabled={!canLeave}
              data-testid="team-leave-org-button"
              className="inline-flex items-center gap-2"
            >
              <LogOut className="h-4 w-4" aria-hidden />
              {tLeave('footerCta')}
            </Button>
          </div>
        </footer>
      )}

      {inviteOpen && (
        <InviteMemberDialog onClose={() => setInviteOpen(false)} onInvited={handleInvited} />
      )}

      {transferTarget && (
        <TransferOwnershipDialog
          target={transferTarget}
          onClose={() => setTransferTarget(null)}
          onTransferred={handleTransferred}
        />
      )}

      {leaveOpen && (
        <LeaveOrgDialog
          orgName={orgName}
          onClose={() => setLeaveOpen(false)}
          onLeft={handleLeftOrg}
          onBlocked={handleLeaveBlocked}
        />
      )}
      {confirmElement}
    </div>
  );
}

interface TabTriggerProps {
  value: string;
  /** Optional count rendered as a compact pill after the label (e.g. pending invitations). Hidden when 0 / undefined. */
  count?: number;
  children: ReactNode;
}

/**
 * Segmented-control tab trigger, styled to match the admin console's
 * `Tabs.List` so the two tabbed surfaces read identically. The optional
 * `count` pill surfaces transient state (pending invitations) on the tab
 * itself, so the roster can lead without a permanent stacked section.
 */
function TabTrigger({ value, count, children }: TabTriggerProps): JSX.Element {
  const showCount = typeof count === 'number' && count > 0;
  return (
    <Tabs.Trigger
      value={value}
      data-testid={`team-tab-${value}`}
      className={cn(
        // py-1.5 renders ~33px. Hold the 44px touch floor through the tablet
        // range, matching SectionNav's `strip` variant (MOBILE.md §3).
        'inline-flex items-center gap-2 rounded-sm px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors',
        'min-h-[var(--touch-target-min)] lg:min-h-0',
        'hover:text-text-primary',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted',
        'data-[state=active]:bg-bg-secondary data-[state=active]:text-text-primary data-[state=active]:shadow-sm',
      )}
    >
      {children}
      {showCount && (
        <span
          data-testid={`team-tab-${value}-count`}
          className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-bg-elevated px-1.5 text-xs font-semibold text-text-secondary"
        >
          {count}
        </span>
      )}
    </Tabs.Trigger>
  );
}
