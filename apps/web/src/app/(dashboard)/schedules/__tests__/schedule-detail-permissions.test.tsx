import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  OrgRole, ScheduleContentType, ScheduleRecurrence, ScheduleTargetType,
  type AuthOrganization, type ScheduleRule,
} from '@vewport/shared-types';

let role = OrgRole.EDITOR;
const remove = vi.fn(), push = vi.fn();
const rule: ScheduleRule = {
  id: 'schedule-1', organizationId: 'org-1', name: 'Lunch programme',
  targetType: ScheduleTargetType.SCREEN, targetId: 'screen-1',
  contentType: ScheduleContentType.PLAYLIST, contentId: 'playlist-1',
  recurrence: ScheduleRecurrence.ALWAYS, startsAt: null, endsAt: null,
  startTimeOfDay: null, endTimeOfDay: null, daysOfWeek: [],
  monthlyDayOfMonth: null, monthlyLastDayOfMonth: false, timezone: null,
  priority: 1, createdAt: '2026-11-04T00:00:00Z',
  updatedAt: '2026-11-04T00:00:00Z', createdByUserId: 'user-1',
};
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'schedule-1' }), useRouter: () => ({ push }) }));
vi.mock('next-intl', () => ({ useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) => namespace + '.' + key + (values?.message ? ': ' + String(values.message) : '') }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { activeOrgId: string; organizations: Array<Pick<AuthOrganization, 'id' | 'role'>> }) => unknown) => selector({ activeOrgId: 'org-1', organizations: [{ id: 'org-1', role }] }),
}));
vi.mock('@/hooks/useBreadcrumbLabel', () => ({ useBreadcrumbLabel: () => undefined }));
vi.mock('@/components/shared/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/components/shared/confirm-dialog', () => ({ useConfirm: () => ({ confirm: async () => true, confirmElement: null }) }));
vi.mock('@/components/shared/slider', () => ({ Slider: () => null }));
vi.mock('@/components/schedules/DateTimeField', () => ({ DateTimeField: () => null, isDateTimeFieldValid: () => true }));
vi.mock('@/components/schedules/RecurrenceDetailFields', () => ({ RecurrenceDetailFields: () => null }));
vi.mock('@/lib/organizations-api', () => ({ SUPPORTED_TIMEZONES: ['UTC'] }));
vi.mock('@/hooks/useSchedules', () => ({
  useSchedule: () => ({ data: rule, isLoading: false, isError: false, error: null, refetch: vi.fn() }),
  useScheduleScreenOptions: () => ({ data: [{ id: 'screen-1', name: 'Lobby' }] }),
  useScheduleGroupOptions: () => ({ data: [] }),
  useSchedulePlaylistOptions: () => ({ data: [{ id: 'playlist-1', name: 'Lunch' }] }),
  useUpdateSchedule: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteSchedule: () => ({ mutateAsync: remove, isPending: false }),
}));

import ScheduleDetailPage from '../[id]/page';

describe('schedule detail deletion authority and failures', () => {
  beforeEach(() => { role = OrgRole.EDITOR; remove.mockReset().mockResolvedValue(undefined); push.mockReset(); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it.each([OrgRole.EDITOR, OrgRole.VIEWER])('does not offer deletion to %s', actor => {
    role = actor; render(<ScheduleDetailPage />);
    expect(screen.queryByTestId('schedule-delete')).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([OrgRole.OWNER, OrgRole.ADMIN])('allows %s to delete after confirmation', async actor => {
    role = actor; render(<ScheduleDetailPage />);
    fireEvent.click(screen.getByTestId('schedule-delete'));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('schedule-1'));
    expect(push).toHaveBeenCalledWith('/schedules');
  });

  it('keeps the rule and shows a failed deletion inline without a browser alert', async () => {
    role = OrgRole.OWNER; remove.mockRejectedValueOnce(new Error('Deletion temporarily unavailable'));
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    render(<ScheduleDetailPage />); fireEvent.click(screen.getByTestId('schedule-delete'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Deletion temporarily unavailable'));
    expect(screen.getByTestId('schedule-delete')).toBeTruthy();
    expect(push).not.toHaveBeenCalled(); expect(alert).not.toHaveBeenCalled();
  });
});
