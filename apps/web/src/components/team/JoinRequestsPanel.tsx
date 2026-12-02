'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { UserPlus } from 'lucide-react';
import {
  type InvitableOrgRole,
  type JoinRequestListItem,
  OrgRole,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { EmptyState } from '@/components/shared/empty-state';
import {
  useApproveJoinRequest,
  useDenyJoinRequest,
  useJoinRequests,
} from '@/hooks/useMembership';

const INVITABLE_ROLES: InvitableOrgRole[] = [
  OrgRole.ADMIN,
  OrgRole.EDITOR,
  OrgRole.VIEWER,
];

interface JoinRequestsPanelProps {
  /** Gate the underlying query — OWNER/ADMIN only. */
  enabled: boolean;
  onToast: (msg: string) => void;
}

/**
 * ADR 182 — admin review of pending join requests for the active org.
 * Each row shows the requester and a role picker (default VIEWER) with
 * Approve / Deny actions. Mounted inside the Team page's "Requests" tab,
 * which is itself gated on `canManage`, so this trusts the API's
 * OWNER/ADMIN guard for the actual authority.
 */
export function JoinRequestsPanel({
  enabled,
  onToast,
}: JoinRequestsPanelProps): JSX.Element {
  const t = useTranslations('membership.requests');
  const tRoles = useTranslations('team.roles');
  const query = useJoinRequests(enabled);
  const approveMut = useApproveJoinRequest();
  const denyMut = useDenyJoinRequest();

  const requests = useMemo<JoinRequestListItem[]>(
    () => query.data ?? [],
    [query.data],
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [roleById, setRoleById] = useState<Record<string, InvitableOrgRole>>({});

  const roleFor = (id: string): InvitableOrgRole => roleById[id] ?? OrgRole.VIEWER;

  const handleApprove = async (req: JoinRequestListItem): Promise<void> => {
    setBusyId(req.id);
    try {
      await approveMut.mutateAsync({ reqId: req.id, role: roleFor(req.id) });
      onToast(t('toast.approved', { name: req.requesterName }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(t('toast.approveFailed', { message: msg }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeny = async (req: JoinRequestListItem): Promise<void> => {
    setBusyId(req.id);
    try {
      await denyMut.mutateAsync(req.id);
      onToast(t('toast.denied', { name: req.requesterName }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(t('toast.denyFailed', { message: msg }));
    } finally {
      setBusyId(null);
    }
  };

  if (query.isPending) {
    return (
      <p className="text-sm text-text-tertiary" data-testid="team-requests-loading">
        {t('loading')}
      </p>
    );
  }

  if (requests.length === 0) {
    return (
      <EmptyState
        testId="team-requests-empty"
        icon={UserPlus}
        title={t('emptyTitle')}
        description={t('emptyDescription')}
      />
    );
  }

  return (
    <ul className="space-y-2" data-testid="team-requests-list">
      {requests.map((req) => (
        <JoinRequestRow
          key={req.id}
          request={req}
          role={roleFor(req.id)}
          busy={busyId === req.id}
          tRoles={tRoles}
          onRoleChange={(role) =>
            setRoleById((prev) => ({ ...prev, [req.id]: role }))
          }
          onApprove={() => void handleApprove(req)}
          onDeny={() => void handleDeny(req)}
        />
      ))}
    </ul>
  );
}

interface JoinRequestRowProps {
  request: JoinRequestListItem;
  role: InvitableOrgRole;
  busy: boolean;
  tRoles: (key: string) => string;
  onRoleChange: (role: InvitableOrgRole) => void;
  onApprove: () => void;
  onDeny: () => void;
}

function JoinRequestRow({
  request,
  role,
  busy,
  tRoles,
  onRoleChange,
  onApprove,
  onDeny,
}: JoinRequestRowProps): JSX.Element {
  const t = useTranslations('membership.requests');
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
  const name = request.requesterName || request.email;
  return (
    <li
      data-testid={`team-request-row-${request.id}`}
      className="flex flex-col gap-3 rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p className="truncate font-medium text-text-primary">{name}</p>
        <p className="truncate text-xs text-text-tertiary" title={request.email}>
          {request.email}
        </p>
        <p className="mt-0.5 text-xs text-text-tertiary">
          {t('requestedOn', { date: dateFmt.format(new Date(request.createdAt)) })}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`request-role-${request.id}`}>
          {t('roleLabel')}
        </label>
        <select
          id={`request-role-${request.id}`}
          value={role}
          disabled={busy}
          onChange={(e) => onRoleChange(e.target.value as InvitableOrgRole)}
          data-testid={`team-request-role-${request.id}`}
          className="h-9 rounded-md border border-border bg-bg-tertiary px-2 text-sm text-text-primary outline-none focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          {INVITABLE_ROLES.map((r) => (
            <option key={r} value={r}>
              {tRoles(r)}
            </option>
          ))}
        </select>
        <Button
          variant="secondary"
          onClick={onDeny}
          disabled={busy}
          data-testid={`team-request-deny-${request.id}`}
        >
          {t('deny')}
        </Button>
        <Button
          onClick={onApprove}
          disabled={busy}
          data-testid={`team-request-approve-${request.id}`}
        >
          {busy ? t('approving') : t('approve')}
        </Button>
      </div>
    </li>
  );
}
