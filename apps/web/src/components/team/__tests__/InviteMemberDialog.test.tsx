import * as React from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { OrgRole } from '@vewport/shared-types';
import enMessages from '../../../../messages/en.json';

vi.mock('@/lib/team-api', () => ({
  inviteMember: vi.fn(async () => ({
    // ADR 182: the invite response now carries the pending invitation
    // (not a member row) plus the optional dev/test accept link.
    invitation: {
      id: 'invitation-1',
      email: 'teammate@example.com',
      role: 'editor',
      invitedByUserId: 'user-1',
      invitedByName: 'Owner One',
      invitedAt: '2026-07-22T00:00:00.000Z',
      expiresAt: '2026-07-29T00:00:00.000Z',
    },
    acceptUrl: 'http://localhost:4401/accept-invite?token=tok-1',
  })),
}));

import { InviteMemberDialog } from '../InviteMemberDialog';
import * as teamApi from '@/lib/team-api';
import { ApiError } from '@/lib/api-client';

const inviteMock = teamApi.inviteMember as unknown as Mock;

function renderDialog(): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <InviteMemberDialog onClose={vi.fn()} onInvited={vi.fn()} />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  inviteMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('InviteMemberDialog (unlimited membership)', () => {
  it('renders no member-limit or seat copy anywhere in the dialog', () => {
    const { getByTestId } = renderDialog();

    const modal = getByTestId('team-invite-modal');
    const text = modal.textContent ?? '';
    // Membership is unlimited — the invite flow must never mention seats
    // or member limits (empty states, hints, tooltips included). Pins the
    // real EN catalog via NextIntlClientProvider, not a key-echo mock.
    expect(text).not.toMatch(/\bseats?\b/i);
    expect(text).not.toMatch(/\blimits?\b/i);
    expect(text).not.toMatch(/\blimited\b/i);
  });

  it('invites without any quota gate and surfaces no limit copy afterwards', async () => {
    const { getByTestId } = renderDialog();

    await act(async () => {
      fireEvent.change(getByTestId('team-invite-email'), {
        target: { value: 'teammate@example.com' },
      });
    });
    await act(async () => {
      fireEvent.click(getByTestId('team-invite-submit'));
    });

    expect(inviteMock).toHaveBeenCalledTimes(1);
    expect(inviteMock).toHaveBeenCalledWith({
      email: 'teammate@example.com',
      role: OrgRole.EDITOR,
    });

    // Console-transport response (acceptUrl present) keeps the modal open
    // with the share link — still zero limit/seat wording.
    const success = getByTestId('team-invite-success');
    expect(getByTestId('team-invite-accept-url')).toBeTruthy();
    const text = success.textContent ?? '';
    expect(text).not.toMatch(/\bseats?\b/i);
    expect(text).not.toMatch(/\blimits?\b/i);
  });
});

describe('InviteMemberDialog — domain access policy (ADR 176)', () => {
  it('maps a 403 DOMAIN_POLICY_BLOCKED to the human-readable policy message', async () => {
    inviteMock.mockRejectedValueOnce(
      new ApiError(403, 'DOMAIN_POLICY_BLOCKED', 'Forbidden', null),
    );
    const { getByTestId } = renderDialog();

    await act(async () => {
      fireEvent.change(getByTestId('team-invite-email'), {
        target: { value: 'outsider@stranger.io' },
      });
    });
    await act(async () => {
      fireEvent.click(getByTestId('team-invite-submit'));
    });

    const error = getByTestId('team-invite-error');
    // The EN catalog copy, naming the fix — never the raw server message.
    expect(error.textContent).toContain('domain access policy');
    expect(error.textContent).toContain('Settings');
    expect(error.textContent).not.toContain('Forbidden');
  });

  it('still surfaces other API errors verbatim', async () => {
    inviteMock.mockRejectedValueOnce(
      new ApiError(409, 'ALREADY_MEMBER', 'User is already a member', null),
    );
    const { getByTestId } = renderDialog();

    await act(async () => {
      fireEvent.change(getByTestId('team-invite-email'), {
        target: { value: 'teammate@example.com' },
      });
    });
    await act(async () => {
      fireEvent.click(getByTestId('team-invite-submit'));
    });

    expect(getByTestId('team-invite-error').textContent).toContain(
      'User is already a member',
    );
  });
});
