'use client';

/**
 * ADR 182 (GitHub-model membership) — TanStack-Query data layer for the
 * cross-org invitation inbox, discoverable-orgs / request-to-join, and the
 * admin join-request review surface.
 *
 * The invitation inbox + discovery lists are USER-scoped (not org-scoped):
 * they span every org the caller belongs to / could join, so their keys do
 * NOT embed `activeOrgId`. The admin join-request list IS org-scoped and
 * keys on the active org so a switch refetches cleanly.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  type AcceptInvitationResult,
  type DiscoverableOrganization,
  type JoinRequestListItem,
  type MyInvitationListItem,
  type OrgRole,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import {
  acceptMyInvitation,
  approveJoinRequest,
  declineMyInvitation,
  denyJoinRequest,
  listDiscoverableOrganizations,
  listJoinRequests,
  listMyInvitations,
  requestToJoinOrganization,
} from '@/lib/membership-api';

// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const membershipKeys = {
  myInvitations: ['membership', 'invitations', 'me'] as const,
  discoverable: ['membership', 'discoverable'] as const,
  joinRequests: (orgId: string | null) =>
    ['membership', 'join-requests', orgId] as const,
};

const STALE_TIME_MS = 30_000;

/** Pending cross-org invitations for the logged-in user. */
export function useMyInvitations(): UseQueryResult<
  MyInvitationListItem[],
  Error
> {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  return useQuery<MyInvitationListItem[], Error>({
    queryKey: membershipKeys.myInvitations,
    queryFn: () => listMyInvitations(),
    enabled: !!userId,
    staleTime: STALE_TIME_MS,
  });
}

/** Orgs the caller could request to join (verified-domain matches). */
export function useDiscoverableOrganizations(): UseQueryResult<
  DiscoverableOrganization[],
  Error
> {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  return useQuery<DiscoverableOrganization[], Error>({
    queryKey: membershipKeys.discoverable,
    queryFn: () => listDiscoverableOrganizations(),
    enabled: !!userId,
    staleTime: STALE_TIME_MS,
  });
}

/**
 * Accept an invitation. The caller is responsible for merging the returned
 * org list into the auth store + switching into the joined org; this hook
 * just performs the POST and drops the invitation from the inbox cache.
 */
export function useAcceptInvitation(): UseMutationResult<
  AcceptInvitationResult,
  Error,
  string
> {
  const qc = useQueryClient();
  return useMutation<AcceptInvitationResult, Error, string>({
    mutationFn: (invitationId) => acceptMyInvitation(invitationId),
    onSuccess: (_result, invitationId) => {
      qc.setQueryData<MyInvitationListItem[]>(
        membershipKeys.myInvitations,
        (rows) => (rows ?? []).filter((r) => r.id !== invitationId),
      );
    },
  });
}

/** Decline an invitation, optimistically dropping it from the inbox. */
export function useDeclineInvitation(): UseMutationResult<
  void,
  Error,
  string,
  { previous: MyInvitationListItem[] | undefined }
> {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    string,
    { previous: MyInvitationListItem[] | undefined }
  >({
    mutationFn: (invitationId) => declineMyInvitation(invitationId),
    onMutate: async (invitationId) => {
      await qc.cancelQueries({ queryKey: membershipKeys.myInvitations });
      const previous = qc.getQueryData<MyInvitationListItem[]>(
        membershipKeys.myInvitations,
      );
      qc.setQueryData<MyInvitationListItem[]>(
        membershipKeys.myInvitations,
        (rows) => (rows ?? []).filter((r) => r.id !== invitationId),
      );
      return { previous };
    },
    onError: (_err, _id, context) => {
      if (context?.previous) {
        qc.setQueryData(membershipKeys.myInvitations, context.previous);
      }
    },
  });
}

/** Request to join a discoverable org, dropping it from the list on success. */
export function useRequestToJoin(): UseMutationResult<void, Error, string> {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (orgId) => requestToJoinOrganization(orgId),
    onSuccess: (_v, orgId) => {
      qc.setQueryData<DiscoverableOrganization[]>(
        membershipKeys.discoverable,
        (rows) => (rows ?? []).filter((r) => r.id !== orgId),
      );
    },
  });
}

// ── Admin join-request review ─────────────────────────────────────────

/** Pending join requests for the active org (OWNER/ADMIN only). */
export function useJoinRequests(
  enabled: boolean,
): UseQueryResult<JoinRequestListItem[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<JoinRequestListItem[], Error>({
    queryKey: membershipKeys.joinRequests(orgId),
    queryFn: () => listJoinRequests(),
    enabled: enabled && !!orgId,
    staleTime: STALE_TIME_MS,
  });
}

export interface ApproveJoinRequestVariables {
  reqId: string;
  role?: OrgRole;
}

/** Approve a join request, dropping it from the pending list on success. */
export function useApproveJoinRequest(): UseMutationResult<
  void,
  Error,
  ApproveJoinRequestVariables
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation<void, Error, ApproveJoinRequestVariables>({
    mutationFn: ({ reqId, role }) => approveJoinRequest(reqId, role),
    onSuccess: (_v, { reqId }) => {
      qc.setQueryData<JoinRequestListItem[]>(
        membershipKeys.joinRequests(orgId),
        (rows) => (rows ?? []).filter((r) => r.id !== reqId),
      );
      // Approving mints a member — converge the team roster too.
      void qc.invalidateQueries({ queryKey: ['team', orgId] });
    },
  });
}

/** Deny a join request, dropping it from the pending list on success. */
export function useDenyJoinRequest(): UseMutationResult<void, Error, string> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation<void, Error, string>({
    mutationFn: (reqId) => denyJoinRequest(reqId),
    onSuccess: (_v, reqId) => {
      qc.setQueryData<JoinRequestListItem[]>(
        membershipKeys.joinRequests(orgId),
        (rows) => (rows ?? []).filter((r) => r.id !== reqId),
      );
    },
  });
}
