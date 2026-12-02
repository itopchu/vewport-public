'use client';

/**
 * P1 #1 — TanStack-Query data layer for the `/team` cluster.
 *
 * Replaces the hand-rolled `useEffect` + `useState` fetch block that
 * previously lived in {@link TeamPageClient}. Two server reads back the
 * surface — the member roster (`listMembers`) and the outstanding
 * invitation list (`listPendingInvitations('pending')`) — plus four
 * row-level mutations (role change, remove, resend, cancel).
 *
 * ── Org isolation ──────────────────────────────────────────────────
 * Every key embeds the active org id via {@link teamKeys}. An org switch
 * changes the key, so cached rows from the previous tenant are never
 * shown for the new one; the `queryClient.clear()` already wired into the
 * dashboard layout's org-switch effect is therefore sufficient, and these
 * keys also make a targeted `invalidateQueries({ queryKey: teamKeys.all })`
 * scope cleanly to the current org.
 *
 * ── Optimistic mutations ───────────────────────────────────────────
 * The legacy page patched its local state immediately and rolled back on
 * error to keep the table responsive. That behavior is preserved here via
 * `onMutate`/`onError`/`onSettled` against the TanStack cache so the UI
 * still updates the instant a select changes or a row is removed.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  type InvitableOrgRole,
  type MemberListItem,
  type PendingInvitationListItem,
  type ResendInvitationResponse,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import {
  cancelInvitation,
  listMembers,
  listPendingInvitations,
  removeMember,
  resendInvitation,
  updateMemberRole,
} from '@/lib/team-api';
import {
  patchById,
  removeById,
  useOptimisticListMutation,
  type OptimisticListMutationContext,
} from '@/hooks/useOptimisticListMutation';

/**
 * Query-key factory for the team cluster. `orgId` is always the first
 * dynamic segment so a tenant switch invalidates automatically.
 */
export const teamKeys = {
  all: (orgId: string | null) => ['team', orgId] as const,
  members: (orgId: string | null) =>
    [...teamKeys.all(orgId), 'members'] as const,
  invitations: (orgId: string | null) =>
    [...teamKeys.all(orgId), 'invitations', 'pending'] as const,
};

const TEAM_STALE_TIME_MS = 30_000;

/**
 * Member roster for the active organization, sorted server-side and
 * returned verbatim. Gated on a non-null `activeOrgId` so we never fire
 * the request before the auth store has hydrated an org.
 */
export function useTeamMembers(): UseQueryResult<MemberListItem[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<MemberListItem[], Error>({
    queryKey: teamKeys.members(orgId),
    queryFn: () => listMembers(),
    enabled: !!orgId,
    staleTime: TEAM_STALE_TIME_MS,
  });
}

/**
 * Outstanding (`status=pending`) invitations for the active org.
 *
 * The api permits every org role to read this list, so it is not gated
 * on `canManage`. A failed fetch surfaces through the query's `isError`
 * just like the member list; the page renders both lists' empty/error
 * states independently.
 */
export function usePendingInvitations(): UseQueryResult<
  PendingInvitationListItem[],
  Error
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<PendingInvitationListItem[], Error>({
    queryKey: teamKeys.invitations(orgId),
    queryFn: () => listPendingInvitations('pending'),
    enabled: !!orgId,
    staleTime: TEAM_STALE_TIME_MS,
  });
}

export interface UpdateMemberRoleVariables {
  membershipId: string;
  role: InvitableOrgRole;
}

/**
 * Optimistically promotes/demotes a member, rolling back to the prior
 * roster on error. Mirrors the legacy in-place patch so the role badge
 * updates the instant the select changes. `onSuccessExtra` reconciles the
 * optimistic row with the server's canonical shape once it lands.
 */
export function useUpdateMemberRole(): UseMutationResult<
  MemberListItem,
  Error,
  UpdateMemberRoleVariables,
  OptimisticListMutationContext<MemberListItem[]>
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const key = teamKeys.members(orgId);
  return useOptimisticListMutation<
    MemberListItem[],
    UpdateMemberRoleVariables,
    MemberListItem
  >({
    queryKey: key,
    mutationFn: ({ membershipId, role }) =>
      updateMemberRole(membershipId, { role }),
    updater: (rows, { membershipId, role }) =>
      (rows ?? []).map((row) =>
        row.id === membershipId ? { ...row, role } : row,
      ),
    onSuccessExtra: (updated, _vars, qc) => {
      qc.setQueryData<MemberListItem[]>(key, (rows) =>
        (rows ?? []).map((row) => (row.id === updated.id ? updated : row)),
      );
    },
    invalidateKey: teamKeys.all(orgId),
  });
}

/**
 * Optimistically removes a member from the roster, restoring it on error.
 */
export function useRemoveMember(): UseMutationResult<
  void,
  Error,
  string,
  OptimisticListMutationContext<MemberListItem[]>
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const key = teamKeys.members(orgId);
  return useOptimisticListMutation<MemberListItem[], string, void>({
    queryKey: key,
    mutationFn: (membershipId) => removeMember(membershipId),
    updater: (rows, membershipId) => removeById(membershipId, rows),
    invalidateKey: teamKeys.all(orgId),
  });
}

/**
 * Re-issues a pending invitation. On success the matching row's expiry
 * is patched in place so the countdown updates without a refetch; the
 * cluster is still invalidated on settle to converge with the server.
 */
export function useResendInvitation(): UseMutationResult<
  ResendInvitationResponse,
  Error,
  string
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const key = teamKeys.invitations(orgId);
  return useMutation<ResendInvitationResponse, Error, string>({
    mutationFn: (invitationId) => resendInvitation(invitationId),
    onSuccess: (result, invitationId) => {
      qc.setQueryData<PendingInvitationListItem[]>(key, (rows) =>
        patchById(invitationId, { expiresAt: result.expiresAt }, rows),
      );
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: teamKeys.all(orgId) });
    },
  });
}

/**
 * Optimistically revokes a pending invitation, restoring the row on
 * error. Invalidates the whole cluster on settle because cancelling also
 * soft-deletes the matching membership server-side, so the member roster
 * may have changed too.
 */
export function useCancelInvitation(): UseMutationResult<
  void,
  Error,
  string,
  OptimisticListMutationContext<PendingInvitationListItem[]>
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const key = teamKeys.invitations(orgId);
  return useOptimisticListMutation<PendingInvitationListItem[], string, void>({
    queryKey: key,
    mutationFn: (invitationId) => cancelInvitation(invitationId),
    updater: (rows, invitationId) => removeById(invitationId, rows),
    invalidateKey: teamKeys.all(orgId),
  });
}

/**
 * Returns a stable callback that invalidates the whole team cluster for
 * the active org. Used by dialog-completion handlers (invite, transfer,
 * leave) whose mutations live inside the dialog components themselves —
 * the page just needs to converge both lists afterwards.
 */
export function useInvalidateTeam(): () => Promise<void> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return () => qc.invalidateQueries({ queryKey: teamKeys.all(orgId) });
}
