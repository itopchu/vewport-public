import 'reflect-metadata';
import type { Repository } from 'typeorm';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
} from '@vewport/shared-types';
import { ScheduleOccupancyService } from '../schedule-occupancy.service';
import { ScheduleResolverService } from '../schedule-resolver.service';
import type { SchedulesService } from '../schedules.service';
import type { Schedule } from '../entities/schedule.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { OrganizationsService } from '../../organizations/organizations.service';

/**
 * Unit tests for the ADR 181 occupancy walker. The resolver is the REAL pure
 * service (its matching logic is the authority we reuse); the schedule lookup,
 * screen repo, and org timezone read are stubbed.
 */

function sched(overrides: Partial<Schedule>): Schedule {
  return {
    id: 'sch',
    organizationId: 'org-1',
    name: 'Schedule',
    targetType: ScheduleTargetType.SCREEN,
    targetId: 'screen-1',
    contentType: ScheduleContentType.PLAYLIST,
    contentId: 'playlist',
    recurrence: ScheduleRecurrence.ALWAYS,
    startsAt: null,
    endsAt: null,
    startTimeOfDay: null,
    endTimeOfDay: null,
    daysOfWeek: [],
    monthlyDayOfMonth: null,
    monthlyLastDayOfMonth: false,
    timezone: null,
    priority: 50,
    ...overrides,
  } as unknown as Schedule;
}

function makeService(scheduleList: Schedule[], tz: string): {
  service: ScheduleOccupancyService;
  findScreen: jest.Mock;
} {
  const findScreen = jest.fn(async () => ({
    id: 'screen-1',
    organizationId: 'org-1',
  }));
  const screenRepo = { findOne: findScreen } as unknown as Repository<Screen>;
  const schedules = {
    findSchedulesForScreen: jest.fn(async () => scheduleList),
  } as unknown as SchedulesService;
  const resolver = new ScheduleResolverService();
  const organizations = {
    findById: jest.fn(async () => ({ settings: { timezone: tz } })),
  } as unknown as OrganizationsService;

  const service = new ScheduleOccupancyService(
    screenRepo,
    schedules,
    resolver,
    organizations,
  );
  return { service, findScreen };
}

describe('ScheduleOccupancyService.getOccupancy', () => {
  it('resolves a higher-specificity ONCE overlaid on a WEEKLY into the correct per-segment winner', async () => {
    // Week of Mon 2026-07-20 .. Sun 2026-07-26 (UTC grid).
    const weekly = sched({
      id: 'weekly',
      name: 'Office hours',
      recurrence: ScheduleRecurrence.WEEKLY,
      daysOfWeek: [1, 2, 3, 4, 5], // Mon–Fri
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
      contentId: 'weekly-pl',
      priority: 50,
    });
    // ONCE beats WEEKLY (recurrence specificity), Mon 12:00–14:00Z.
    const once = sched({
      id: 'once',
      name: 'Lunch takeover',
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: new Date('2026-07-20T12:00:00.000Z'),
      endsAt: new Date('2026-07-20T14:00:00.000Z'),
      contentId: 'once-pl',
      priority: 1,
    });
    const { service } = makeService([weekly, once], 'UTC');

    const occ = await service.getOccupancy('org-1', 'screen-1', '2026-07-20');

    expect(occ.timezone).toBe('UTC');
    expect(occ.weekStart).toBe('2026-07-20');
    expect(occ.days).toHaveLength(7);
    expect(occ.days.map((d) => d.date)).toEqual([
      '2026-07-20',
      '2026-07-21',
      '2026-07-22',
      '2026-07-23',
      '2026-07-24',
      '2026-07-25',
      '2026-07-26',
    ]);

    // Monday: WEEKLY [09:00,12:00) → ONCE [12:00,14:00) → WEEKLY [14:00,17:00).
    const mon = occ.days[0]!;
    expect(mon.segments).toEqual([
      {
        startMinute: 540,
        endMinute: 720,
        contentType: ScheduleContentType.PLAYLIST,
        contentId: 'weekly-pl',
        scheduleId: 'weekly',
        scheduleName: 'Office hours',
        priority: 50,
      },
      {
        startMinute: 720,
        endMinute: 840,
        contentType: ScheduleContentType.PLAYLIST,
        contentId: 'once-pl',
        scheduleId: 'once',
        scheduleName: 'Lunch takeover',
        priority: 1,
      },
      {
        startMinute: 840,
        endMinute: 1020,
        contentType: ScheduleContentType.PLAYLIST,
        contentId: 'weekly-pl',
        scheduleId: 'weekly',
        scheduleName: 'Office hours',
        priority: 50,
      },
    ]);

    // Tue–Fri: a single uninterrupted WEEKLY segment (09:00–17:00).
    for (const i of [1, 2, 3, 4]) {
      expect(occ.days[i]!.segments).toEqual([
        expect.objectContaining({
          startMinute: 540,
          endMinute: 1020,
          scheduleId: 'weekly',
        }),
      ]);
    }
  });

  it('emits NO segment for a day with no active schedule (gap)', async () => {
    const weekly = sched({
      id: 'weekly',
      recurrence: ScheduleRecurrence.WEEKLY,
      daysOfWeek: [1, 2, 3, 4, 5], // Mon–Fri only
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
    });
    const { service } = makeService([weekly], 'UTC');

    const occ = await service.getOccupancy('org-1', 'screen-1', '2026-07-20');

    // Sat (index 5) + Sun (index 6) have no coverage → absent segments.
    expect(occ.days[5]!.segments).toEqual([]);
    expect(occ.days[6]!.segments).toEqual([]);
  });

  it('lays the grid out on the org timezone (absolute ONCE window shifts to local minutes)', async () => {
    // ONCE 12:00–14:00Z. In Europe/Amsterdam (+2 in July) that is 14:00–16:00
    // local → minutes 840..960, NOT the 720..840 a UTC grid would produce.
    const once = sched({
      id: 'once',
      name: 'Absolute window',
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: new Date('2026-07-20T12:00:00.000Z'),
      endsAt: new Date('2026-07-20T14:00:00.000Z'),
      contentId: 'once-pl',
    });
    const { service } = makeService([once], 'Europe/Amsterdam');

    const occ = await service.getOccupancy('org-1', 'screen-1', '2026-07-20');

    expect(occ.timezone).toBe('Europe/Amsterdam');
    expect(occ.days[0]!.segments).toEqual([
      expect.objectContaining({
        startMinute: 840,
        endMinute: 960,
        scheduleId: 'once',
      }),
    ]);
  });

  it('404s when the screen does not belong to the org', async () => {
    const findScreen = jest.fn(async () => null);
    const screenRepo = { findOne: findScreen } as unknown as Repository<Screen>;
    const schedules = {
      findSchedulesForScreen: jest.fn(),
    } as unknown as SchedulesService;
    const organizations = {
      findById: jest.fn(),
    } as unknown as OrganizationsService;
    const service = new ScheduleOccupancyService(
      screenRepo,
      schedules,
      new ScheduleResolverService(),
      organizations,
    );

    await expect(
      service.getOccupancy('org-1', 'missing', '2026-07-20'),
    ).rejects.toThrow('Screen missing not found');
  });

  it('covers per-day rollovers for an ALL-DAY recurring rule (regression: nextBoundaryAt was null → whole week collapsed)', async () => {
    // An all-day WEEKLY rule (no start/endTimeOfDay, no endsAt) active only on
    // Mon/Wed/Fri. The walk must sample each local-day midnight to catch the
    // recurrence flipping on/off per day — relying on the resolver's
    // nextBoundaryAt (null here) would give a single wrong week-long sample.
    const weekly = sched({
      id: 'allday',
      name: 'All-day loop',
      recurrence: ScheduleRecurrence.WEEKLY,
      daysOfWeek: [1, 3, 5], // Mon, Wed, Fri
      startTimeOfDay: null,
      endTimeOfDay: null,
      contentId: 'loop-pl',
      priority: 50,
    });
    const { service } = makeService([weekly], 'UTC');

    const occ = await service.getOccupancy('org-1', 'screen-1', '2026-07-20');

    const fullDay = [
      {
        startMinute: 0,
        endMinute: 1440,
        contentType: ScheduleContentType.PLAYLIST,
        contentId: 'loop-pl',
        scheduleId: 'allday',
        scheduleName: 'All-day loop',
        priority: 50,
      },
    ];
    // Mon (0), Wed (2), Fri (4) are full-day; Tue/Thu/Sat/Sun are empty gaps.
    expect(occ.days[0]!.segments).toEqual(fullDay); // Mon
    expect(occ.days[1]!.segments).toEqual([]); // Tue
    expect(occ.days[2]!.segments).toEqual(fullDay); // Wed
    expect(occ.days[3]!.segments).toEqual([]); // Thu
    expect(occ.days[4]!.segments).toEqual(fullDay); // Fri
    expect(occ.days[5]!.segments).toEqual([]); // Sat
    expect(occ.days[6]!.segments).toEqual([]); // Sun
  });
});
