import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * RTL coverage for BUG 1 (ADR 181): the create dialog must collect AND send the
 * recurrence detail the API requires — WEEKLY needs `daysOfWeek`, MONTHLY needs
 * `monthlyDayOfMonth` (or the last-day lift) — otherwise a WEEKLY/MONTHLY create
 * 400s. Here we drive the dialog through the shared RecurrenceDetailFields
 * control and assert the mutation payload carries those fields.
 *
 * Data hooks + heavy children are mocked; next-intl is an inline catalog +
 * interpolator (mirrors AlertComposerDialog.test.tsx). The real create mutation
 * spy captures the exact submitted body.
 */

const createMutateAsync = vi.fn().mockResolvedValue({ id: 'sched-new-1' });
const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (s: { activeOrgId: string | null }) => unknown) =>
    selector({ activeOrgId: 'org-1' }),
}));

vi.mock('@/lib/env', () => ({
  env: { apiBaseUrl: 'http://localhost:4000/v1', appUrl: 'http://localhost:3000' },
}));

vi.mock('@/lib/schedules-api', () => ({
  downloadScheduleIcs: vi.fn(),
}));

// Heavy / irrelevant children — stub so the dialog renders in isolation.
vi.mock('@/components/schedules/DateTimeField', () => ({
  DateTimeField: () => null,
  // The page's submit handler gates on this (Phase 5, ADR 192) — with the
  // field itself stubbed to render nothing, every date/time value in these
  // tests stays unset, and the real rule already treats an unset value/min
  // as valid, so a trivial `true` here is equivalent to importing the real
  // implementation without pulling in the rest of the module.
  isDateTimeFieldValid: () => true,
}));
vi.mock('@/components/schedules/ScheduleCalendar', () => ({
  ScheduleCalendar: () => null,
}));
vi.mock('@/components/schedules/ImportIcsDialog', () => ({
  ImportIcsDialog: () => null,
}));
vi.mock('@/components/schedules/Next24hStrip', () => ({
  Next24hStrip: () => null,
}));

vi.mock('@/hooks/useSchedules', () => ({
  schedulesKeys: { all: () => ['schedules', 'org-1'] },
  useSchedulesList: () => ({
    data: [],
    isLoading: false,
    isError: false,
    error: null,
  }),
  useDeleteSchedule: () => ({ mutateAsync: vi.fn() }),
  useCreateSchedule: () => ({
    mutateAsync: createMutateAsync,
    isPending: false,
  }),
  useScheduleScreenOptions: () => ({
    data: [{ id: 'scr-1', name: 'Lobby Screen' }],
  }),
  useScheduleGroupOptions: () => ({ data: [] }),
  useSchedulePlaylistOptions: () => ({
    data: [{ id: 'pl-1', name: 'Daytime Playlist' }],
  }),
}));

const CATALOG: Record<string, string> = {
  'schedules.recurrenceFields.daysOfWeekLabel': 'Days of week',
  'schedules.recurrenceFields.dayOfMonthLabel': 'Day of month (1–31)',
  'schedules.recurrenceFields.lastDayOfMonthLabel': 'Last day of month',
  'schedules.recurrenceFields.dayOfMonthHint': 'Short months skip.',
  'schedules.recurrenceFields.days.mon': 'Mon',
  'schedules.recurrenceFields.days.tue': 'Tue',
  'schedules.recurrenceFields.days.wed': 'Wed',
  'schedules.recurrenceFields.days.thu': 'Thu',
  'schedules.recurrenceFields.days.fri': 'Fri',
  'schedules.recurrenceFields.days.sat': 'Sat',
  'schedules.recurrenceFields.days.sun': 'Sun',
  'schedules.create.errorWeeklyDays': 'Pick at least one day.',
  'schedules.create.errorMonthlyDay': 'Pick a day of the month.',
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

function makeT(ns: string) {
  const fn = (key: string, vars?: Record<string, string | number>): string =>
    interpolate(CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`, vars);
  // The create dialog uses `t.rich('hint', …)`; return a plain string.
  fn.rich = (key: string): string => CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
  return fn;
}

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => makeT(ns),
  useLocale: (): string => 'en',
}));

import SchedulesPage from '../page';

function renderPage(): void {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={qc}>
      <SchedulesPage />
    </QueryClientProvider>,
  );
}

function openDialog(): void {
  fireEvent.click(screen.getByTestId('schedule-new-button'));
  fireEvent.change(screen.getByTestId('schedule-create-name'), {
    target: { value: 'Recurring test' },
  });
}

describe('CreateScheduleDialog — recurrence detail (BUG 1)', () => {
  beforeEach(() => {
    createMutateAsync.mockClear();
    pushMock.mockClear();
  });
  afterEach(() => cleanup());

  it('renders day toggles for WEEKLY and sends daysOfWeek', async () => {
    renderPage();
    openDialog();

    fireEvent.change(screen.getByTestId('schedule-create-repeats'), {
      target: { value: 'weekly' },
    });

    // Day toggles appear (proving the control renders for WEEKLY).
    expect(screen.getByTestId('schedule-create-days-of-week')).toBeTruthy();
    fireEvent.click(screen.getByTestId('schedule-create-dow-1'));
    fireEvent.click(screen.getByTestId('schedule-create-dow-3'));

    fireEvent.click(screen.getByTestId('schedule-create-submit'));

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    expect(createMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        recurrence: 'weekly',
        daysOfWeek: [1, 3],
        name: 'Recurring test',
      }),
    );
  });

  it('renders a day-of-month input for MONTHLY and sends monthlyDayOfMonth', async () => {
    renderPage();
    openDialog();

    fireEvent.change(screen.getByTestId('schedule-create-repeats'), {
      target: { value: 'monthly' },
    });

    const dom = screen.getByTestId('schedule-create-monthly-dom');
    expect(dom).toBeTruthy();
    fireEvent.change(dom, { target: { value: '15' } });

    fireEvent.click(screen.getByTestId('schedule-create-submit'));

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
    expect(createMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        recurrence: 'monthly',
        monthlyDayOfMonth: 15,
      }),
    );
  });

  it('blocks a WEEKLY create with no days and does not call the API', async () => {
    renderPage();
    openDialog();

    fireEvent.change(screen.getByTestId('schedule-create-repeats'), {
      target: { value: 'weekly' },
    });
    fireEvent.click(screen.getByTestId('schedule-create-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('schedule-create-error')).toBeTruthy(),
    );
    expect(createMutateAsync).not.toHaveBeenCalled();
  });
});
