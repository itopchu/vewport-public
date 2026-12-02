import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ScheduleContentType, ScheduleRecurrence, ScheduleTargetType, type ScheduleRule } from '@vewport/shared-types';
import { Next24hStrip } from '../Next24hStrip';

const mocks = vi.hoisted(() => ({
  now: new Date('2026-11-04T19:40:00Z'),
  organization: { timezone: 'America/New_York' } as { timezone: string } | undefined,
  failed: false,
  refetch: vi.fn(),
  query: vi.fn(),
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => {
  mocks.query(options);
  return { data: mocks.organization, isError: mocks.failed, error: new Error('Unavailable'), refetch: mocks.refetch };
} }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: (selector: (state: { activeOrgId: string }) => unknown) => selector({ activeOrgId: 'org-a' }) }));
vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useNow: () => mocks.now,
  useTranslations: () => (key: string, values?: Record<string, string | number>) => {
    if (key === 'heading') return 'Schedule timing';
    if (key === 'recurringWindow') return `${values?.recurrence} · ${values?.window} (${values?.zone})`;
    if (key.startsWith('eventDelta')) return `${key} ${values?.count}`;
    return key;
  },
}));

function rule(overrides: Partial<ScheduleRule> = {}): ScheduleRule {
  return {
    id: 'daily-a', organizationId: 'org-a', name: 'Lunch offer',
    targetType: ScheduleTargetType.SCREEN, targetId: 'screen-a',
    contentType: ScheduleContentType.PLAYLIST, contentId: 'playlist-a',
    recurrence: ScheduleRecurrence.DAILY, startsAt: null, endsAt: null,
    startTimeOfDay: '14:41:00', endTimeOfDay: '14:43:00',
    daysOfWeek: [], monthlyDayOfMonth: null, monthlyLastDayOfMonth: false,
    timezone: null, priority: 50, createdAt: '2026-11-04T19:00:00Z',
    updatedAt: '2026-11-04T19:00:00Z', createdByUserId: null, ...overrides,
  };
}

beforeEach(() => {
  mocks.now = new Date('2026-11-04T19:40:00Z'); mocks.organization = { timezone: 'America/New_York' };
  mocks.failed = false; mocks.query.mockClear(); mocks.refetch.mockClear();
});
afterEach(cleanup);

describe('schedule timing summary', () => {
  it('shows the inherited organization clock and zone without inventing a recurring countdown', () => {
    render(<Next24hStrip schedules={[rule()]} />);
    expect(screen.getByTestId('schedules-recurring-window-daily-a').textContent).toContain('14:41–14:43 (America/New_York)');
    expect(screen.queryByText(/eventDelta/)).toBeNull();
    expect(mocks.query).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ['organization-schedule-timezone', 'org-a'], enabled: true }));
  });
  it('uses the per-rule zone and does not wait for unrelated organization data', () => {
    mocks.organization = undefined;
    render(<Next24hStrip schedules={[rule({ timezone: 'Asia/Tokyo' })]} />);
    expect(screen.getByTestId('schedules-recurring-window-daily-a').textContent).toContain('(Asia/Tokyo)');
    expect(mocks.query).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });
  it('waits for inherited zone data instead of briefly showing UTC', () => {
    mocks.organization = undefined;
    const { container } = render(<Next24hStrip schedules={[rule()]} />);
    expect(container.textContent).toBe('');
  });
  it('offers retry when the inherited zone cannot be loaded', () => {
    mocks.organization = undefined; mocks.failed = true;
    render(<Next24hStrip schedules={[rule()]} />);
    fireEvent.click(screen.getByRole('button'));
    expect(mocks.refetch).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('schedules-recurring-window-daily-a')).toBeNull();
  });
  it('refreshes absolute ONCE countdowns and omits edges beyond 24 hours', () => {
    const schedules = [rule({ recurrence: ScheduleRecurrence.ONCE, startsAt: '2026-11-04T19:42:00Z', endsAt: '2026-11-05T20:00:00Z' })];
    const view = render(<Next24hStrip schedules={schedules} />);
    expect(screen.getByText('eventDeltaStartsMinutes 2')).toBeTruthy();
    expect(screen.queryByText(/eventDeltaEnds/)).toBeNull();
    mocks.now = new Date('2026-11-04T19:41:00Z'); view.rerender(<Next24hStrip schedules={schedules} />);
    expect(screen.getByText('eventDeltaStartsMinutes 1')).toBeTruthy();
  });
  it('ignores time-of-day fields on an Always-on rule', () => {
    const { container } = render(<Next24hStrip schedules={[rule({ recurrence: ScheduleRecurrence.ALWAYS })]} />);
    expect(container.textContent).toBe('');
  });
});
