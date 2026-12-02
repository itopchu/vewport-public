import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { withClient } from './withClient';
import { OrgRole, type MemberListItem } from '@vewport/shared-types';

const removeMemberMock = vi.fn();

vi.mock('@/lib/team-api', () => ({
  removeMember: (...args: unknown[]) => removeMemberMock(...args),
  cancelInvitation: vi.fn(),
  listMembers: vi.fn(),
  listPendingInvitations: vi.fn(),
  resendInvitation: vi.fn(),
  updateMemberRole: vi.fn(),
}));

// eslint-disable-next-line import/first
import { teamKeys, useRemoveMember } from '../useTeam';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/stores/authStore';

const ORG_ID = 'org-1';


function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function makeMember(id: string, role: MemberListItem['role']): MemberListItem {
  return {
    id,
    userId: `user-${id}`,
    email: `${id}@example.com`,
    firstName: 'Test',
    lastName: 'User',
    avatarUrl: null,
    role,
    isActive: true,
    emailVerified: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastLoginAt: null,
  };
}

const members: MemberListItem[] = [
  makeMember('m-1', OrgRole.ADMIN),
  makeMember('m-2', OrgRole.EDITOR),
];

describe('useTeam — useRemoveMember (ported onto useOptimisticListMutation)', () => {
  beforeEach(() => {
    useAuthStore.setState({ activeOrgId: ORG_ID } as never);
    removeMemberMock.mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  it('removes the row from the roster the instant the mutation fires', async () => {
    const qc = makeClient();
    qc.setQueryData(teamKeys.members(ORG_ID), members);
    let resolveRemove: (() => void) | undefined;
    removeMemberMock.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveRemove = resolve;
      }),
    );

    const { result } = renderHook(() => useRemoveMember(), { wrapper: withClient(qc) });

    act(() => {
      result.current.mutate('m-1');
    });

    await waitFor(() => {
      expect(qc.getQueryData<MemberListItem[]>(teamKeys.members(ORG_ID))).toEqual([
        members[1],
      ]);
    });

    resolveRemove?.();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('restores the roster when the server rejects the removal', async () => {
    const qc = makeClient();
    qc.setQueryData(teamKeys.members(ORG_ID), members);
    let rejectRemove: ((err: Error) => void) | undefined;
    removeMemberMock.mockReturnValue(
      new Promise<void>((_resolve, reject) => {
        rejectRemove = reject;
      }),
    );

    const { result } = renderHook(() => useRemoveMember(), { wrapper: withClient(qc) });

    act(() => {
      result.current.mutate('m-1');
    });

    await waitFor(() => {
      expect(qc.getQueryData<MemberListItem[]>(teamKeys.members(ORG_ID))).toEqual([
        members[1],
      ]);
    });

    act(() => {
      rejectRemove?.(new Error('forbidden'));
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(qc.getQueryData<MemberListItem[]>(teamKeys.members(ORG_ID))).toEqual(members);
  });
});
