import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  ScheduleContentType,
  type ScheduleOccupancy,
} from '@vewport/shared-types';

/**
 * RTL coverage for the reworked ScheduleCalendar (ADR 181): it renders the
 * server-resolved occupancy segments for the selected screen and surfaces
 * coverage gaps explicitly as "nothing scheduled" — proving the calendar shows
 * what actually plays rather than re-resolving overlapping rules client-side.
 *
 * The data hooks are mocked so the component renders a fixed occupancy payload;
 * next-intl is replaced with an inline catalog + interpolator (mirrors
 * AlertComposerDialog.test.tsx). Only the network/i18n layers are mocked — the
 * gap-complement + minute→pixel math run for real.
 */

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

const CATALOG: Record<string, string> = {
  'schedules.calendar.screenLabel': 'Screen',
  'schedules.calendar.screenSelectAria': 'Choose a screen to preview',
  'schedules.calendar.noScreens': 'No screens yet.',
  'schedules.calendar.loading': 'Loading what plays…',
  'schedules.calendar.error': 'Could not load the schedule preview.',
  'schedules.calendar.nothingScheduled': 'Nothing scheduled',
  'schedules.calendar.gapTooltip': 'Nothing scheduled — falls back to default.',
  'schedules.calendar.resolvedNote': 'Resolved in {zone}.',
  'schedules.calendar.prevWeekAria': 'Previous week',
  'schedules.calendar.nextWeekAria': 'Next week',
  'schedules.calendar.today': 'Today',
  'schedules.calendar.weekOf': 'Week of {date}',
  'schedules.calendar.eventTooltip': '{name} (priority {priority})',
  'schedules.contentType.playlist': 'Playlist',
  'schedules.contentType.livestream': 'Livestream',
  'schedules.contentType.sleep': 'Sleep / screen off',
  'schedules.contentType.unknown': 'Content',
};

function interpolate(
  template: string,
  vars?: Record<string, string | number>,
): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
  );
}

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string =>
      interpolate(CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`, vars),
  useLocale: (): string => 'en',
}));

const useScheduleOccupancyMock = vi.fn();
const useScheduleScreenOptionsMock = vi.fn();
vi.mock('@/hooks/useSchedules', () => ({
  useScheduleOccupancy: (...args: unknown[]) =>
    useScheduleOccupancyMock(...args),
  useScheduleScreenOptions: () => useScheduleScreenOptionsMock(),
}));

import { ScheduleCalendar } from '../ScheduleCalendar';

function occupancyFixture(): ScheduleOccupancy {
  return {
    screenId: 'scr-1',
    timezone: 'Europe/Amsterdam',
    weekStart: '2026-07-20',
    days: Array.from({ length: 7 }).map((_, i) => ({
      // Dates the component won't match to the live current week — it falls
      // back to positional mapping, so index 0 carries the segment.
      date: '2026-07-2' + i,
      segments:
        i === 0
          ? [
              {
                startMinute: 540, // 09:00
                endMinute: 1020, // 17:00
                contentType: ScheduleContentType.PLAYLIST,
                contentId: 'pl-1',
                scheduleId: 'sch-1',
                scheduleName: 'Morning Show',
                priority: 70,
              },
            ]
          : [],
    })),
  };
}

describe('ScheduleCalendar', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders resolved segments and an explicit gap label', () => {
    useScheduleScreenOptionsMock.mockReturnValue({
      data: [{ id: 'scr-1', name: 'Lobby Screen' }],
    });
    useScheduleOccupancyMock.mockReturnValue({
      data: occupancyFixture(),
      isLoading: false,
      isError: false,
    });

    render(<ScheduleCalendar />);

    // The resolved winner segment shows the schedule name.
    const block = screen.getByTestId('schedule-block-sch-1');
    expect(block).toBeTruthy();
    expect(block.textContent ?? '').toContain('Morning Show');

    // Coverage gaps are rendered explicitly (not a silent black screen).
    const gaps = screen.getAllByTestId('schedule-calendar-gap');
    expect(gaps.length).toBeGreaterThan(0);
    expect(document.body.textContent ?? '').toContain('Nothing scheduled');
  });

  it('shows a loading state while occupancy is pending', () => {
    useScheduleScreenOptionsMock.mockReturnValue({
      data: [{ id: 'scr-1', name: 'Lobby Screen' }],
    });
    useScheduleOccupancyMock.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });

    render(<ScheduleCalendar />);
    expect(screen.getByTestId('schedule-calendar-loading')).toBeTruthy();
  });
});
